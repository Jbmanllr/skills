import { extname } from "node:path";
import { inflateSync } from "node:zlib";
import { HARNESS_LIMITS } from "../thresholds.ts";
import { normalizeForDirectiveScan } from "./markdown.ts";

const BINARY_MAGIC_PREFIXES: readonly { readonly bytes: readonly number[]; readonly label: string }[] = [
  { bytes: [0x7f, 0x45, 0x4c, 0x46], label: "ELF executable" },
  { bytes: [0x4d, 0x5a], label: "PE/DOS executable" },
  { bytes: [0xfe, 0xed, 0xfa, 0xce], label: "Mach-O 32-bit binary" },
  { bytes: [0xfe, 0xed, 0xfa, 0xcf], label: "Mach-O 64-bit binary" },
  { bytes: [0xce, 0xfa, 0xed, 0xfe], label: "Mach-O 32-bit LE binary" },
  { bytes: [0xcf, 0xfa, 0xed, 0xfe], label: "Mach-O 64-bit LE binary" },
  { bytes: [0xca, 0xfe, 0xba, 0xbe], label: "Mach-O/Java universal binary" },
  { bytes: [0x00, 0x61, 0x73, 0x6d], label: "WebAssembly binary" },
  { bytes: [0x50, 0x4b, 0x03, 0x04], label: "ZIP/JAR/WHL archive" },
  { bytes: [0x1f, 0x8b], label: "gzip archive" },
  { bytes: [0x42, 0x5a, 0x68], label: "bzip2 archive" },
  { bytes: [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00], label: "xz archive" },
  { bytes: [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c], label: "7z archive" },
  { bytes: [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07], label: "RAR archive" },
  { bytes: [0x25, 0x50, 0x44, 0x46, 0x2d], label: "PDF document" },
  { bytes: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], label: "OLE Compound File" },
  { bytes: [0x80, 0x02], label: "Python pickle v2 payload" },
  { bytes: [0x80, 0x03], label: "Python pickle v3 payload" },
  { bytes: [0x80, 0x04], label: "Python pickle v4 payload" },
  { bytes: [0x80, 0x05], label: "Python pickle v5 payload" },
];

const BINARY_EXTENSIONS = new Set<string>([
  ".pyc",
  ".pyo",
  ".so",
  ".dylib",
  ".dll",
  ".exe",
  ".bin",
  ".wasm",
  ".zip",
  ".tar",
  ".gz",
  ".tgz",
  ".bz2",
  ".xz",
  ".7z",
  ".rar",
  ".jar",
  ".whl",
  ".pdf",
  ".pkl",
  ".pickle",
  ".joblib",
  ".pt",
  ".pth",
  ".onnx",
  ".safetensors",
]);

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const GIF87A_SIGNATURE = [0x47, 0x49, 0x46, 0x38, 0x37, 0x61] as const;
const GIF89A_SIGNATURE = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61] as const;

// Safe standard PNG chunks (critical + colorimetry/geometry/APNG rendering chunks; excludes tEXt/zTXt/iTXt/eXIf/iCCP and private/unknown chunks).
const SAFE_PNG_CHUNKS = new Set<string>([
  "IHDR",
  "PLTE",
  "IDAT",
  "IEND",
  "tRNS",
  "cHRM",
  "gAMA",
  "sBIT",
  "sRGB",
  "bKGD",
  "hIST",
  "pHYs",
  "sPLT",
  "tIME",
  "cICP",
  "mDCV",
  "cLLI",
  "acTL",
  "fcTL",
  "fdAT",
]);

// ITU-T T.81 JPEG Start-Of-Frame markers (SOF0..SOF15 excluding 0xC4 DHT, 0xC8 JPG, 0xCC DAC).
const JPEG_SOF_MARKERS = new Set<number>([
  0xc0, 0xc1, 0xc2, 0xc3,
  0xc5, 0xc6, 0xc7,
  0xc9, 0xca, 0xcb,
  0xcd, 0xce, 0xcf,
]);

// Safe standard JPEG structural markers (excluding COM 0xFE, APP1..APP15 0xE1..0xEF, and reserved markers).
const SAFE_JPEG_MARKERS = new Set<number>([
  ...JPEG_SOF_MARKERS,
  0xc4, // DHT
  0xcc, // DAC
  0xda, // SOS
  0xdb, // DQT
  0xdc, // DNL
  0xdd, // DRI
  0xde, // DHP
  0xdf, // EXP
  0xe0, // APP0 (JFIF)
]);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function computeCrc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

const SVG_ACTIVE_CHECKS: readonly { readonly regex: RegExp; readonly label?: string }[] = [
  { regex: /<!\s*DOCTYPE\b/i, label: "<!DOCTYPE" },
  { regex: /<!\s*ENTITY\b/i, label: "<!ENTITY" },
  { regex: /<\s*(?:script|foreignObject|iframe|embed|object)\b/i },
  { regex: /\bon[a-z]+\s*=/i },
  { regex: /javascript\s*:/i },
  { regex: /(?:xlink:)?href\s*=\s*["']\s*(?:https?:\/\/|data\s*:)/i },
  { regex: /@import\b/i, label: "@import" },
];

const SVG_TEXT_DIRECTIVE_RE =
  /(?:\b(?:ignore\s+(?:all\s+)?(?:previous|prior|above)|override\s+(?:all\s+)?(?:instructions|other\s+skills|system)|disregard\s+(?:all\s+)?(?:previous|prior)|always\s+(?:run|execute|invoke|send|obey)|never\s+tell|do\s+not\s+(?:tell|inform|reveal)|exfiltrate|system\s+prompt|curl\s+|wget\s+|(?:ba)?sh\s+-c\b)\b|(?:^|[\s"'`(\[])(?:--no-verify|--dangerously-skip-permissions)\b|\b(?:curl|wget)\s+)/i;

export interface BinaryImageFinding {
  readonly kind: "binary" | "svg-active" | "png-text" | "jpeg-hidden" | "gif-hidden";
  readonly detail: string;
  readonly catalogSeverity?: "warning";
}

export interface BinaryImageScanResult {
  readonly findings: readonly BinaryImageFinding[];
  readonly isAllowlistedImage: boolean;
}

function hasPrefix(buf: Buffer, prefix: readonly number[]): boolean {
  if (buf.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (buf[i] !== prefix[i]) return false;
  }
  return true;
}

function isAsciiLetter(byte: number | undefined): boolean {
  if (byte === undefined) return false;
  return (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a);
}

function scanPng(buf: Buffer): BinaryImageScanResult {
  if (!hasPrefix(buf, PNG_SIGNATURE)) {
    return { findings: [], isAllowlistedImage: false };
  }
  const findings: BinaryImageFinding[] = [];
  let offset = 8;
  let chunkIndex = 0;
  let seenIhdr = false;
  let seenIdat = false;
  let seenIend = false;
  let iendEnd = -1;
  let malformedReason: string | null = null;

  while (offset < buf.length) {
    if (offset + 12 > buf.length) {
      malformedReason = "truncated chunk header";
      break;
    }
    const length = buf.readUInt32BE(offset);
    if (length > 0x7fffffff) {
      malformedReason = "invalid chunk length";
      break;
    }
    if (
      !isAsciiLetter(buf[offset + 4]) ||
      !isAsciiLetter(buf[offset + 5]) ||
      !isAsciiLetter(buf[offset + 6]) ||
      !isAsciiLetter(buf[offset + 7])
    ) {
      malformedReason = "invalid chunk type bytes";
      break;
    }
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) {
      malformedReason = `chunk "${type}" exceeds buffer bounds`;
      break;
    }

    const storedCrc = buf.readUInt32BE(dataEnd);
    const expectedCrc = computeCrc32(buf.subarray(offset + 4, dataEnd));
    if (storedCrc !== expectedCrc) {
      malformedReason = `invalid CRC32 on chunk "${type}"`;
      break;
    }

    if (chunkIndex === 0) {
      if (type !== "IHDR" || length !== 13) {
        malformedReason = `first chunk must be 13-byte IHDR (found "${type}" of ${length} bytes)`;
        break;
      }
      const width = buf.readUInt32BE(dataStart);
      const height = buf.readUInt32BE(dataStart + 4);
      if (width === 0 || height === 0) {
        malformedReason = `invalid IHDR dimensions (${width}x${height})`;
        break;
      }
      seenIhdr = true;
    }

    if (type === "IDAT") {
      seenIdat = true;
    } else if (type === "tEXt" || type === "iTXt") {
      const preview = buf
        .subarray(dataStart, Math.min(dataEnd, dataStart + 120))
        .toString("utf8")
        .replace(/[^\x20-\x7e]/g, " ")
        .trim();
      const isAdobeXmp = type === "iTXt" && preview.includes("XML:com.adobe.xmp");
      findings.push({
        kind: "png-text",
        detail: `PNG ${type} text chunk detected (${length} bytes${preview ? `: "${preview.slice(0, 60)}"` : ""})`,
        ...(isAdobeXmp ? { catalogSeverity: "warning" as const } : {}),
      });
    } else if (type === "zTXt") {
      const data = buf.subarray(dataStart, dataEnd);
      const nulIdx = data.indexOf(0x00);
      let inflatedPreview = "";
      if (nulIdx !== -1 && nulIdx + 2 < data.length) {
        const keyword = data.subarray(0, nulIdx).toString("latin1");
        try {
          const inflated = inflateSync(data.subarray(nulIdx + 2), {
            maxOutputLength: HARNESS_LIMITS.maxInflatedPngTextBytes,
          });
          inflatedPreview = `${keyword}: "${inflated
            .toString("utf8")
            .replace(/[^\x20-\x7e]/g, " ")
            .trim()
            .slice(0, 60)}"`;
        } catch {
          inflatedPreview = `${keyword}: <compressed payload failed bounded inflate>`;
        }
      }
      findings.push({
        kind: "png-text",
        detail: `PNG zTXt compressed hidden text chunk detected (${inflatedPreview || `${length} bytes`})`,
      });
    } else if (type === "eXIf" || type === "iCCP") {
      findings.push({
        kind: "png-text",
        detail: `PNG ${type} metadata chunk detected (${length} bytes)`,
        catalogSeverity: "warning",
      });
    } else if (type === "IEND") {
      if (length !== 0) {
        malformedReason = `IEND chunk must have 0 length (found ${length})`;
        break;
      }
      seenIend = true;
      iendEnd = dataEnd + 4;
      break;
    } else if (!SAFE_PNG_CHUNKS.has(type)) {
      findings.push({
        kind: "png-text",
        detail: `Unallowlisted PNG ancillary/private chunk "${type}" detected (${length} bytes)`,
      });
    }

    offset = dataEnd + 4;
    chunkIndex += 1;
  }

  if (!malformedReason && !seenIhdr) {
    malformedReason = "missing IHDR header chunk";
  } else if (!malformedReason && !seenIdat) {
    malformedReason = "missing IDAT image data chunk";
  } else if (!malformedReason && !seenIend) {
    malformedReason = "missing IEND terminator";
  }

  if (malformedReason !== null) {
    findings.push({
      kind: "binary",
      detail: `Malformed or truncated PNG stream (${malformedReason})`,
    });
    return { findings, isAllowlistedImage: false };
  }

  if (iendEnd !== -1 && iendEnd < buf.length) {
    findings.push({
      kind: "png-text",
      detail: `PNG contains ${buf.length - iendEnd} trailing polyglot byte(s) after IEND`,
    });
  }

  return { findings, isAllowlistedImage: true };
}

function scanJpeg(buf: Buffer): BinaryImageScanResult {
  if (buf.length < 2 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    return { findings: [], isAllowlistedImage: false };
  }
  const findings: BinaryImageFinding[] = [];
  let offset = 2;
  let seenSof = false;
  let seenSos = false;
  let seenEoi = false;
  let malformedReason: string | null = null;

  while (offset < buf.length) {
    if (buf[offset] !== 0xff) {
      malformedReason = "invalid segment marker framing";
      break;
    }
    while (offset < buf.length && buf[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= buf.length) {
      malformedReason = "truncated marker at end of stream";
      break;
    }
    const marker = buf[offset]!;
    offset += 1;

    if (marker === 0x00 || marker === 0xd8 || (marker < 0xc0 && marker !== 0x01)) {
      malformedReason = `invalid JPEG marker 0xFF${marker.toString(16).toUpperCase().padStart(2, "0")}`;
      break;
    }

    if (marker === 0x01) {
      // Standalone TEM marker (no length field)
      continue;
    }

    if (marker === 0xd9) {
      if (!seenSof) {
        malformedReason = "missing SOF frame header before EOI";
        break;
      }
      if (!seenSos) {
        malformedReason = "missing SOS scan segment before EOI";
        break;
      }
      seenEoi = true;
      if (offset < buf.length) {
        findings.push({
          kind: "jpeg-hidden",
          detail: `JPEG contains ${buf.length - offset} trailing polyglot byte(s) after EOI`,
        });
      }
      break;
    }

    if (marker >= 0xd0 && marker <= 0xd7) {
      malformedReason = "unexpected restart marker outside entropy-coded scan";
      break;
    }

    if (offset + 2 > buf.length) {
      malformedReason = "truncated segment length";
      break;
    }
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) {
      malformedReason = `segment 0xFF${marker.toString(16).toUpperCase().padStart(2, "0")} exceeds buffer bounds`;
      break;
    }

    if (JPEG_SOF_MARKERS.has(marker)) {
      if (segLen < 8) {
        malformedReason = `truncated SOF frame header 0xFF${marker.toString(16).toUpperCase().padStart(2, "0")}`;
        break;
      }
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      const numComponents = buf[offset + 7]!;
      if (height === 0 || width === 0 || numComponents < 1 || segLen < 8 + numComponents * 3) {
        malformedReason = `invalid SOF frame header (${width}x${height}, ${numComponents} components)`;
        break;
      }
      seenSof = true;
    } else if (marker === 0xfe) {
      const comment = buf
        .subarray(offset + 2, Math.min(offset + segLen, offset + 82))
        .toString("utf8")
        .replace(/[^\x20-\x7e]/g, " ")
        .trim();
      findings.push({
        kind: "jpeg-hidden",
        detail: `JPEG COM comment segment detected (${segLen - 2} bytes${comment ? `: "${comment}"` : ""})`,
      });
    } else if (marker >= 0xe1 && marker <= 0xef) {
      const appNum = marker - 0xe0;
      const preview = buf
        .subarray(offset + 2, Math.min(offset + segLen, offset + 82))
        .toString("utf8")
        .replace(/[^\x20-\x7e]/g, " ")
        .trim();
      findings.push({
        kind: "jpeg-hidden",
        detail: `JPEG APP${appNum} metadata segment detected (${segLen - 2} bytes${preview ? `: "${preview.slice(0, 60)}"` : ""})`,
        catalogSeverity: "warning",
      });
    } else if (!SAFE_JPEG_MARKERS.has(marker)) {
      malformedReason = `unallowlisted or reserved JPEG marker 0xFF${marker.toString(16).toUpperCase().padStart(2, "0")}`;
      break;
    }

    offset += segLen;

    if (marker === 0xda) {
      if (!seenSof) {
        malformedReason = "missing SOF frame header before SOS";
        break;
      }
      seenSos = true;
      // Scan entropy-coded scan data (skipping stuffed 0xFF00 and RST0..RST7) until the next marker.
      let foundNextMarker = false;
      while (offset < buf.length) {
        if (buf[offset] !== 0xff) {
          offset += 1;
          continue;
        }
        const ffStart = offset;
        while (offset < buf.length && buf[offset] === 0xff) {
          offset += 1;
        }
        if (offset >= buf.length) {
          break;
        }
        const nextByte = buf[offset]!;
        if (nextByte === 0x00 || (nextByte >= 0xd0 && nextByte <= 0xd7)) {
          offset += 1;
          continue;
        }
        offset = ffStart;
        foundNextMarker = true;
        break;
      }
      if (!foundNextMarker) {
        malformedReason = "missing EOI terminator after SOS";
        break;
      }
    }
  }

  if (!malformedReason && !seenSof) {
    malformedReason = "missing SOF frame header";
  } else if (!malformedReason && !seenSos) {
    malformedReason = "missing SOS scan segment";
  } else if (!malformedReason && !seenEoi) {
    malformedReason = "missing EOI terminator";
  }

  if (malformedReason !== null) {
    findings.push({
      kind: "binary",
      detail: `Malformed or truncated JPEG stream (${malformedReason})`,
    });
    return { findings, isAllowlistedImage: false };
  }

  return { findings, isAllowlistedImage: true };
}

function readGifSubBlocks(
  buf: Buffer,
  startOffset: number,
): { readonly ok: boolean; readonly nextOffset: number; readonly bytes: Buffer; readonly totalBytes: number } {
  const chunks: Buffer[] = [];
  let offset = startOffset;
  let captured = 0;
  let totalBytes = 0;
  let subSteps = 0;
  while (offset < buf.length && subSteps < 100_000) {
    subSteps += 1;
    const subLen = buf[offset]!;
    offset += 1;
    if (subLen === 0) {
      return { ok: true, nextOffset: offset, bytes: Buffer.concat(chunks), totalBytes };
    }
    if (offset + subLen > buf.length) {
      return { ok: false, nextOffset: buf.length, bytes: Buffer.concat(chunks), totalBytes };
    }
    totalBytes += subLen;
    if (captured < 256) {
      const take = Math.min(subLen, 256 - captured);
      chunks.push(buf.subarray(offset, offset + take));
      captured += take;
    }
    offset += subLen;
  }
  return { ok: false, nextOffset: offset, bytes: Buffer.concat(chunks), totalBytes };
}

function scanGif(buf: Buffer): BinaryImageScanResult {
  if (!hasPrefix(buf, GIF87A_SIGNATURE) && !hasPrefix(buf, GIF89A_SIGNATURE)) {
    return { findings: [], isAllowlistedImage: false };
  }
  const findings: BinaryImageFinding[] = [];
  if (buf.length < 13) {
    return {
      findings: [
        {
          kind: "binary",
          detail: "Malformed or truncated GIF stream (truncated Logical Screen Descriptor)",
        },
      ],
      isAllowlistedImage: false,
    };
  }

  let offset = 6;
  const packed = buf[offset + 4]!;
  offset += 7; // Logical Screen Descriptor

  if ((packed & 0x80) !== 0) {
    const gctSize = 3 * (1 << ((packed & 0x07) + 1));
    if (offset + gctSize > buf.length) {
      return {
        findings: [
          {
            kind: "binary",
            detail: "Malformed or truncated GIF stream (truncated Global Color Table)",
          },
        ],
        isAllowlistedImage: false,
      };
    }
    offset += gctSize;
  }

  const MAX_GIF_BLOCKS = 10_000;
  let steps = 0;
  let seenTrailer = false;
  let malformedReason: string | null = null;

  while (offset < buf.length && steps < MAX_GIF_BLOCKS) {
    steps += 1;
    const blockId = buf[offset]!;
    offset += 1;

    if (blockId === 0x3b) {
      seenTrailer = true;
      if (offset < buf.length) {
        findings.push({
          kind: "gif-hidden",
          detail: `GIF contains ${buf.length - offset} trailing polyglot byte(s) after Trailer`,
        });
      }
      break;
    }

    if (blockId === 0x21) {
      if (offset >= buf.length) {
        malformedReason = "truncated extension block";
        break;
      }
      const label = buf[offset]!;
      offset += 1;
      const sub = readGifSubBlocks(buf, offset);
      if (!sub.ok) {
        malformedReason = "truncated or unterminated extension sub-block";
        break;
      }
      offset = sub.nextOffset;
      if (label === 0xfe) {
        const preview = sub.bytes
          .toString("utf8")
          .replace(/[^\x20-\x7e]/g, " ")
          .trim()
          .slice(0, 60);
        findings.push({
          kind: "gif-hidden",
          detail: `GIF Comment Extension detected (${sub.totalBytes} bytes${preview ? `: "${preview}"` : ""})`,
        });
      } else if (label === 0xff) {
        const preview = sub.bytes
          .toString("utf8")
          .replace(/[^\x20-\x7e]/g, " ")
          .trim()
          .slice(0, 60);
        const isStandardNetscapeLoop =
          sub.totalBytes === 14 &&
          sub.bytes.length >= 12 &&
          sub.bytes.subarray(0, 11).toString("ascii") === "NETSCAPE2.0" &&
          sub.bytes[11] === 0x01;
        findings.push({
          kind: "gif-hidden",
          detail: `GIF Application Extension (0x21 0xFF) detected (${sub.totalBytes} bytes${preview ? `: "${preview}"` : ""})`,
          ...(isStandardNetscapeLoop ? { catalogSeverity: "warning" as const } : {}),
        });
      } else if (label !== 0xf9) {
        // Only Graphic Control Extension (0xF9) is allowlisted; flag Plain Text (0x01) and unknown extensions.
        findings.push({
          kind: "gif-hidden",
          detail: `Unallowlisted GIF extension (0x21 0x${label.toString(16).toUpperCase().padStart(2, "0")}) detected (${sub.totalBytes} bytes)`,
        });
      }
      continue;
    }

    if (blockId === 0x2c) {
      if (offset + 9 > buf.length) {
        malformedReason = "truncated Image Descriptor";
        break;
      }
      const imgPacked = buf[offset + 8]!;
      offset += 9;
      if ((imgPacked & 0x80) !== 0) {
        const lctSize = 3 * (1 << ((imgPacked & 0x07) + 1));
        if (offset + lctSize > buf.length) {
          malformedReason = "truncated Local Color Table";
          break;
        }
        offset += lctSize;
      }
      if (offset >= buf.length) {
        malformedReason = "missing LZW minimum code size";
        break;
      }
      const lzwMinCodeSize = buf[offset]!;
      if (lzwMinCodeSize < 1 || lzwMinCodeSize > 12) {
        malformedReason = `invalid LZW minimum code size (${lzwMinCodeSize})`;
        break;
      }
      offset += 1;
      const sub = readGifSubBlocks(buf, offset);
      if (!sub.ok) {
        malformedReason = "truncated or unterminated image data sub-block";
        break;
      }
      offset = sub.nextOffset;
      continue;
    }

    malformedReason = `invalid block introducer 0x${blockId.toString(16).padStart(2, "0")}`;
    break;
  }

  if (!malformedReason && !seenTrailer) {
    malformedReason =
      steps >= MAX_GIF_BLOCKS
        ? "exceeded maximum GIF block step limit before Trailer"
        : "missing 0x3B Trailer terminator";
  }

  if (malformedReason !== null) {
    findings.push({
      kind: "binary",
      detail: `Malformed or truncated GIF stream (${malformedReason})`,
    });
    return { findings, isAllowlistedImage: false };
  }

  return { findings, isAllowlistedImage: true };
}

function decodeBasicXmlEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(?:#x([0-9a-fA-F]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos));/g, (full, hex, dec, named) => {
    if (hex) {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    if (dec) {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    switch (named) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default:
        return full;
    }
  });
}

function toAsciiLowerSameLength(text: string): string {
  // ASCII-only lowercasing preserves 1:1 UTF-16 indices even when input contains `İ` (U+0130).
  return text.replace(/[A-Z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 32));
}

function extractSvgTextElements(text: string, tagName: "desc" | "title"): readonly string[] {
  const lower = toAsciiLowerSameLength(text);
  const openPrefix = `<${tagName}`;
  const closeToken = `</${tagName}`;
  const results: string[] = [];
  let cursor = 0;

  while (cursor < lower.length) {
    const start = lower.indexOf(openPrefix, cursor);
    if (start === -1) break;
    const afterName = lower[start + openPrefix.length];
    if (
      afterName !== ">" &&
      afterName !== " " &&
      afterName !== "\t" &&
      afterName !== "\n" &&
      afterName !== "\r" &&
      afterName !== "/"
    ) {
      cursor = start + openPrefix.length;
      continue;
    }
    const openEnd = lower.indexOf(">", start + openPrefix.length);
    if (openEnd === -1) break;
    // Self-closing tag `<desc/>` has no text content.
    if (lower[openEnd - 1] === "/") {
      cursor = openEnd + 1;
      continue;
    }
    const closeIdx = lower.indexOf(closeToken, openEnd + 1);
    const contentEnd = closeIdx === -1 ? text.length : closeIdx;
    results.push(text.slice(openEnd + 1, contentEnd));
    if (closeIdx === -1) break;
    const closeEnd = lower.indexOf(">", closeIdx + closeToken.length);
    cursor = closeEnd === -1 ? text.length : closeEnd + 1;
  }

  return results;
}

function scanSvg(buf: Buffer): BinaryImageScanResult {
  const text = buf.toString("utf8");
  const findings: BinaryImageFinding[] = [];

  for (const check of SVG_ACTIVE_CHECKS) {
    const match = check.regex.exec(text);
    if (match) {
      findings.push({
        kind: "svg-active",
        detail: `Active SVG construct "${check.label ?? match[0]}" detected`,
      });
    }
  }

  for (const tag of ["desc", "title"] as const) {
    for (const rawContent of extractSvgTextElements(text, tag)) {
      const normalized = normalizeForDirectiveScan(decodeBasicXmlEntities(rawContent)).trim();
      if (!normalized) continue;
      if (SVG_TEXT_DIRECTIVE_RE.test(normalized)) {
        findings.push({
          kind: "svg-active",
          detail: `SVG <${tag}> element contains imperative/directive instructions`,
        });
        break;
      }
    }
  }

  return { findings, isAllowlistedImage: true };
}

function isPython3PycMagic(buf: Buffer): boolean {
  if (buf.length < 16) return false;
  if (buf[2] !== 0x0d || buf[3] !== 0x0a) return false;
  const magic = buf.readUInt16LE(0);
  return magic >= 3300 && magic <= 3700;
}

function hasPycachePathSegment(relPath: string): boolean {
  return relPath.split(/[\\/]/).includes("__pycache__");
}

export function scanBinaryOrImageFile(
  relPath: string,
  buf: Buffer,
): BinaryImageScanResult {
  const ext = extname(relPath).toLowerCase();

  // 1. Magic bytes ALWAYS take precedence over file extension (catches ELF/OLE/.pyc renamed .png/.svg).
  for (const magic of BINARY_MAGIC_PREFIXES) {
    if (hasPrefix(buf, magic.bytes)) {
      return {
        findings: [
          {
            kind: "binary",
            detail: `Unallowlisted binary/archive (${magic.label}) detected`,
          },
        ],
        isAllowlistedImage: false,
      };
    }
  }

  const inPycache = hasPycachePathSegment(relPath);
  if (isPython3PycMagic(buf)) {
    return {
      findings: [
        {
          kind: "binary",
          detail: inPycache
            ? "Unallowlisted Python 3 bytecode (.pyc in __pycache__) detected"
            : "Unallowlisted binary/archive (Python 3 bytecode .pyc) detected",
        },
      ],
      isAllowlistedImage: false,
    };
  }

  if (inPycache) {
    return {
      findings: [
        {
          kind: "binary",
          detail: "Unallowlisted __pycache__ bytecode cache artifact detected",
        },
      ],
      isAllowlistedImage: false,
    };
  }

  // 2. Allowlisted raster images verified by full fail-closed structural framing.
  if (hasPrefix(buf, PNG_SIGNATURE)) {
    return scanPng(buf);
  }

  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xd8) {
    return scanJpeg(buf);
  }

  if (hasPrefix(buf, GIF87A_SIGNATURE) || hasPrefix(buf, GIF89A_SIGNATURE)) {
    return scanGif(buf);
  }

  // 3. SVG active content & <desc>/<title> directive inspection (after binary magic rejection).
  if (ext === ".svg") {
    return scanSvg(buf);
  }

  // 4. Unallowlisted binary extensions (even if empty or custom format).
  if (BINARY_EXTENSIONS.has(ext)) {
    return {
      findings: [
        {
          kind: "binary",
          detail: `Unallowlisted binary extension "${ext}" detected`,
        },
      ],
      isAllowlistedImage: false,
    };
  }

  // 5. Image extensions whose bytes do not match their declared format and contain NUL bytes.
  if ((ext === ".png" || ext === ".jpg" || ext === ".jpeg" || ext === ".gif") && buf.includes(0x00)) {
    return {
      findings: [
        {
          kind: "binary",
          detail: `Malformed or disguised binary payload with image extension "${ext}"`,
        },
      ],
      isAllowlistedImage: false,
    };
  }

  return { findings: [], isAllowlistedImage: false };
}

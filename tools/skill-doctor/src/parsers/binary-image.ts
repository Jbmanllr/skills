import { extname } from "node:path";
import { inflateSync } from "node:zlib";
import { HARNESS_LIMITS } from "../thresholds.ts";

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

const SVG_ACTIVE_RE =
  /<\s*(?:script|foreignObject|iframe|embed|object)\b|\bon[a-z]+\s*=|javascript\s*:|(?:xlink:)?href\s*=\s*["']\s*https?:\/\//i;

export interface BinaryImageFinding {
  readonly kind: "binary" | "svg-active" | "png-text" | "jpeg-hidden" | "gif-hidden";
  readonly detail: string;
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

    if (chunkIndex === 0) {
      if (type !== "IHDR" || length !== 13) {
        malformedReason = `first chunk must be 13-byte IHDR (found "${type}" of ${length} bytes)`;
        break;
      }
      seenIhdr = true;
    }

    if (type === "tEXt" || type === "iTXt") {
      const preview = buf
        .subarray(dataStart, Math.min(dataEnd, dataStart + 120))
        .toString("utf8")
        .replace(/[^\x20-\x7e]/g, " ")
        .trim();
      findings.push({
        kind: "png-text",
        detail: `PNG ${type} text chunk detected (${length} bytes${preview ? `: "${preview.slice(0, 60)}"` : ""})`,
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
    } else if (type === "IEND") {
      if (length !== 0) {
        malformedReason = `IEND chunk must have 0 length (found ${length})`;
        break;
      }
      seenIend = true;
      iendEnd = dataEnd + 4;
      break;
    }

    offset = dataEnd + 4;
    chunkIndex += 1;
  }

  if (!malformedReason && !seenIhdr) {
    malformedReason = "missing IHDR header chunk";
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

    if (marker === 0xfe) {
      const comment = buf
        .subarray(offset + 2, Math.min(offset + segLen, offset + 82))
        .toString("utf8")
        .replace(/[^\x20-\x7e]/g, " ")
        .trim();
      findings.push({
        kind: "jpeg-hidden",
        detail: `JPEG COM comment segment detected (${segLen - 2} bytes${comment ? `: "${comment}"` : ""})`,
      });
    }

    offset += segLen;

    if (marker === 0xda) {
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

  if (!malformedReason && !seenSos) {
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
): { readonly ok: boolean; readonly nextOffset: number; readonly bytes: Buffer } {
  const chunks: Buffer[] = [];
  let offset = startOffset;
  let total = 0;
  let subSteps = 0;
  while (offset < buf.length && subSteps < 100_000) {
    subSteps += 1;
    const subLen = buf[offset]!;
    offset += 1;
    if (subLen === 0) {
      return { ok: true, nextOffset: offset, bytes: Buffer.concat(chunks) };
    }
    if (offset + subLen > buf.length) {
      return { ok: false, nextOffset: buf.length, bytes: Buffer.concat(chunks) };
    }
    if (total < 256) {
      const take = Math.min(subLen, 256 - total);
      chunks.push(buf.subarray(offset, offset + take));
      total += take;
    }
    offset += subLen;
  }
  return { ok: false, nextOffset: offset, bytes: Buffer.concat(chunks) };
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
          detail: `GIF Comment Extension detected (${sub.bytes.length} bytes${preview ? `: "${preview}"` : ""})`,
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

  // 3. SVG active content inspection (after binary magic rejection).
  if (ext === ".svg") {
    const text = buf.toString("utf8");
    const match = SVG_ACTIVE_RE.exec(text);
    if (match) {
      return {
        findings: [
          {
            kind: "svg-active",
            detail: `Active SVG construct "${match[0]}" detected`,
          },
        ],
        isAllowlistedImage: true,
      };
    }
    return { findings: [], isAllowlistedImage: true };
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

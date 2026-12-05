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

function scanPng(buf: Buffer): readonly BinaryImageFinding[] {
  if (!hasPrefix(buf, PNG_SIGNATURE)) return [];
  const findings: BinaryImageFinding[] = [];
  let offset = 8;
  let iendEnd = -1;

  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) break;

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
      iendEnd = dataEnd + 4;
      break;
    }

    offset = dataEnd + 4;
  }

  if (iendEnd !== -1 && iendEnd < buf.length) {
    findings.push({
      kind: "png-text",
      detail: `PNG contains ${buf.length - iendEnd} trailing polyglot byte(s) after IEND`,
    });
  }

  return findings;
}

function scanJpeg(buf: Buffer): readonly BinaryImageFinding[] {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return [];
  const findings: BinaryImageFinding[] = [];
  let offset = 2;

  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) break;
    while (offset < buf.length && buf[offset] === 0xff) offset += 1;
    if (offset >= buf.length) break;
    const marker = buf[offset] ?? 0;
    offset += 1;

    if (marker === 0xd9) {
      if (offset < buf.length) {
        findings.push({
          kind: "jpeg-hidden",
          detail: `JPEG contains ${buf.length - offset} trailing polyglot byte(s) after EOI`,
        });
      }
      break;
    }
    if (marker === 0xda) {
      const eoiIdx = buf.lastIndexOf(Buffer.from([0xff, 0xd9]));
      if (eoiIdx !== -1 && eoiIdx + 2 < buf.length) {
        findings.push({
          kind: "jpeg-hidden",
          detail: `JPEG contains ${buf.length - (eoiIdx + 2)} trailing polyglot byte(s) after EOI`,
        });
      }
      break;
    }
    if (offset + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) break;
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
  }

  return findings;
}

function readGifSubBlocks(buf: Buffer, startOffset: number): { readonly nextOffset: number; readonly bytes: Buffer } {
  const chunks: Buffer[] = [];
  let offset = startOffset;
  let total = 0;
  while (offset < buf.length) {
    const subLen = buf[offset] ?? 0;
    offset += 1;
    if (subLen === 0) break;
    const end = Math.min(offset + subLen, buf.length);
    if (total < 256) {
      chunks.push(buf.subarray(offset, end));
      total += end - offset;
    }
    offset = end;
  }
  return { nextOffset: offset, bytes: Buffer.concat(chunks) };
}

function scanGif(buf: Buffer): readonly BinaryImageFinding[] {
  if (!hasPrefix(buf, GIF87A_SIGNATURE) && !hasPrefix(buf, GIF89A_SIGNATURE)) return [];
  if (buf.length < 13) return [];
  const findings: BinaryImageFinding[] = [];
  let offset = 6;
  const packed = buf[offset + 4] ?? 0;
  offset += 7; // Logical Screen Descriptor

  if ((packed & 0x80) !== 0) {
    const gctSize = 3 * (1 << ((packed & 0x07) + 1));
    offset += gctSize;
  }

  let steps = 0;
  while (offset < buf.length && steps < 10_000) {
    steps += 1;
    const blockId = buf[offset] ?? 0;
    offset += 1;

    if (blockId === 0x3b) {
      if (offset < buf.length) {
        findings.push({
          kind: "gif-hidden",
          detail: `GIF contains ${buf.length - offset} trailing polyglot byte(s) after Trailer`,
        });
      }
      break;
    }

    if (blockId === 0x21) {
      if (offset >= buf.length) break;
      const label = buf[offset] ?? 0;
      offset += 1;
      const sub = readGifSubBlocks(buf, offset);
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
      if (offset + 9 > buf.length) break;
      const imgPacked = buf[offset + 8] ?? 0;
      offset += 9;
      if ((imgPacked & 0x80) !== 0) {
        const lctSize = 3 * (1 << ((imgPacked & 0x07) + 1));
        offset += lctSize;
      }
      if (offset >= buf.length) break;
      offset += 1; // LZW minimum code size
      const sub = readGifSubBlocks(buf, offset);
      offset = sub.nextOffset;
      continue;
    }

    break;
  }

  return findings;
}

export function scanBinaryOrImageFile(
  relPath: string,
  buf: Buffer,
): BinaryImageScanResult {
  const ext = extname(relPath).toLowerCase();

  // 1. Magic bytes ALWAYS take precedence over file extension (catches ELF renamed .png/.svg).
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

  // 2. Allowlisted raster images verified by real signature.
  if (hasPrefix(buf, PNG_SIGNATURE)) {
    return { findings: scanPng(buf), isAllowlistedImage: true };
  }

  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xd8) {
    return { findings: scanJpeg(buf), isAllowlistedImage: true };
  }

  if (hasPrefix(buf, GIF87A_SIGNATURE) || hasPrefix(buf, GIF89A_SIGNATURE)) {
    return { findings: scanGif(buf), isAllowlistedImage: true };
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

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
]);

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

const SVG_ACTIVE_RE =
  /<\s*(?:script|foreignObject|iframe|embed|object)\b|\bon[a-z]+\s*=|javascript\s*:|(?:xlink:)?href\s*=\s*["']\s*https?:\/\//i;

export interface BinaryImageFinding {
  readonly kind: "binary" | "svg-active" | "png-text" | "jpeg-hidden" | "gif-hidden";
  readonly detail: string;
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
      // Scan for EOI marker FF D9 from the end to detect trailing polyglot bytes.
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

export function scanBinaryOrImageFile(
  relPath: string,
  buf: Buffer,
): readonly BinaryImageFinding[] {
  const ext = extname(relPath).toLowerCase();

  if (ext === ".svg") {
    const text = buf.toString("utf8");
    const match = SVG_ACTIVE_RE.exec(text);
    if (match) {
      return [
        {
          kind: "svg-active",
          detail: `Active SVG construct "${match[0]}" detected`,
        },
      ];
    }
    return [];
  }

  if (ext === ".png" || hasPrefix(buf, PNG_SIGNATURE)) {
    return scanPng(buf);
  }

  if (ext === ".jpg" || ext === ".jpeg" || (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xd8)) {
    return scanJpeg(buf);
  }

  for (const magic of BINARY_MAGIC_PREFIXES) {
    if (hasPrefix(buf, magic.bytes)) {
      return [
        {
          kind: "binary",
          detail: `Unallowlisted binary/archive (${magic.label}) detected`,
        },
      ];
    }
  }

  if (BINARY_EXTENSIONS.has(ext)) {
    return [
      {
        kind: "binary",
        detail: `Unallowlisted binary extension "${ext}" detected`,
      },
    ];
  }

  return [];
}

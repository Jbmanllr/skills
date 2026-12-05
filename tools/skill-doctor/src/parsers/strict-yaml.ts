import { isAlias, isMap, isPair, isScalar, isSeq, parseDocument, Scalar } from "yaml";
import type { StrictYamlResult } from "../types.ts";
import { YAML_LIMITS } from "../thresholds.ts";

const FORBIDDEN_PROTO_KEYS = new Set<string>(["__proto__", "constructor", "prototype"]);

interface FrontmatterSplit {
  readonly ok: boolean;
  readonly yamlText: string;
  readonly body: string;
  readonly bodyStartLine: number;
  readonly frontmatterEndLine: number;
  readonly error?: string;
}

const CLOSING_DELIM_RE = /^---[ \t]*$/;

export function splitFrontmatter(text: string): FrontmatterSplit {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length === 0 || !CLOSING_DELIM_RE.test(lines[0] ?? "")) {
    return {
      ok: false,
      yamlText: "",
      body: normalized,
      bodyStartLine: 1,
      frontmatterEndLine: 0,
      error: "SKILL.md must begin with a '---' YAML frontmatter delimiter on line 1",
    };
  }

  let closingIdx = -1;
  for (let i = 1; i < lines.length; i += 1) {
    // Closing delimiter MUST start at column 0 so indented `---` inside a YAML block scalar never truncates frontmatter.
    if (CLOSING_DELIM_RE.test(lines[i] ?? "")) {
      closingIdx = i;
      break;
    }
  }

  if (closingIdx === -1) {
    return {
      ok: false,
      yamlText: "",
      body: "",
      bodyStartLine: 1,
      frontmatterEndLine: 0,
      error: "SKILL.md frontmatter is missing a closing '---' delimiter",
    };
  }

  const yamlText = lines.slice(1, closingIdx).join("\n");
  const body = lines.slice(closingIdx + 1).join("\n");
  return {
    ok: true,
    yamlText,
    body,
    bodyStartLine: closingIdx + 2,
    frontmatterEndLine: closingIdx + 1,
  };
}

function lineNumberAtOffset(text: string, offset: number, baseLine: number): number {
  let line = baseLine;
  const max = Math.min(offset, text.length);
  for (let i = 0; i < max; i += 1) {
    if (text.charCodeAt(i) === 10) {
      line += 1;
    }
  }
  return line;
}

interface WalkStats {
  nodes: number;
  errors: string[];
  readonly yamlText: string;
  readonly blockContentLines: Set<number>;
}

function recordBlockScalarContentLines(
  yamlText: string,
  range: readonly [number, number, number],
  out: Set<number>,
): void {
  const startLineIdx = lineNumberAtOffset(yamlText, range[0], 0);
  const endOffset = Math.max(range[0], range[1] - 1);
  const endLineIdx = lineNumberAtOffset(yamlText, endOffset, 0);
  for (let ln = startLineIdx + 1; ln <= endLineIdx; ln += 1) {
    out.add(ln);
  }
}

function walkYamlNode(node: unknown, depth: number, stats: WalkStats): void {
  if (node === null || node === undefined) {
    return;
  }
  stats.nodes += 1;
  if (stats.nodes > YAML_LIMITS.maxNodes) {
    if (!stats.errors.some((e) => e.includes("node limit"))) {
      stats.errors.push(`YAML frontmatter exceeds maximum node limit (${YAML_LIMITS.maxNodes})`);
    }
    return;
  }
  if (depth > YAML_LIMITS.maxDepth) {
    if (!stats.errors.some((e) => e.includes("nesting depth"))) {
      stats.errors.push(`YAML frontmatter exceeds maximum nesting depth (${YAML_LIMITS.maxDepth})`);
    }
    return;
  }

  if (isAlias(node)) {
    stats.errors.push(`YAML alias '*${node.source}' is forbidden in strict YAML`);
    return;
  }

  if (typeof node === "object" && "anchor" in node && typeof node.anchor === "string" && node.anchor.length > 0) {
    stats.errors.push(`YAML anchor '&${node.anchor}' is forbidden in strict YAML`);
  }

  if (typeof node === "object" && "tag" in node && typeof node.tag === "string" && node.tag.length > 0) {
    stats.errors.push(`Custom YAML tag '${node.tag}' is forbidden in strict YAML`);
  }

  if (
    isScalar(node) &&
    (node.type === Scalar.BLOCK_LITERAL || node.type === Scalar.BLOCK_FOLDED) &&
    node.range
  ) {
    recordBlockScalarContentLines(stats.yamlText, node.range, stats.blockContentLines);
  }

  if (isMap(node)) {
    for (const item of node.items) {
      if (!isPair(item)) continue;
      if (!isScalar(item.key)) {
        stats.errors.push("Complex non-scalar YAML mapping keys are forbidden");
      } else {
        const keyVal = item.key.value;
        if (keyVal === "<<") {
          stats.errors.push("YAML merge key '<<' is forbidden in strict YAML");
        } else if (typeof keyVal !== "string") {
          stats.errors.push(`YAML mapping keys must be strings, got ${typeof keyVal}`);
        } else if (FORBIDDEN_PROTO_KEYS.has(keyVal)) {
          stats.errors.push(`YAML mapping key '${keyVal}' is forbidden in strict YAML`);
        }
      }
      walkYamlNode(item.key, depth + 1, stats);
      walkYamlNode(item.value, depth + 1, stats);
    }
    return;
  }

  if (isSeq(node)) {
    for (const item of node.items) {
      walkYamlNode(item, depth + 1, stats);
    }
  }
}

function toNullProtoValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(toNullProtoValue);
  }
  if (value !== null && typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      const out = Object.create(null) as Record<string, unknown>;
      for (const [k, v] of Object.entries(value)) {
        if (FORBIDDEN_PROTO_KEYS.has(k)) continue;
        out[k] = toNullProtoValue(v);
      }
      return out;
    }
  }
  return value;
}

function isYamlQuoteOpenerBoundary(prevCode: number): boolean {
  return (
    prevCode === 10 || // \n
    prevCode === 13 || // \r
    prevCode === 32 || // space
    prevCode === 9 || // tab
    prevCode === 58 || // :
    prevCode === 44 || // ,
    prevCode === 91 || // [
    prevCode === 123 || // {
    prevCode === 45 || // -
    prevCode === 63 // ?
  );
}

function countFlowCollectionStarts(yamlText: string): number {
  let count = 0;
  let inSingle = false;
  let inDouble = false;
  let inComment = false;
  for (let i = 0; i < yamlText.length; i += 1) {
    const ch = yamlText.charCodeAt(i);
    if (inComment) {
      if (ch === 10 || ch === 13) inComment = false;
      continue;
    }
    if (inSingle) {
      if (ch === 39) {
        if (yamlText.charCodeAt(i + 1) === 39) {
          i += 1;
        } else {
          inSingle = false;
        }
      }
      continue;
    }
    if (inDouble) {
      if (ch === 92) {
        i += 1;
      } else if (ch === 34) {
        inDouble = false;
      }
      continue;
    }
    if (ch === 39) {
      if (i === 0 || isYamlQuoteOpenerBoundary(yamlText.charCodeAt(i - 1))) {
        inSingle = true;
      }
      continue;
    }
    if (ch === 34) {
      if (i === 0 || isYamlQuoteOpenerBoundary(yamlText.charCodeAt(i - 1))) {
        inDouble = true;
      }
      continue;
    }
    if (ch === 35) {
      const prev = i === 0 ? 10 : yamlText.charCodeAt(i - 1);
      if (prev === 10 || prev === 13 || prev === 32 || prev === 9) {
        inComment = true;
      }
      continue;
    }
    if (ch === 91 || ch === 123) {
      count += 1;
      if (count > YAML_LIMITS.maxNodes) {
        return count;
      }
    }
  }
  return count;
}

export function parseStrictYamlDocument(
  yamlText: string,
  baseLine = 1,
): Omit<StrictYamlResult, "frontmatterEndLine" | "body" | "bodyStartLine"> {
  const errors: string[] = [];
  const rawScalarMap = new Map<string, string>();
  const keyLines = new Map<string, number>();

  const byteLen = Buffer.byteLength(yamlText, "utf8");
  if (byteLen > YAML_LIMITS.maxBytes) {
    return {
      ok: false,
      data: null,
      rawScalarMap,
      keyLines,
      errors: [`YAML content exceeds ${YAML_LIMITS.maxBytes} byte limit (${byteLen} bytes)`],
    };
  }

  if (countFlowCollectionStarts(yamlText) > YAML_LIMITS.maxNodes) {
    return {
      ok: false,
      data: null,
      rawScalarMap,
      keyLines,
      errors: [
        `YAML frontmatter exceeds maximum flow-collection limit (${YAML_LIMITS.maxNodes})`,
      ],
    };
  }

  const doc = parseDocument(yamlText, {
    strict: true,
    uniqueKeys: true,
    merge: false,
  });

  for (const err of doc.errors) {
    errors.push(err.message.split("\n")[0] ?? err.message);
  }
  for (const warn of doc.warnings) {
    errors.push(warn.message.split("\n")[0] ?? warn.message);
  }

  const blockContentLines = new Set<number>();
  const stats: WalkStats = { nodes: 0, errors, yamlText, blockContentLines };
  walkYamlNode(doc.contents, 0, stats);

  // Reject leading tab indentation on YAML structure lines while allowing literal tab
  // characters inside parsed YAML block-scalar (`|` / `>`) content.
  const yamlLines = yamlText.split("\n");
  for (let i = 0; i < yamlLines.length; i += 1) {
    if (blockContentLines.has(i)) continue;
    const line = yamlLines[i] ?? "";
    if (/^[ ]*\t/.test(line)) {
      errors.push(`Tab indentation is forbidden in strict YAML (line ${baseLine + i})`);
      break;
    }
  }

  if (errors.length > 0) {
    return { ok: false, data: null, rawScalarMap, keyLines, errors };
  }

  if (!isMap(doc.contents)) {
    return {
      ok: false,
      data: null,
      rawScalarMap,
      keyLines,
      errors: ["YAML content must be a mapping"],
    };
  }

  for (const pair of doc.contents.items) {
    if (!isPair(pair) || !isScalar(pair.key) || typeof pair.key.value !== "string") {
      continue;
    }
    const key = pair.key.value;
    if (pair.key.range) {
      keyLines.set(key, lineNumberAtOffset(yamlText, pair.key.range[0], baseLine));
    }
    if (isScalar(pair.value) && pair.value.range) {
      const [start, end] = pair.value.range;
      rawScalarMap.set(key, yamlText.slice(start, end).trim());
    }
  }

  const rawJs: unknown = doc.toJS({ maxAliasCount: 0 });
  if (rawJs === null || typeof rawJs !== "object" || Array.isArray(rawJs)) {
    return {
      ok: false,
      data: null,
      rawScalarMap,
      keyLines,
      errors: ["YAML content must resolve to a key-value mapping"],
    };
  }

  const mapping = Object.create(null) as Record<string, unknown>;
  for (const [k, v] of Object.entries(rawJs)) {
    if (FORBIDDEN_PROTO_KEYS.has(k)) continue;
    mapping[k] = toNullProtoValue(v);
  }

  return { ok: true, data: mapping, rawScalarMap, keyLines, errors: [] };
}

export function extractAndParseFrontmatter(skillMdText: string): StrictYamlResult {
  const split = splitFrontmatter(skillMdText);
  if (!split.ok) {
    return {
      ok: false,
      data: null,
      rawScalarMap: new Map<string, string>(),
      keyLines: new Map<string, number>(),
      errors: [split.error ?? "Invalid YAML frontmatter"],
      frontmatterEndLine: split.frontmatterEndLine,
      body: split.body,
      bodyStartLine: split.bodyStartLine,
    };
  }

  const parsed = parseStrictYamlDocument(split.yamlText, 2);
  return {
    ...parsed,
    frontmatterEndLine: split.frontmatterEndLine,
    body: split.body,
    bodyStartLine: split.bodyStartLine,
  };
}

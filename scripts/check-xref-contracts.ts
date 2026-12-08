#!/usr/bin/env node
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  discoverSkills,
  existsCaseSensitive,
  safeDecodeUtf8,
} from "../tools/skill-doctor/src/discovery.ts";
import { isMainModule } from "../tools/skill-doctor/src/fs-utils.ts";
import {
  analyzeCodeFences,
  MAX_REGEX_LINE_LENGTH,
} from "../tools/skill-doctor/src/parsers/markdown.ts";
import { extractValidSkillsShPaths } from "../tools/skill-doctor/src/rules/spec.ts";
import type { SkillArtifact } from "../tools/skill-doctor/src/types.ts";

export interface XrefAllowlist {
  readonly externalOptionalPeers: ReadonlySet<string>;
  readonly plannedRepoPeers: ReadonlyMap<string, ReadonlySet<string>>;
  readonly stackOwnedTools: readonly string[];
}

export interface XrefCheckResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly checkedSkills: number;
  readonly checkedRefs: number;
}

type AllowlistParseResult =
  | { readonly ok: true; readonly allowlist: XrefAllowlist }
  | { readonly ok: false; readonly error: string };

const MANDATORY_STACK_SLOTS: readonly string[] = [
  "references/v0-toolchain.md",
  "references/design-and-idioms.md",
  "references/review-footguns.md",
  "references/testing-and-perf.md",
];

const MANDATORY_STACK_SLOT_SET: ReadonlySet<string> = new Set(MANDATORY_STACK_SLOTS);

const SLOT5_PERMITTED_PACKS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["migrations-rls.md", new Set(["stack-postgres-data"])],
  ["a11y-rendering.md", new Set(["stack-web-ui"])],
  ["unsafe-ffi-formal.md", new Set(["stack-rust", "stack-c-cpp"])],
]);

const STACK_SKILL_MAX_LINES = 200;
const STACK_SKILL_MAX_BODY_BYTES = 8_000;

const VALID_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const VALID_ALLOWLIST_SLOT_RE = /^(?:references|scripts)\/[a-z0-9-]+\.(?:md|mjs)$/;
const VALID_REF_TARGET_RE = /^(?:references|scripts)\/[a-zA-Z0-9._-]+\.(?:md|mjs)$/;
const PLACEHOLDER_ANGLE_RE = /[<>]/;

const PATTERN_A_RE =
  /`([a-z0-9]+(?:-[a-z0-9]+)*)`(?:'|\u2019)s\s+`((?:references|scripts)\/[^`\s]+\.(?:md|mjs))`/g;
const ITS_TARGET_RE = /\bits\s+`((?:references|scripts)\/[^`\s]+\.(?:md|mjs))`/g;
const BACKTICK_SLUG_RE = /`([a-z0-9]+(?:-[a-z0-9]+)*)`/g;
const STRONG_BEFORE_RE = /\b(?:load|invoke|use|see|follow|delegate\s+to|hand\s+off\s+to)\s+(?:the\s+)?$/i;
const STRONG_AFTER_POSSESSIVE_RE = /^(?:'|\u2019)s\b/;
const STRONG_AFTER_SKILL_RE = /^\s+skill\b/i;
const STRONG_AFTER_INSTALLED_RE = /^(?:\s+skill)?\s+is\s+(?:installed|present|available)\b/i;
const STRONG_AFTER_IMMEDIATE_ITS_RE =
  /^\s*(?:,\s*|\band\s+)(?:(?:load|run|read|use|invoke|follow|check|see)\s+(?:only\s+)?)?$/i;

const COUNTEREXAMPLE_LINE_RE =
  /\b(?:avoid|never\s+hardcode|never\s+embed|never\s+name|do\s+not\s+hardcode|don't\s+hardcode|anti-?pattern|counterexample)\b/i;

const INTERNAL_ATLAS_TAG_RE = /\bPack [B-F](?:[0-9]+)?\b/g;

const MAX_PLAIN_ANTECEDENT_DISTANCE = 160;

const EMPTY_ALLOWLIST: XrefAllowlist = {
  externalOptionalPeers: new Set(),
  plannedRepoPeers: new Map(),
  stackOwnedTools: [],
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getMetadataString(skill: SkillArtifact, key: string): string | undefined {
  const data = skill.frontmatter.data;
  if (!data) return undefined;
  const meta = data["metadata"];
  if (!isPlainRecord(meta)) return undefined;
  const val = meta[key];
  return typeof val === "string" ? val : undefined;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isRegularFileCaseSensitive(baseDir: string, relPosixPath: string): boolean {
  if (!existsCaseSensitive(baseDir, relPosixPath)) return false;
  try {
    const stat = lstatSync(join(baseDir, relPosixPath));
    return stat.isFile();
  } catch {
    return false;
  }
}

function parseStringArray(
  raw: unknown,
  fieldName: string,
  itemValidator?: (item: string) => boolean,
): { readonly ok: true; readonly values: readonly string[] } | { readonly ok: false; readonly error: string } {
  if (!Array.isArray(raw)) {
    return { ok: false, error: `"${fieldName}" must be an array of strings` };
  }
  const values: string[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (typeof item !== "string" || item.trim().length === 0) {
      return { ok: false, error: `"${fieldName}[${i}]" must be a non-empty string` };
    }
    if (itemValidator && !itemValidator(item)) {
      return { ok: false, error: `"${fieldName}[${i}]" has invalid value "${item}"` };
    }
    values.push(item);
  }
  return { ok: true, values };
}

function parseAllowlistJson(raw: unknown, sourceLabel: string): AllowlistParseResult {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: `[xref/allowlist-invalid] ${sourceLabel}: root value must be a JSON object` };
  }

  if ("version" in raw && raw["version"] !== 1) {
    return { ok: false, error: `[xref/allowlist-invalid] ${sourceLabel}: unsupported "version" (expected 1)` };
  }

  const externalParsed = parseStringArray(
    raw["externalOptionalPeers"],
    "externalOptionalPeers",
    (s) => VALID_SLUG_RE.test(s),
  );
  if (!externalParsed.ok) {
    return { ok: false, error: `[xref/allowlist-invalid] ${sourceLabel}: ${externalParsed.error}` };
  }

  const toolsParsed = parseStringArray(raw["stackOwnedTools"], "stackOwnedTools");
  if (!toolsParsed.ok) {
    return { ok: false, error: `[xref/allowlist-invalid] ${sourceLabel}: ${toolsParsed.error}` };
  }

  const plannedRaw = raw["plannedRepoPeers"];
  if (!isPlainRecord(plannedRaw)) {
    return {
      ok: false,
      error: `[xref/allowlist-invalid] ${sourceLabel}: "plannedRepoPeers" must be a JSON object mapping skill slugs to slot arrays`,
    };
  }

  const plannedRepoPeers = new Map<string, ReadonlySet<string>>();
  for (const [slug, slotsRaw] of Object.entries(plannedRaw)) {
    if (!VALID_SLUG_RE.test(slug)) {
      return {
        ok: false,
        error: `[xref/allowlist-invalid] ${sourceLabel}: plannedRepoPeers key "${slug}" is not a valid skill slug`,
      };
    }
    const slotsParsed = parseStringArray(
      slotsRaw,
      `plannedRepoPeers.${slug}`,
      (s) => VALID_ALLOWLIST_SLOT_RE.test(s),
    );
    if (!slotsParsed.ok) {
      return { ok: false, error: `[xref/allowlist-invalid] ${sourceLabel}: ${slotsParsed.error}` };
    }
    plannedRepoPeers.set(slug, new Set(slotsParsed.values));
  }

  return {
    ok: true,
    allowlist: {
      externalOptionalPeers: new Set(externalParsed.values),
      plannedRepoPeers,
      stackOwnedTools: toolsParsed.values,
    },
  };
}

function loadAllowlistFile(filePath: string, sourceLabel: string): AllowlistParseResult {
  let text: string;
  try {
    text = readFileSync(filePath, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `[xref/allowlist-invalid] ${sourceLabel}: failed to read file (${msg})` };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `[xref/allowlist-invalid] ${sourceLabel}: invalid JSON (${msg})` };
  }

  return parseAllowlistJson(parsed, sourceLabel);
}

function resolveAllowlist(repoRoot: string): AllowlistParseResult {
  const repoAllowlistPath = join(repoRoot, "scripts", "xref-allowlist.json");
  if (existsSync(repoAllowlistPath)) {
    return loadAllowlistFile(repoAllowlistPath, "scripts/xref-allowlist.json");
  }

  // Fallback for minimal temporary repo fixtures (e.g. sync-rules-doc tests) that omit scripts/xref-allowlist.json.
  const bundledAllowlistPath = join(dirname(fileURLToPath(import.meta.url)), "xref-allowlist.json");
  if (existsSync(bundledAllowlistPath)) {
    const bundled = loadAllowlistFile(bundledAllowlistPath, "bundled scripts/xref-allowlist.json");
    if (bundled.ok) return bundled;
  }

  return { ok: true, allowlist: EMPTY_ALLOWLIST };
}

interface ScannableDoc {
  readonly filePath: string;
  readonly text: string;
  readonly startLine: number;
}

function collectScannableDocs(skill: SkillArtifact): readonly ScannableDoc[] {
  const docs: ScannableDoc[] = [
    {
      filePath: skill.skillMdRelPath,
      text: skill.body,
      startLine: skill.bodyStartLine,
    },
  ];
  const skillPrefix = skill.skillMdRelPath.replace(/SKILL\.md$/i, "");

  for (const file of skill.files) {
    if (!file.isRegularFile || file.rawBytes === null) continue;
    if (!file.relPath.startsWith("references/") || !file.relPath.endsWith(".md")) continue;
    const decoded = safeDecodeUtf8(file.rawBytes);
    if (decoded.invalid) continue;
    docs.push({
      filePath: `${skillPrefix}${file.relPath}`,
      text: decoded.text,
      startLine: 1,
    });
  }

  return docs;
}

function checkStackSlotSchema(skill: SkillArtifact, errors: string[]): void {
  const layer = getMetadataString(skill, "layer");
  const isStackPack =
    layer === "stack" || skill.name.startsWith("stack-") || skill.dirName.startsWith("stack-");
  if (!isStackPack) return;

  if (layer !== "stack") {
    errors.push(
      `[xref/stack-slot-schema] ${skill.skillMdRelPath}: stack pack "${skill.name}" must declare metadata.layer: "stack"`,
    );
  }

  const slotSchema = getMetadataString(skill, "slot_schema");
  if (slotSchema !== "v1") {
    errors.push(
      `[xref/stack-slot-schema] ${skill.skillMdRelPath}: stack pack "${skill.name}" must declare metadata.slot_schema: "v1"`,
    );
  }

  for (const slot of MANDATORY_STACK_SLOTS) {
    if (!isRegularFileCaseSensitive(skill.skillDir, slot)) {
      errors.push(
        `[xref/stack-slot-schema] ${skill.skillMdRelPath}: stack pack "${skill.name}" is missing mandatory slot "${slot}"`,
      );
    }
  }

  for (const file of skill.files) {
    if (!file.relPath.startsWith("references/")) continue;
    if (MANDATORY_STACK_SLOT_SET.has(file.relPath)) continue;

    const rest = file.relPath.slice("references/".length);
    if (rest.includes("/")) {
      errors.push(
        `[xref/stack-slot-schema] ${skill.skillMdRelPath}: stack pack "${skill.name}" contains disallowed nested reference "${file.relPath}"`,
      );
      continue;
    }

    const permittedPacks = SLOT5_PERMITTED_PACKS.get(rest);
    if (!permittedPacks) {
      errors.push(
        `[xref/stack-slot-schema] ${skill.skillMdRelPath}: stack pack "${skill.name}" contains disallowed extra reference "${file.relPath}"`,
      );
      continue;
    }

    if (!permittedPacks.has(skill.name)) {
      const allowedList = [...permittedPacks].sort().join(", ");
      errors.push(
        `[xref/stack-slot-schema] ${skill.skillMdRelPath}: Slot 5 "${file.relPath}" is not permitted for stack pack "${skill.name}" (allowed only for: ${allowedList})`,
      );
    }
  }

  if (skill.lineCount > STACK_SKILL_MAX_LINES) {
    errors.push(
      `[xref/stack-slot-schema] ${skill.skillMdRelPath}: stack pack "${skill.name}" SKILL.md has ${skill.lineCount} lines (max ${STACK_SKILL_MAX_LINES})`,
    );
  }

  if (skill.bodyByteLength > STACK_SKILL_MAX_BODY_BYTES) {
    errors.push(
      `[xref/stack-slot-schema] ${skill.skillMdRelPath}: stack pack "${skill.name}" SKILL.md body is ${skill.bodyByteLength} bytes (max ${STACK_SKILL_MAX_BODY_BYTES})`,
    );
  }
}

interface ExtractedPeerRef {
  readonly slug: string;
  readonly targetPath: string;
}

function findSentenceAndClauseBounds(
  line: string,
  limitIdx: number,
): { readonly sentenceStart: number; readonly clauseStart: number } {
  let sentenceStart = 0;
  let clauseStart = 0;
  let inBacktick = false;

  for (let i = 0; i < limitIdx; i += 1) {
    const ch = line[i];
    if (ch === "`") {
      inBacktick = !inBacktick;
      continue;
    }
    if (inBacktick) continue;
    if (ch === ";") {
      clauseStart = i + 1;
    } else if (ch === "." || ch === "?" || ch === "!") {
      const next = line[i + 1];
      if (next === undefined || /\s/.test(next)) {
        sentenceStart = i + 1;
        clauseStart = i + 1;
      }
    }
  }

  return { sentenceStart, clauseStart };
}

function pickAntecedentSlugInSegment(segment: string): {
  readonly slug: string | null;
  readonly isStrong: boolean;
} {
  let rightmostStrong: string | null = null;
  let rightmostPlain: { readonly slug: string; readonly endIdx: number } | null = null;

  BACKTICK_SLUG_RE.lastIndex = 0;
  let m = BACKTICK_SLUG_RE.exec(segment);
  while (m !== null) {
    const slug = m[1];
    if (slug) {
      const startIdx = m.index;
      const endIdx = startIdx + m[0].length;
      const before = segment.slice(Math.max(0, startIdx - 32), startIdx);
      const after = segment.slice(endIdx, Math.min(segment.length, endIdx + 32));
      const tailToIts = segment.slice(endIdx);
      const isStrong =
        STRONG_AFTER_POSSESSIVE_RE.test(after) ||
        STRONG_AFTER_SKILL_RE.test(after) ||
        STRONG_AFTER_INSTALLED_RE.test(after) ||
        STRONG_AFTER_IMMEDIATE_ITS_RE.test(tailToIts) ||
        STRONG_BEFORE_RE.test(before);
      if (isStrong) {
        rightmostStrong = slug;
      }
      rightmostPlain = { slug, endIdx };
    }
    m = BACKTICK_SLUG_RE.exec(segment);
  }

  if (rightmostStrong !== null) {
    return { slug: rightmostStrong, isStrong: true };
  }
  if (rightmostPlain !== null && segment.length - rightmostPlain.endIdx <= MAX_PLAIN_ANTECEDENT_DISTANCE) {
    return { slug: rightmostPlain.slug, isStrong: false };
  }
  return { slug: null, isStrong: false };
}

function extractPossessivePeerRefsFromLine(line: string): readonly ExtractedPeerRef[] {
  if (line.length > MAX_REGEX_LINE_LENGTH || !line.includes("`")) {
    return [];
  }

  const refs: ExtractedPeerRef[] = [];
  const seen = new Set<string>();

  // Pattern A: `<slug>`'s `<references|scripts/...>` (ASCII ' or curly U+2019).
  PATTERN_A_RE.lastIndex = 0;
  let matchA = PATTERN_A_RE.exec(line);
  while (matchA !== null) {
    const slug = matchA[1];
    const targetPath = matchA[2];
    if (
      slug &&
      targetPath &&
      !PLACEHOLDER_ANGLE_RE.test(targetPath) &&
      !targetPath.includes("..") &&
      VALID_REF_TARGET_RE.test(targetPath)
    ) {
      const key = `${slug}:${targetPath}`;
      if (!seen.has(key)) {
        seen.add(key);
        refs.push({ slug, targetPath });
      }
    }
    matchA = PATTERN_A_RE.exec(line);
  }

  // Pattern B + conjunctive `and its`: resolve each `its `<targetPath>`` to its same-sentence antecedent slug.
  let lastSentenceStart = -1;
  let lastResolvedInSentence: string | null = null;

  ITS_TARGET_RE.lastIndex = 0;
  let matchB = ITS_TARGET_RE.exec(line);
  while (matchB !== null) {
    const targetPath = matchB[1];
    const itsStart = matchB.index;
    if (
      targetPath &&
      !PLACEHOLDER_ANGLE_RE.test(targetPath) &&
      !targetPath.includes("..") &&
      VALID_REF_TARGET_RE.test(targetPath)
    ) {
      const bounds = findSentenceAndClauseBounds(line, itsStart);
      if (bounds.sentenceStart !== lastSentenceStart) {
        lastSentenceStart = bounds.sentenceStart;
        lastResolvedInSentence = null;
      }

      const clauseSegment = line.slice(bounds.clauseStart, itsStart);
      let picked = pickAntecedentSlugInSegment(clauseSegment);

      if (picked.slug === null && bounds.clauseStart > bounds.sentenceStart) {
        const sentenceSegment = line.slice(bounds.sentenceStart, itsStart);
        picked = pickAntecedentSlugInSegment(sentenceSegment);
      }

      const resolvedSlug: string | null = picked.slug ?? lastResolvedInSentence;
      if (resolvedSlug !== null) {
        lastResolvedInSentence = resolvedSlug;
        const key = `${resolvedSlug}:${targetPath}`;
        if (!seen.has(key)) {
          seen.add(key);
          refs.push({ slug: resolvedSlug, targetPath });
        }
      }
    }
    matchB = ITS_TARGET_RE.exec(line);
  }

  return refs;
}

function checkValidPeerSlots(params: {
  readonly skill: SkillArtifact;
  readonly docs: readonly ScannableDoc[];
  readonly onDiskSkillsBySlug: ReadonlyMap<string, SkillArtifact>;
  readonly allowlist: XrefAllowlist;
  readonly errors: string[];
}): number {
  const { docs, onDiskSkillsBySlug, allowlist, errors } = params;
  let checkedRefs = 0;

  for (const doc of docs) {
    const fences = analyzeCodeFences(doc.text, doc.startLine);
    const lines = doc.text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");

    for (let i = 0; i < lines.length; i += 1) {
      if (fences.lineInFence[i]) continue;
      const lineText = lines[i] ?? "";
      const lineNo = doc.startLine + i;
      const refs = extractPossessivePeerRefsFromLine(lineText);

      for (const ref of refs) {
        checkedRefs += 1;

        // Rule: whenever skills/<slug>/SKILL.md exists on disk, disk is ALWAYS the sole source of truth.
        const onDiskPeer = onDiskSkillsBySlug.get(ref.slug);
        if (onDiskPeer !== undefined) {
          if (!isRegularFileCaseSensitive(onDiskPeer.skillDir, ref.targetPath)) {
            errors.push(
              `[xref/valid-peer-slot] ${doc.filePath}:${lineNo}: peer skill "${ref.slug}" exists on disk, but "${ref.targetPath}" does not exist (case-sensitive check failed)`,
            );
          }
          continue;
        }

        const plannedSlots = allowlist.plannedRepoPeers.get(ref.slug);
        if (plannedSlots !== undefined) {
          if (!plannedSlots.has(ref.targetPath)) {
            errors.push(
              `[xref/valid-peer-slot] ${doc.filePath}:${lineNo}: planned peer skill "${ref.slug}" does not allow slot "${ref.targetPath}" in scripts/xref-allowlist.json`,
            );
          }
          continue;
        }

        if (allowlist.externalOptionalPeers.has(ref.slug)) {
          continue;
        }

        errors.push(
          `[xref/valid-peer-slot] ${doc.filePath}:${lineNo}: unknown peer skill "${ref.slug}" referenced for "${ref.targetPath}"`,
        );
      }
    }
  }

  return checkedRefs;
}

function buildStackToolLeakRegex(tools: readonly string[]): RegExp | null {
  if (tools.length === 0) return null;
  const sorted = [...tools].sort((a, b) => b.length - a.length);
  const alternation = sorted.map((t) => escapeRegExp(t)).join("|");
  return new RegExp(`(?<![a-z0-9-])(?:${alternation})(?![a-z0-9-])`, "gi");
}

function scanStackToolLeaksInText(params: {
  readonly skillName: string;
  readonly filePath: string;
  readonly text: string;
  readonly startLine: number;
  readonly toolRegex: RegExp;
  readonly errors: string[];
}): void {
  const { skillName, filePath, text, startLine, toolRegex, errors } = params;
  const fences = analyzeCodeFences(text, startLine);
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");

  for (let i = 0; i < lines.length; i += 1) {
    if (fences.lineInFence[i]) continue;
    const lineText = lines[i] ?? "";
    if (lineText.length > MAX_REGEX_LINE_LENGTH) continue;
    if (COUNTEREXAMPLE_LINE_RE.test(lineText)) continue;

    const lineNo = startLine + i;
    const seenOnLine = new Set<string>();
    toolRegex.lastIndex = 0;
    let match = toolRegex.exec(lineText);
    while (match !== null) {
      const matchedTool = (match[0] ?? "").toLowerCase();
      if (matchedTool.length > 0 && !seenOnLine.has(matchedTool)) {
        seenOnLine.add(matchedTool);
        errors.push(
          `[xref/no-stack-tool-leak] ${filePath}:${lineNo}: generalist skill "${skillName}" leaks stack-owned tool "${matchedTool}" (delegate to the matching stack-* pack instead)`,
        );
      }
      match = toolRegex.exec(lineText);
    }
  }
}

function checkNoStackToolLeak(params: {
  readonly skill: SkillArtifact;
  readonly docs: readonly ScannableDoc[];
  readonly toolRegex: RegExp | null;
  readonly errors: string[];
}): void {
  const { skill, docs, toolRegex, errors } = params;
  if (toolRegex === null) return;
  if (getMetadataString(skill, "layer") !== "generalist") return;

  const description = skill.frontmatter.data?.["description"];
  if (typeof description === "string" && description.length > 0) {
    const descLine = skill.frontmatter.keyLines.get("description") ?? 2;
    scanStackToolLeaksInText({
      skillName: skill.name,
      filePath: skill.skillMdRelPath,
      text: description,
      startLine: descLine,
      toolRegex,
      errors,
    });
  }

  for (const doc of docs) {
    scanStackToolLeaksInText({
      skillName: skill.name,
      filePath: doc.filePath,
      text: doc.text,
      startLine: doc.startLine,
      toolRegex,
      errors,
    });
  }
}

function scanInternalAtlasTagsInText(params: {
  readonly skillName: string;
  readonly filePath: string;
  readonly text: string;
  readonly startLine: number;
  readonly errors: string[];
}): void {
  const { skillName, filePath, text, startLine, errors } = params;
  const fences = analyzeCodeFences(text, startLine);
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");

  for (let i = 0; i < lines.length; i += 1) {
    if (fences.lineInFence[i]) continue;
    const lineText = lines[i] ?? "";
    if (lineText.length > MAX_REGEX_LINE_LENGTH) continue;
    if (COUNTEREXAMPLE_LINE_RE.test(lineText)) continue;

    const lineNo = startLine + i;
    const seenOnLine = new Set<string>();
    INTERNAL_ATLAS_TAG_RE.lastIndex = 0;
    let match = INTERNAL_ATLAS_TAG_RE.exec(lineText);
    while (match !== null) {
      const tag = match[0] ?? "";
      if (tag.length > 0 && !seenOnLine.has(tag)) {
        seenOnLine.add(tag);
        errors.push(
          `[xref/no-internal-atlas-tag] ${filePath}:${lineNo}: skill "${skillName}" leaks internal atlas tag "${tag}" (use the canonical skill slug or concept name instead)`,
        );
      }
      match = INTERNAL_ATLAS_TAG_RE.exec(lineText);
    }
  }
}

function checkNoInternalAtlasTag(params: {
  readonly skill: SkillArtifact;
  readonly docs: readonly ScannableDoc[];
  readonly errors: string[];
}): void {
  const { skill, docs, errors } = params;

  const description = skill.frontmatter.data?.["description"];
  if (typeof description === "string" && description.length > 0) {
    const descLine = skill.frontmatter.keyLines.get("description") ?? 2;
    scanInternalAtlasTagsInText({
      skillName: skill.name,
      filePath: skill.skillMdRelPath,
      text: description,
      startLine: descLine,
      errors,
    });
  }

  for (const doc of docs) {
    scanInternalAtlasTagsInText({
      skillName: skill.name,
      filePath: doc.filePath,
      text: doc.text,
      startLine: doc.startLine,
      errors,
    });
  }
}

export function checkXrefContracts(repoRoot: string): XrefCheckResult {
  const root = resolve(repoRoot);
  const allowlistResult = resolveAllowlist(root);
  if (!allowlistResult.ok) {
    return {
      ok: false,
      errors: [allowlistResult.error],
      checkedSkills: 0,
      checkedRefs: 0,
    };
  }

  const allowlist = allowlistResult.allowlist;
  const defaultSkillsRoot = join(root, "skills");
  const extraPaths = extractValidSkillsShPaths(root);
  const discoveryRoots = [
    { path: defaultSkillsRoot, label: "repo:skills" },
    ...extraPaths
      .filter((p) => p !== defaultSkillsRoot)
      .map((p) => ({ path: p, label: `repo:${p}` })),
  ];

  const discovered = discoverSkills({
    roots: discoveryRoots,
    mode: "repo",
    repoRootForRelPath: root,
  });

  // Index flat depth-1 on-disk skills strictly by case-sensitive directory & SKILL.md existence.
  const onDiskSkillsBySlug = new Map<string, SkillArtifact>();
  for (const skill of discovered) {
    const parentDir = dirname(skill.skillDir);
    if (
      skill.depth === 1 &&
      skill.actualSkillMdFilename === "SKILL.md" &&
      existsCaseSensitive(parentDir, skill.dirName) &&
      isRegularFileCaseSensitive(skill.skillDir, "SKILL.md")
    ) {
      onDiskSkillsBySlug.set(skill.dirName, skill);
    }
  }

  const errors: string[] = [];
  const toolRegex = buildStackToolLeakRegex(allowlist.stackOwnedTools);
  let checkedRefs = 0;

  for (const skill of discovered) {
    checkStackSlotSchema(skill, errors);
    const docs = collectScannableDocs(skill);
    checkedRefs += checkValidPeerSlots({
      skill,
      docs,
      onDiskSkillsBySlug,
      allowlist,
      errors,
    });
    checkNoStackToolLeak({
      skill,
      docs,
      toolRegex,
      errors,
    });
    checkNoInternalAtlasTag({
      skill,
      docs,
      errors,
    });
  }

  return {
    ok: errors.length === 0,
    errors,
    checkedSkills: discovered.length,
    checkedRefs,
  };
}

const CLI_USAGE =
  "Usage: node scripts/check-xref-contracts.ts [--root <dir>] [--format <text|json>] [--help]\n";

if (isMainModule(import.meta.url, process.argv[1])) {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: false,
      strict: true,
      options: {
        root: { type: "string" },
        format: { type: "string", default: "text" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`CLI error: ${msg}\n${CLI_USAGE}`);
    process.exit(64);
  }

  const { values } = parsed;
  if (values.help) {
    process.stdout.write(CLI_USAGE);
    process.exit(0);
  }

  const format = values.format ?? "text";
  if (format !== "text" && format !== "json") {
    process.stderr.write(`CLI error: invalid --format "${format}" (expected "text" or "json")\n${CLI_USAGE}`);
    process.exit(64);
  }

  const repoRoot = values.root
    ? resolve(values.root)
    : dirname(dirname(fileURLToPath(import.meta.url)));
  const result = checkXrefContracts(repoRoot);

  if (format === "json") {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exit(result.ok ? 0 : 1);
  }

  if (!result.ok) {
    for (const err of result.errors) {
      process.stderr.write(`ERROR: ${err}\n`);
    }
    process.exit(1);
  }

  process.stdout.write(
    `Cross-reference contracts passed (${result.checkedSkills} skills, ${result.checkedRefs} peer refs).\n`,
  );
}

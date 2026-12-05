import { readFileSync } from "node:fs";
import type { BaselineEntry, BaselineFile, Diagnostic, DoctorResult, RuleArea } from "./types.ts";

export class BaselineConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BaselineConfigError";
  }
}

export function isSecurityGuardedDiagnostic(d: {
  readonly area?: RuleArea;
  readonly ruleId: string;
}): boolean {
  return (
    d.area === "security" ||
    d.ruleId.startsWith("security/") ||
    d.ruleId === "spec/file-integrity"
  );
}

function makeKey(entry: {
  readonly skill: string;
  readonly ruleId: string;
  readonly filePath: string;
  readonly subject?: string;
}): string {
  return `${entry.skill}|${entry.ruleId}|${entry.filePath}|${entry.subject ?? ""}`;
}

interface BaselineEvaluationMeta {
  readonly baselineApplied: boolean;
  readonly matchedKeys: ReadonlySet<string>;
  readonly inScopeKeys: ReadonlySet<string>;
  readonly inScopeSkills?: ReadonlySet<string>;
}

const RESULT_BASELINE_META = new WeakMap<DoctorResult, BaselineEvaluationMeta>();

export function recordBaselineEvaluation(
  result: DoctorResult,
  meta: BaselineEvaluationMeta,
): void {
  RESULT_BASELINE_META.set(result, meta);
}

function isEntryInScope(
  entry: {
    readonly skill: string;
    readonly filePath: string;
    readonly subject?: string;
  },
  inScopeSkills: ReadonlySet<string> | undefined,
): boolean {
  if (inScopeSkills === undefined) return true;
  if (
    inScopeSkills.has(entry.skill) ||
    entry.skill === "<catalog>" ||
    entry.skill === "<repo>" ||
    entry.filePath === "skills.sh.json"
  ) {
    return true;
  }
  if (
    entry.subject &&
    (entry.subject.startsWith("jaccard:") || entry.subject.startsWith("bm25:"))
  ) {
    const pairBody = entry.subject.replace(/^(?:jaccard|bm25):/, "");
    const parts = pairBody.split("<->");
    if (parts.some((p) => inScopeSkills.has(p))) return true;
  }
  return false;
}

function entryMatchesDiagnostic(entry: BaselineEntry, d: Diagnostic): boolean {
  if (entry.skill !== d.skill || entry.ruleId !== d.ruleId || entry.filePath !== d.filePath) {
    return false;
  }
  if (isSecurityGuardedDiagnostic(d)) {
    return (
      d.subject !== undefined &&
      d.subject.length > 0 &&
      entry.subject === d.subject
    );
  }
  return entry.subject === undefined || entry.subject === d.subject;
}

export function createBaselineFromResult(
  result: DoctorResult,
  existingBaseline?: BaselineFile | null,
  options?: { readonly includeSecurity?: boolean },
): BaselineFile {
  const includeSecurity = options?.includeSecurity ?? false;
  const seen = new Set<string>();
  const entries: BaselineEntry[] = [];
  const evalMeta = RESULT_BASELINE_META.get(result);

  // Preserve live/matched and out-of-scope existing entries when updating a baseline in place,
  // while pruning truly stale in-scope entries whose findings have been resolved.
  if (existingBaseline) {
    for (const prev of existingBaseline.entries) {
      if (prev.ruleId === "unexpected-error") continue;
      if (!includeSecurity && isSecurityGuardedDiagnostic(prev)) continue;
      const key = makeKey(prev);
      if (evalMeta) {
        if (evalMeta.baselineApplied) {
          if (evalMeta.inScopeKeys.has(key) && !evalMeta.matchedKeys.has(key)) {
            continue;
          }
        } else if (isEntryInScope(prev, evalMeta.inScopeSkills)) {
          const stillLive = result.diagnostics.some((d) => entryMatchesDiagnostic(prev, d));
          if (!stillLive) {
            continue;
          }
        }
      }
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push(prev);
    }
  }

  for (const d of result.diagnostics) {
    if (d.ruleId === "unexpected-error") continue;
    if (!includeSecurity && isSecurityGuardedDiagnostic(d)) continue;
    const entry: BaselineEntry =
      d.subject !== undefined
        ? { skill: d.skill, ruleId: d.ruleId, filePath: d.filePath, subject: d.subject }
        : { skill: d.skill, ruleId: d.ruleId, filePath: d.filePath };
    const key = makeKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(entry);
  }
  entries.sort((a, b) => makeKey(a).localeCompare(makeKey(b)));
  return { version: 1, entries };
}

export function loadBaselineFile(filePath: string): BaselineFile {
  let rawText: string;
  try {
    rawText = readFileSync(filePath, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new BaselineConfigError(`Unable to read baseline file "${filePath}": ${msg}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new BaselineConfigError(`Invalid JSON in baseline file "${filePath}": ${msg}`);
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new BaselineConfigError(`Baseline file "${filePath}" must be a JSON object`);
  }

  const obj = parsed as Record<string, unknown>;
  if (obj["version"] !== 1 || !Array.isArray(obj["entries"])) {
    throw new BaselineConfigError(
      `Baseline file "${filePath}" must have { "version": 1, "entries": [...] }`,
    );
  }

  const entries: BaselineEntry[] = [];
  for (const item of obj["entries"]) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec["skill"] !== "string" ||
      typeof rec["ruleId"] !== "string" ||
      typeof rec["filePath"] !== "string"
    ) {
      continue;
    }
    if (rec["ruleId"] === "unexpected-error") continue;
    entries.push({
      skill: rec["skill"],
      ruleId: rec["ruleId"],
      filePath: rec["filePath"],
      subject: typeof rec["subject"] === "string" ? rec["subject"] : undefined,
    });
  }

  return { version: 1, entries };
}

export function applyBaseline(
  diagnostics: readonly Diagnostic[],
  baseline: BaselineFile | null | undefined,
  options?: {
    readonly allowSecurityBaseline?: boolean;
    readonly inScopeSkills?: ReadonlySet<string>;
  },
): {
  readonly active: readonly Diagnostic[];
  readonly suppressedCount: number;
  readonly staleBaselineCount: number;
  readonly matchedKeys: ReadonlySet<string>;
  readonly inScopeKeys: ReadonlySet<string>;
} {
  if (!baseline || baseline.entries.length === 0) {
    return {
      active: diagnostics,
      suppressedCount: 0,
      staleBaselineCount: 0,
      matchedKeys: new Set<string>(),
      inScopeKeys: new Set<string>(),
    };
  }

  const allowSecurity = options?.allowSecurityBaseline ?? false;
  const baselineKeys = new Set<string>(baseline.entries.map((e) => makeKey(e)));
  const inScopeKeys = new Set<string>();
  for (const entry of baseline.entries) {
    if (isEntryInScope(entry, options?.inScopeSkills)) {
      inScopeKeys.add(makeKey(entry));
    }
  }
  const matchedKeys = new Set<string>();
  const active: Diagnostic[] = [];
  let suppressedCount = 0;

  for (const d of diagnostics) {
    if (d.ruleId === "unexpected-error") {
      active.push(d);
      continue;
    }
    // Security & Gate 0 file-integrity findings are NEVER suppressed by a baseline unless explicitly opted in.
    const guarded = isSecurityGuardedDiagnostic(d);
    if (guarded && !allowSecurity) {
      active.push(d);
      continue;
    }

    if (!guarded || (d.subject !== undefined && d.subject.length > 0)) {
      const exactKey = makeKey(d);
      if (baselineKeys.has(exactKey)) {
        matchedKeys.add(exactKey);
        suppressedCount += 1;
        continue;
      }
    }

    // Security & Gate 0 file-integrity entries ALWAYS require an exact subject match (never broad suppression).
    if (!guarded) {
      const broadKey = makeKey({ skill: d.skill, ruleId: d.ruleId, filePath: d.filePath });
      if (baselineKeys.has(broadKey)) {
        matchedKeys.add(broadKey);
        suppressedCount += 1;
        continue;
      }
    }

    active.push(d);
  }

  let staleBaselineCount = 0;
  for (const key of inScopeKeys) {
    if (!matchedKeys.has(key)) {
      staleBaselineCount += 1;
    }
  }
  return { active, suppressedCount, staleBaselineCount, matchedKeys, inScopeKeys };
}

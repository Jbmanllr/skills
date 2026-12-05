import { createHash } from "node:crypto";
import type {
  CatalogMetrics,
  Diagnostic,
  DoctorMode,
  DoctorTarget,
  HarnessBudgetReport,
  SkillArtifact,
} from "../types.ts";
import { CATALOG_THRESHOLDS, HARNESS_LIMITS } from "../thresholds.ts";
import {
  computeBm25Confusion,
  extractNegativeTriggerSkillRefs,
  jaccardSimilarity,
  tokenizeContent,
} from "../parsers/bm25.ts";
import { makeDiag } from "./diag.ts";

const EXPLICIT_PROCEDURAL_LEAK_RE =
  /(?:\bstep\s*1\b[\s\S]{0,120}\bstep\s*2\b|\bfirst\b[\s\S]{0,80}\bthen\b[\s\S]{0,80}\bfinally\b)/i;
const NUMBERED_LIST_RE = /(?:^|[\s(])1\)\s+[^\n]+(?:^|[\s(])2\)\s+/i;
const TRIGGER_CATEGORY_LIST_RE =
  /\b(?:use|load|apply|trigger|invoke|activate|call|helpful|designed)\b[^.!?\n]{0,80}\b(?:when|if|for)\b[^.!?\n]{0,60}(?::\s*|\s+)\(?1\)/i;
const MULTI_HOP_PIPELINE_RE = /\S+\s*(?:->|→)\s*\S+\s*(?:->|→)\s*\S+/;
const TRIGGER_CUE_RE =
  /\b(?:use\s+(?:when|for|if|to|this)|load\b[^.!?\n]{0,40}\b(?:when|before)\b|apply\s+(?:when|if|to|for)\b|runs?\s+when\b|before\s+(?:committing|pushing|merging|writing|changing|editing|deploying|creating|running)\b|for\b[^.!?\n]{0,60}\bwhen\b|trigger|invoke|whenever|asks?\s+(?:to|for|about)|after\s+|when\s+(?:working|building|editing|debugging|reviewing|creating|running|writing|auditing|deploying|migrating|planning|researching|implementing|changing|authoring|tempted))\b/i;
const UNBOUNDED_ATTRACTOR_RE =
  /\b(?:any\s+coding\s+task|anything\s+the\s+user\s+asks|all\s+programming\s+tasks|general[- ]purpose\s+coding|everything\s+in\s+the\s+repo)\b/i;

function hasProceduralStepLeak(desc: string): boolean {
  if (EXPLICIT_PROCEDURAL_LEAK_RE.test(desc) || MULTI_HOP_PIPELINE_RE.test(desc)) {
    return true;
  }
  return NUMBERED_LIST_RE.test(desc) && !TRIGGER_CATEGORY_LIST_RE.test(desc);
}

function getCanonicalSkillName(skill: SkillArtifact): string {
  return skill.frontmatter.data && typeof skill.frontmatter.data["name"] === "string"
    ? skill.frontmatter.data["name"].trim().toLowerCase()
    : skill.name.toLowerCase();
}

function computeBundleDigest(skill: SkillArtifact): {
  readonly allInspected: boolean;
  readonly digest: string;
} {
  const hash = createHash("sha256");
  hash.update("SKILL.md\0");
  hash.update(skill.rawBytes);
  hash.update("\0");
  const sortedFiles = [...skill.files].sort((a, b) =>
    a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0,
  );
  let allInspected = !skill.skillMdTooLarge && skill.skillMdReadError === null;
  for (const file of sortedFiles) {
    hash.update(file.relPath);
    hash.update("\0");
    if (file.readSkipReason !== undefined || file.rawBytes === null) {
      allInspected = false;
      hash.update(`skip:${file.readSkipReason ?? "null"}:${file.sizeBytes}\0`);
    } else {
      hash.update(`file:${file.rawBytes.length}:`);
      hash.update(createHash("sha256").update(file.rawBytes).digest("hex"));
      hash.update("\0");
    }
  }
  return { allInspected, digest: hash.digest("hex") };
}

const HARNESS_LABELS: Readonly<Record<HarnessBudgetReport["harness"], string>> = {
  "claude-code": "Claude Code",
  codex: "Codex CLI",
  antigravity: "Antigravity",
  "copilot-cli": "Copilot CLI",
  zed: "Zed",
};

export function runCatalogRules(params: {
  readonly skills: readonly SkillArtifact[];
  readonly mode: DoctorMode;
  readonly target?: DoctorTarget;
  readonly catalogMetrics: CatalogMetrics;
}): readonly Diagnostic[] {
  const { skills, mode, target = "default", catalogMetrics } = params;
  const diagnostics: Diagnostic[] = [];

  // 1. catalog/duplicate-name (exact duplicates with full-bundle comparison + normalized near-duplicates)
  const exactSeen = new Map<string, SkillArtifact>();
  const bundleDigestCache = new Map<string, ReturnType<typeof computeBundleDigest>>();
  const normalizedSeen = new Map<string, SkillArtifact>();
  const allSkillNames = new Set<string>();

  const getBundleDigest = (s: SkillArtifact) => {
    const cached = bundleDigestCache.get(s.skillKey);
    if (cached) return cached;
    const computed = computeBundleDigest(s);
    bundleDigestCache.set(s.skillKey, computed);
    return computed;
  };

  for (const skill of skills) {
    const canonicalName = getCanonicalSkillName(skill);
    allSkillNames.add(canonicalName);

    const existingExact = exactSeen.get(canonicalName);
    if (existingExact) {
      const identicalSkillMd = existingExact.rawBytes.equals(skill.rawBytes);
      const existingBundle = getBundleDigest(existingExact);
      const currentBundle = getBundleDigest(skill);
      const identicalBundle =
        identicalSkillMd &&
        existingBundle.allInspected &&
        currentBundle.allInspected &&
        existingBundle.digest === currentBundle.digest;
      const relation = identicalBundle
        ? "identical copy"
        : identicalSkillMd
          ? "matching SKILL.md, divergent bundle files"
          : "divergent content";
      const hint = identicalBundle
        ? "Remove or symlink the redundant physical copy so only one canonical root owns this skill."
        : identicalSkillMd
          ? "Inspect differing files under references/, scripts/, or assets/ before reconciling; do not blindly remove either copy."
          : "Reconcile the divergent copies and keep each skill name unique across discovered roots.";
      diagnostics.push(
        makeDiag("catalog/duplicate-name", {
          mode,
          severity: "error",
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: skill.frontmatter.keyLines.get("name") ?? 2,
          subject: `dup:${canonicalName}`,
          message: `Duplicate skill name "${canonicalName}" (${relation}) shadows "${existingExact.skillMdRelPath}" (${existingExact.rootLabel} vs ${skill.rootLabel})`,
          hint,
          llmEvalCode: [],
        }),
      );
    } else {
      exactSeen.set(canonicalName, skill);
    }

    const normalized = canonicalName.replace(/[^a-z0-9]/g, "");
    const existingNorm = normalizedSeen.get(normalized);
    if (existingNorm && existingNorm.name.toLowerCase() !== canonicalName) {
      diagnostics.push(
        makeDiag("catalog/duplicate-name", {
          mode,
          severity: "warning",
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: skill.frontmatter.keyLines.get("name") ?? 2,
          subject: `near-dup:${normalized}`,
          message: `Near-duplicate skill name "${canonicalName}" collides closely with "${existingNorm.name}"`,
          llmEvalCode: [],
        }),
      );
    } else if (!existingNorm) {
      normalizedSeen.set(normalized, skill);
    }
  }

  // 2. catalog/budget-overflow
  if (catalogMetrics.modelInvokedSkills > HARNESS_LIMITS.acesModelInvokedSkillWarningCount) {
    diagnostics.push(
      makeDiag("catalog/budget-overflow", {
        mode,
        severity: "warning",
        skill: "<catalog>",
        filePath: "<catalog>",
        subject: "aces-50-skills",
        message: `Catalog exposes ${catalogMetrics.modelInvokedSkills} model-invoked skills (exceeds the >${HARNESS_LIMITS.acesModelInvokedSkillWarningCount} active-skill repository heuristic, informed by ACES App. B stress test, Skill Shadowing, and Lost in Implicit Routing)`,
        hint: "Reduce active model-invoked skills via local harness settings (Claude skillOverrides, Antigravity .agents/skills.json exclude, Codex [skills].config).",
        llmEvalCode: ["CATALOG_BUDGET_OVERFLOW"],
      }),
    );
  }

  for (const hb of catalogMetrics.harnessBudgets) {
    if (!hb.overBudget) continue;
    if (hb.harness === "copilot-cli" && target !== "copilot-cli" && mode !== "catalog") {
      continue;
    }
    const label = HARNESS_LABELS[hb.harness];
    diagnostics.push(
      makeDiag("catalog/budget-overflow", {
        mode,
        severity: "warning",
        skill: "<catalog>",
        filePath: "<catalog>",
        subject: `budget:${hb.harness}`,
        message: `${label} catalog budget exceeded: ${hb.used.toLocaleString("en-US")} / ${hb.budget.toLocaleString("en-US")} ${hb.unit} (${hb.utilizationPct}%) — ${hb.note}`,
        hint: `Largest active descriptions: ${catalogMetrics.largestEntries
          .slice(0, 3)
          .map((e) => `${e.skill} (${e.descriptionChars} chars)`)
          .join(", ")}.`,
        llmEvalCode: ["CATALOG_BUDGET_OVERFLOW"],
      }),
    );
  }

  // 3. catalog/trigger-collision (Jaccard + Okapi BM25 + unknown negative-trigger skill refs)
  // Deduplicate physical duplicate names before Jaccard, BM25 IDF, and skillByName so duplicates
  // neither skew IDF weights nor silently overwrite the primary owner's filePath.
  const activeSkills: {
    readonly skill: SkillArtifact;
    readonly desc: string;
    readonly tokens: ReadonlySet<string>;
  }[] = [];
  const seenActiveNames = new Set<string>();

  for (const skill of skills) {
    const fm = skill.frontmatter.ok ? skill.frontmatter.data : null;
    if (!fm) continue;
    const desc = typeof fm["description"] === "string" ? fm["description"].trim() : "";
    if (!desc) continue;

    if (skills.length >= 2) {
      const negRefs = extractNegativeTriggerSkillRefs(desc);
      for (const targetSlug of negRefs) {
        if (!allSkillNames.has(targetSlug)) {
          diagnostics.push(
            makeDiag("catalog/trigger-collision", {
              mode,
              severity: "warning",
              skill: skill.name,
              filePath: skill.skillMdRelPath,
              line: skill.frontmatter.keyLines.get("description") ?? 2,
              subject: `unknown-ref:${targetSlug}`,
              message: `Negative trigger references unknown catalog skill "${targetSlug}" ("use ${targetSlug} instead")`,
              hint: "Verify the referenced skill name exists or update the handoff target.",
              llmEvalCode: [],
            }),
          );
        }
      }
    }

    if (fm["disable-model-invocation"] === true) continue;
    const canonicalName = getCanonicalSkillName(skill);
    if (seenActiveNames.has(canonicalName)) continue;
    seenActiveNames.add(canonicalName);
    const tokSet = new Set(tokenizeContent(`${skill.name} ${desc}`));
    activeSkills.push({ skill, desc, tokens: tokSet });
  }

  const flaggedPairs = new Set<string>();
  for (let i = 0; i < activeSkills.length; i += 1) {
    const a = activeSkills[i];
    if (!a || a.tokens.size < CATALOG_THRESHOLDS.minTokensForCollision) continue;
    for (let j = i + 1; j < activeSkills.length; j += 1) {
      const b = activeSkills[j];
      if (!b || b.tokens.size < CATALOG_THRESHOLDS.minTokensForCollision) continue;
      if (a.skill.name.toLowerCase() === b.skill.name.toLowerCase()) continue;
      const { score, shared } = jaccardSimilarity(a.tokens, b.tokens);
      if (score > CATALOG_THRESHOLDS.jaccardWarnThreshold) {
        const pairKey = [a.skill.name, b.skill.name].sort().join("<->");
        flaggedPairs.add(pairKey);
        diagnostics.push(
          makeDiag("catalog/trigger-collision", {
            mode,
            severity: "warning",
            skill: a.skill.name,
            filePath: a.skill.skillMdRelPath,
            line: a.skill.frontmatter.keyLines.get("description") ?? 2,
            subject: `jaccard:${pairKey}`,
            message: `High lexical trigger overlap with "${b.skill.name}" (Jaccard ${score.toFixed(2)} > ${CATALOG_THRESHOLDS.jaccardWarnThreshold}; shared terms: ${shared.slice(0, 6).join(", ")})`,
            hint: "Sharpen distinct trigger branches or add explicit boundary cues between the two skills.",
            llmEvalCode: [],
          }),
        );
      }
    }
  }

  const bm25Hits = computeBm25Confusion(
    activeSkills.map((item) => ({
      skill: item.skill.name,
      name: item.skill.name,
      description: item.desc,
    })),
  );
  const skillByName = new Map(activeSkills.map((item) => [item.skill.name, item.skill]));
  for (const hit of bm25Hits) {
    const pairKey = [hit.skill, hit.competitor].sort().join("<->");
    if (flaggedPairs.has(pairKey)) continue;
    const owner = skillByName.get(hit.skill);
    if (!owner) continue;
    diagnostics.push(
      makeDiag("catalog/trigger-collision", {
        mode,
        severity: "warning",
        skill: owner.name,
        filePath: owner.skillMdRelPath,
        line: owner.frontmatter.keyLines.get("description") ?? 2,
        subject: `bm25:${hit.skill}<->${hit.competitor}`,
        message: `BM25 self-retrieval collision with "${hit.competitor}" (${hit.inverted ? "top-1 inverted" : `low margin ${hit.relativeMargin}`}; self=${hit.selfScore}, competitor=${hit.competitorScore})`,
        hint: "Front-load distinctive leading words unique to this skill's domain.",
        llmEvalCode: [],
      }),
    );
  }

  // 4. catalog/description-routing-smell (model-invoked skills only)
  for (const item of activeSkills) {
    const { skill, desc } = item;
    const descLine = skill.frontmatter.keyLines.get("description") ?? 2;

    if (hasProceduralStepLeak(desc)) {
      diagnostics.push(
        makeDiag("catalog/description-routing-smell", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: descLine,
          subject: "procedural-leak",
          message:
            "`description` appears to summarize procedural workflow steps/pipelines, which can cause agents to skip loading SKILL.md",
          hint: "Keep `description` focused on what the skill does and when to trigger it; move steps into SKILL.md.",
          llmEvalCode: [],
        }),
      );
    }

    if (UNBOUNDED_ATTRACTOR_RE.test(desc)) {
      diagnostics.push(
        makeDiag("catalog/description-routing-smell", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: descLine,
          subject: "unbounded-attractor",
          message: "`description` uses overly generic catch-all attractor wording that risks over-triggering",
          hint: "Replace generic phrases with concrete file types, tools, or task conditions.",
          llmEvalCode: [],
        }),
      );
    }

    if (!TRIGGER_CUE_RE.test(desc)) {
      diagnostics.push(
        makeDiag("catalog/description-routing-smell", {
          mode,
          severity: "info",
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: descLine,
          subject: "missing-trigger-cue",
          message: "`description` lacks an explicit trigger condition (e.g. 'Use when ...')",
          hint: "Add concrete 'Use when ...' scenarios to improve discovery accuracy.",
          llmEvalCode: [],
        }),
      );
    }
  }

  return diagnostics;
}

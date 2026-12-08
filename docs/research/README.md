# Skill Authoring Research Archive

- **Status:** Active Reference (`pre-release`)
- **Last Verified:** `2026-12-08`
- **Language:** English
- **Scope:** Primary-source foundational research backing [`Jbmanllr/skills`](https://github.com/Jbmanllr/skills) and `@jbmanllr/skill-doctor` — covering skill authoring methodologies, cross-harness portability limits, static linting and catalog health, Gate 0 security and supply-chain integrity, and the light-coupling boundary with sibling repository `Jbmanllr/llm-eval` *(private, `pre-release`)*.

---

## Table of Contents

- [1. Where to Start (Task-Oriented Entry Point)](#1-where-to-start-task-oriented-entry-point)
- [2. Master Thematic Dossiers (Single-Owner Architecture)](#2-master-thematic-dossiers-single-owner-architecture)
- [3. Repository Boundary: `Jbmanllr/skills` vs. `Jbmanllr/llm-eval`](#3-repository-boundary-jbmanllrskills-vs-jbmanllrllm-eval)
- [4. Resolved Hardening Gaps (Verified Against Source)](#4-resolved-hardening-gaps-verified-against-source)
- [5. Research Standards & Maintenance Policy](#5-research-standards--maintenance-policy)
- [6. Relationship to Canonical Repository Documents](#6-relationship-to-canonical-repository-documents)

---

## 1. Where to Start (Task-Oriented Entry Point)

Pick the single owning dossier that matches your task instead of loading the entire archive:

| If you are… | Start here (Single Owner) | Then consult (Binding Repo Contract) |
| --- | --- | --- |
| **Authoring or refactoring a skill** and want the empirical basis behind the 4-gesture workflow, RED Gate, pressure-testing, progressive disclosure, or whole-workflow spot-checks | [01 — Authoring Methods & Empirical Evidence](./01-authoring-methods-and-empirical-evidence.md) | [`CONTRIBUTING.md`](../../CONTRIBUTING.md), [`skills/author-skill/SKILL.md`](../../skills/author-skill/SKILL.md) |
| **Debugging a harness quirk, limit, or standard** (Antigravity `24 KB` / depth `1`, Claude Code `1%` / `8,000` fallback / `1,536` chars / `$N`, Codex `1,024` / `8 KB` / symlinks, Copilot UTF-16, OpenClaw/Hermes/Zed/`pi`, MCP `SEP-2640`, Agent Plugins `1.0.0`, or why dialect maps & vendor manifests are out of scope) | [02 — Cross-Harness Portability & Runtime Limits](./02-cross-harness-portability-and-limits.md) | [`.out-of-scope/harness-dialect-maps.md`](../../.out-of-scope/harness-dialect-maps.md), [`.out-of-scope/vendor-plugin-manifests.md`](../../.out-of-scope/vendor-plugin-manifests.md) |
| **Adding or auditing a `skill-doctor` rule**, diagnosing catalog budget pressure, or checking BM25/Jaccard trigger collisions and routing degradation at scale | [03 — Static Linting, Smells & Catalog Health](./03-static-linting-smells-and-catalog-health.md) | [`docs/HOW-TO-WRITE-A-RULE.md`](../HOW-TO-WRITE-A-RULE.md), [`docs/RULES.md`](../RULES.md) |
| **Reviewing Gate 0 security, supply-chain threats, registries, provenance, or CI hardening** (USENIX Security '26, CORSA, *PyCache Trap*, *Cloak and Detonate*, Unicode Bidi/stego, binary polyglots, `npx skills`, `ToolHive`, NVIDIA Agent Package Spec, `microsoft/apm`, SARIF) | [04 — Security Gate 0 & Supply Chain](./04-security-gate0-and-supply-chain.md) | [`SECURITY.md`](../../SECURITY.md), [`docs/adr/0001-skill-doctor-architecture-and-rule-unification.md`](../adr/0001-skill-doctor-architecture-and-rule-unification.md) |
| **Deciding whether a skill needs formal behavioral evaluation**, comparing `waza` / `promptfoo` / `skill-up` / `llm-eval`, or evaluating trace-grounded optimizers (`SkillOpt`, `SkillRevise`, `SkillDAG`, `darwin-skill`) | [05 — Authoring–Eval Boundary & Evolution](./05-authoring-eval-boundary-and-evolution.md) | [`skills/author-skill/references/llm-eval-handoff.md`](../../skills/author-skill/references/llm-eval-handoff.md), [`.out-of-scope/behavioral-llm-evals.md`](../../.out-of-scope/behavioral-llm-evals.md) |

---

## 2. Master Thematic Dossiers (Single-Owner Architecture)

Each study, harness specification, and tool benchmark has **one canonical owning dossier** below; other dossiers cross-link rather than copy-paste statistics. Every dossier separates verified primary facts, empirical findings (with sample sizes, CIs, and venue status), repository decisions, and explicit `[Unverified]` gaps.

| # | Dossier | Exclusive Domain Ownership | Bound Repo Artifacts |
| --- | --- | --- | --- |
| **01** | [01-authoring-methods-and-empirical-evidence.md](./01-authoring-methods-and-empirical-evidence.md) | First-party creators (`anthropics/skills`, `openai/codex`, `agentskills/skills-ref`, `vercel-labs/skills`, `gemini-cli`, Cursor/Grok Build, `gh skill`), community methods (`writing-for-agents`, `obra/superpowers`, `SkillForge` v6, `pstack/create-verification-skill`), specialized generators (`@asnd/skill-creator`, `Skill_Seekers`, `spec2skill`, `skillship`, `Resource2Skill`), and empirical authoring studies (`SkillsBench` v1–v4 [NeurIPS '26 poster] + audit `2611.33943v2`, `ETH Zurich` [MemAgents @ ICLR '26] vs Vercel `N=19`, `AgentIF` [NeurIPS '25], `IFScale`, `Availability to Utility`, `SkillJuror`, negative-constraint studies, `From Registry to Repository`). | [`AGENTS.md`](../../AGENTS.md), [`CONTRIBUTING.md`](../../CONTRIBUTING.md), [`skills/author-skill/`](../../skills/author-skill/SKILL.md) |
| **02** | [02-cross-harness-portability-and-limits.md](./02-cross-harness-portability-and-limits.md) | Cross-harness matrix across `agentskills.io` and **16+ coding-agent harnesses** (Antigravity, Claude Code / `claude.ai` / Skills API, Codex CLI, GitHub Copilot, Gemini CLI [Enterprise Code Assist], Cursor → Grok Build, Windsurf → Devin Local, Zed, OpenCode, OpenHands, Cline, ZooCode/ex-Roo, Goose, OpenClaw, Hermes, `pi`), **MCP `SEP-2640`**, **Agent Plugins Spec `1.0.0`/`1.1.0`**, instruction-file drift (`2611.02383`), frontmatter/prose/symlink/depth traps, and the Open 5-Key Core + Capability-Neutral Prose contract. | [`CONTRIBUTING.md`](../../CONTRIBUTING.md), [`.out-of-scope/harness-dialect-maps.md`](../../.out-of-scope/harness-dialect-maps.md), [`.out-of-scope/vendor-plugin-manifests.md`](../../.out-of-scope/vendor-plugin-manifests.md), `portability/*` rules |
| **03** | [03-static-linting-smells-and-catalog-health.md](./03-static-linting-smells-and-catalog-health.md) | First-party validator gaps; source-verified capability inventory of **16 open-source linters** (`google/skills_lint.dart`, `google/skill-reach`, `agent-sh/agnix`, `NVIDIA/SkillEvaluator` Tier 1, `agent-ecosystem/skill-validator`, `stbenjam/skillsaw` [122/123 rules], `SkillForge`, `xigua-wang/skill-doctor`, `thedaviddias/skill-check`, `skillland-io/skill-validator`, `mahiepit/SkillLint`, `retif/claudecode-linter`, `ctxlint`, `skill-tools`, `skillcheck`, `studiomeyer-io/skilldoctor`); UCI 26 smells, `138K` corpus (`2608.08453`), `SkillBloat`; catalog routing & saturation science (`ACES` `n=5` stress / `n=62` correlation, *Lost in Implicit Routing*, *Skill Shadowing*, *One Skill Too Many*, *SkillRouter*, *SkillSeek* [AACL-IJCNLP '26]); and `@jbmanllr/skill-doctor` rule-engineering architecture. | [`docs/adr/0001-skill-doctor-architecture-and-rule-unification.md`](../adr/0001-skill-doctor-architecture-and-rule-unification.md), [`docs/RULES.md`](../RULES.md), [`docs/HOW-TO-WRITE-A-RULE.md`](../HOW-TO-WRITE-A-RULE.md), [`skills/skill-audit/`](../../skills/skill-audit/SKILL.md) |
| **04** | [04-security-gate0-and-supply-chain.md](./04-security-gate0-and-supply-chain.md) | Threat model & empirical security literature (**USENIX Security '26** `2602.06547v4`, early-2026 baselines `2601.10338` / Snyk *ToxicSkills* / *Skill-Inject* / *MCPTox*, CORSA, oversight weakening, capability under-declaration, script vulnerabilities, hub detectors, *PyCache Trap*, *Cloak and Detonate*, *SkillsMetric*, AIWild@NeurIPS '26, APSEC '26) + cross-OS *SkillBridge* [ICSE '27] + verified advisories (`GHSA-pq7j-f95f-qfcv`, `vercel-labs/skills#2589`, Convex `#64`, ClawHavoc); Gate 0 parser defenses & **resolved hardening gaps**; offline scanners; Gate 0 vs Gate 1 (`--network=none`) vs Gate 3 (`isolated_sink`); packaging, registries & provenance (`npx skills`, `ToolHive`, NVIDIA Agent Package Spec / OMS, `microsoft/apm`, `gh skill`, `ClawHub`, `rulesync`, CI hardening). | [`SECURITY.md`](../../SECURITY.md), [`docs/adr/0001-skill-doctor-architecture-and-rule-unification.md`](../adr/0001-skill-doctor-architecture-and-rule-unification.md), [`.github/workflows/validate.yml`](../../.github/workflows/validate.yml), `security/*` rules |
| **05** | [05-authoring-eval-boundary-and-evolution.md](./05-authoring-eval-boundary-and-evolution.md) | Strict decoupling rationale between `Jbmanllr/skills` and `Jbmanllr/llm-eval`; 4-rung escalation ladder; behavioral skill-evaluation landscape (`Jbmanllr/llm-eval`, **`microsoft/waza` `v0.42.2`**, `promptfoo`, `alibaba/skill-up` [5 engines], `NVIDIA/SkillEvaluator` Tier 3, `ai-evals-course/evals-skills`, `claude plugin eval`, `SkillBuffBench v2`, OpenAI `eval-skills`); code-first grading (`2611.14581v1`); trace-grounded evolution (**SkillDAG** [EMNLP '26], `SkillOpt`/`AgentOpt`, `SkillRevise` [EMNLP '26], `darwin-skill`, `GEPA`, `EvoSkill`, `cap-evolve`, `2611.25534`); statistical limits (`JetBrains`, `2611.40028v1`); and handoff pointer to `llm-eval-handoff.md`. | [`skills/author-skill/references/llm-eval-handoff.md`](../../skills/author-skill/references/llm-eval-handoff.md), [`.out-of-scope/behavioral-llm-evals.md`](../../.out-of-scope/behavioral-llm-evals.md) |

---

## 3. Repository Boundary: `Jbmanllr/skills` vs. `Jbmanllr/llm-eval`

This archive intentionally avoids duplicating behavioral evaluation infrastructure or statistical methodology owned by the private sibling repository `Jbmanllr/llm-eval` *(private, `pre-release`; v0.1–v0.4 core and Gate 3 merged on `main`)*:

| Topic | Owned by `Jbmanllr/skills/docs/research/` (Here) | Owned by `Jbmanllr/llm-eval` (`docs/research/`, private sibling) |
| --- | --- | --- |
| Skill authoring methods, creators, generators & empirical laws | **Yes** ([Dossier 01](./01-authoring-methods-and-empirical-evidence.md)) | Referenced only |
| Cross-harness portability limits, frontmatter, prose & discovery | **Yes** ([Dossier 02](./02-cross-harness-portability-and-limits.md)) | Harness automation & transcript drivers (`docs/research/cross-harness-surfaces.md`) |
| Static linting, smells, catalog budgets & BM25/Jaccard collisions | **Yes** ([Dossier 03](./03-static-linting-smells-and-catalog-health.md)) | Minimal pre-flight staging invariants (`docs/specs/04-skills-triggering-harnesses-and-holdouts.md`) |
| Gate 0 static security, packaging, registries & CI hardening | **Yes** ([Dossier 04](./04-security-gate0-and-supply-chain.md)) | Offline Docker Gate 1 (`--network=none`) & Gate 3 (`isolated_sink`) (`docs/research/security-gate-scanners.md`, `docs/specs/06-ci-security-governance-and-release.md`) |
| Authoring-to-eval escalation ladder & CLI handoff contract | **Yes** ([Dossier 05](./05-authoring-eval-boundary-and-evolution.md)) | Inspect AI runtime, `genai-prices`, CR2/Satterthwaite/Bradley-Terry stats, sealed holdouts (`docs/research/2026-12-04-llm-skill-eval-landscape.md`, `inspect-ai-and-genai-prices.md`, `permissive-stats-libraries.md`) |

---

## 4. Resolved Hardening Gaps (Verified Against Source)

All five `0.1.0` implementation discrepancies audited against `tools/skill-doctor/src/` on `2026-12-05` have been fixed and regression-tested in the `2026-12-05` hardening pass:

1. **Fail-closed raster image parsing & binary magic parity (`tools/skill-doctor/src/parsers/binary-image.ts` + `rules/security.ts`):** `scanPng` (requiring `IHDR`..`IEND`), `scanJpeg` (requiring `SOI`/`SOS`/`EOI`), and `scanGif` (bounded LSD/sub-blocks/`0x3B` trailer) now fail closed on malformed or truncated streams, returning `isAllowlistedImage: false` so downstream UTF-8 text and directive scanning still runs (blocking polyglots such as `GIF89a` + `curl | bash`). Added PEP 552 `.pyc` / `__pycache__/` and OLE (`D0 CF 11 E0`) magic parity alongside pickle v2–v5.
2. **Fail-closed directory traversal & broken `SKILL.md` symlinks (`tools/skill-doctor/src/discovery.ts` + `rules/spec.ts`):** Nested `.git` or `node_modules` directories inside a skill directory now emit fail-closed `spec/file-integrity` errors (`forbidden-dir`) without descending; unreadable subdirectories emit `read-error`; and broken `SKILL.md` symlinks emit `spec/file-integrity [SKILL_MD_SYMLINK, G0_SYMLINK_OR_SPECIAL]` rather than skipping silently.
3. **Full filename Unicode coverage, mid-file `U+FEFF` & selector-aware Variation Selectors (`tools/skill-doctor/src/rules/security.ts`):** Filename checks now cover Unicode Tag Block (`U+E0000–E007F`), Variation Selectors, and zero-width invisibles (including Sneaky Bits `U+2062`/`U+2064` and `U+FEFF`) alongside Bidi, directional marks, and mixed-script homoglyphs; mid-file `U+FEFF` is caught in code/YAML/frontmatter; `isValidVariationBase()` distinguishes `U+FE0E`/`U+FE0F`, `U+FE00–U+FE0D`, and IVS `U+E0100–U+E01EF` (CJK Unified Ideographs only); and multi-match Unicode scanning reports up to 20 distinct-line occurrences per check per file.
4. **Baseline guard scope & uniform content-hashed subjects (`tools/skill-doctor/src/baseline.ts` + `rules/security.ts`):** `--allow-security-baseline` now guards both `area === "security"` and `spec/file-integrity` (requiring an exact `subject` match with no broad file-level suppression), and every `security/*` diagnostic emits a content-hashed `subject` derived from the matched payload snippet.
5. **Codex budget scaling, multi-format `STATIC_LIMIT_NOTICE` & timing test (`tools/skill-doctor/src/engine.ts`, `reporters/{text,sarif,github}.ts`, `tests/rules/security.test.ts`):** Codex's default `2%` catalog budget scales uncapped (reserving the `10,000`-token ceiling for explicit `[skills].max_context_tokens` overrides), `copilot-cli` (`32` full-description skills) and `zed` (`50 KB`) budgets are modeled, `STATIC_LIMIT_NOTICE` surfaces across `text`, `json`, `sarif`, and `github` outputs, and the 100 KB / 110 KB ReDoS timing tests assert `< 500 ms` (`tools/skill-doctor/tests/rules/security.test.ts:1317–1366`).

**Intentionally delegated to `Jbmanllr/llm-eval` *(private, `pre-release`)*:** Static Gate 0 intentionally does **not** perform OCR or pixel-level steganography inspection, semantic prompt-injection / CORSA resilience testing, plain destructive shell-command detection outside remote-pipe/bypass heuristics, packed runtime payload deobfuscation, sealed bundle digest attestation (`G0_DIGEST_MISMATCH`), offline Docker Gate 1 (`--network=none`) multi-scanner execution, or Gate 3 (`isolated_sink`) dynamic sandboxing. *(See [Dossier 03](./03-static-linting-smells-and-catalog-health.md) and [Dossier 04](./04-security-gate0-and-supply-chain.md) for full technical context.)*

---

## 5. Research Standards & Maintenance Policy

This directory follows six durable practices for repository-embedded engineering research:

1. **Primary sources and claim-level provenance:** Cite the owning primary source for every claim and label its provenance class explicitly — **Vendor Contract** (official docs/spec), **Pinned Source Behavior** (exact repo commit SHA or release tag; keep `Release Tag` separate from `Inspected HEAD`), **Dated Third-Party Probe** (e.g., `NVIDIA/SkillEvaluator` closed-binary profiles with test date), or **Empirical Study** (`preprint` vs `peer-reviewed` vs `vendor report`, reporting unit, denominator `n`, comparison, and CI/uncertainty).
2. **Explicit epistemic separation:** Distinguish verified facts, empirical findings, repository heuristics/decisions (e.g., `< 200` lines target, `> 50` catalog warning, Jaccard `0.40`, BM25 `0.15`), and explicit **`[Unverified]`** gaps. Never promote observational or confounded preprint findings into universal causal laws.
3. **Single-owner thematic dossiers:** Keep `docs/research/README.md` as the sole routing hub. Give every study, harness matrix, and benchmark **one canonical owning dossier** (`01`–`05`); cross-link from peer dossiers rather than repeating numbers that can drift.
4. **Research informs; canonical docs bind:** Never treat a research dossier as an executable specification or merge policy. Binding contracts live in [`AGENTS.md`](../../AGENTS.md), [`docs/adr/`](../adr/), [`docs/RULES.md`](../RULES.md), [`GLOSSARY.md`](../../GLOSSARY.md), and [`.out-of-scope/`](../../.out-of-scope/).
5. **Public-repository hygiene:** Write strictly in English, verify all public links, repo-relative paths, and GFM anchors (never link to private repositories with dead `https://github.com/.../blob/...` URLs), never commit raw scratch dumps or personal workstation paths, and include zero AI attribution credits.
6. **Re-verification on change:** Update `Last Verified` and re-check the owning primary sources whenever a bound harness limit, `skill-doctor` threshold, known code gap, scanner contract, or repository boundary changes.

---

## 6. Relationship to Canonical Repository Documents

- **Agent contract & hard boundaries:** [`AGENTS.md`](../../AGENTS.md)
- **Non-mechanical code, script & test review standards:** [`CODING_STANDARDS.md`](../../CODING_STANDARDS.md)
- **Authoring guide & cross-harness limits summary:** [`CONTRIBUTING.md`](../../CONTRIBUTING.md)
- **Shared domain vocabulary:** [`GLOSSARY.md`](../../GLOSSARY.md)
- **Binding architecture decisions:** [`docs/adr/0001-skill-doctor-architecture-and-rule-unification.md`](../adr/0001-skill-doctor-architecture-and-rule-unification.md)
- **Auto-generated 30-rule catalog & rule authoring contract:** [`docs/RULES.md`](../RULES.md) · [`docs/HOW-TO-WRITE-A-RULE.md`](../HOW-TO-WRITE-A-RULE.md)
- **Multi-agent engineering research wiki protocol:** [`docs/engineering-wiki/_protocol/`](../engineering-wiki/_protocol/INDEX.md)
- **Recorded design rejections:** [`.out-of-scope/`](../../.out-of-scope/)
- **Security policy & reporting:** [`SECURITY.md`](../../SECURITY.md)
- **Sibling behavioral evaluation archive:** `Jbmanllr/llm-eval` *(private, `pre-release`)* — `docs/research/README.md`

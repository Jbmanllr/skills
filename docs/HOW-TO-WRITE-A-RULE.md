# How to Write and Validate a `skill-doctor` Rule

Every rule in `tools/skill-doctor/` treats **false positives as correctness bugs**. Keep every diagnostic narrower than or equal to the failure mode it proves.

## 1. Define the Rule Contract First

Before writing code, write down a concise contract in the rule descriptor (`tools/skill-doctor/src/rules/registry.ts`):

- **Rule ID:** `<area>/<kebab-case-name>` (`spec`, `portability`, `structure`, `catalog`, `scripts`, `security`).
- **One-sentence definition:** *This rule catches `<pattern>` that causes `<concrete failure>`.*
- **Runtime reason:** Exact harness, parser, routing, or security behavior that fails.
- **Primary source:** Official specification, verified harness code/docs, or empirical citation.
- **`ourCall`:** Explicitly declare any heuristic threshold chosen by us rather than mandated by a spec.
- **`llmEvalCode`:** Granular per-sub-check mapping to aligned `../llm-eval` `G0_*` or Spec 04 diagnostic codes when applicable (pass `llmEvalCode: []` on sub-checks with no matching `../llm-eval` code; see ADR-0001 for the accord/divergence table).
- **Severities:** Explicit defaults for `--mode repo` and `--mode catalog`. Enforce `AGENTS.md` hard boundaries and Gate 0 security hazards as `error` in `--mode repo`; keep third-party catalog advisories in `warning` or `info`.
- **Autofix class:**
  - `safe`: Mechanical, semantics-preserving rewrite verified in memory by the two-phase monotonic fixer (never follows symlinks, never transforms invalid UTF-8).
  - `unsafe`: Contract-changing edit requiring explicit `--fix --unsafe`.
  - `never`: Mandatory for **100% of `security/*` rules** and for description/routing prose.
- **Security baseline & `subject` invariant:** Every `security/*` rule and Gate 0 integrity rule (`spec/file-integrity`) must emit a deterministic **content-hashed / byte-bound `subject`** derived from the matched payload snippet or raw file bytes (never bare line numbers, raw codepoints, static labels like `invalid-utf8`, or path+line coordinates alone), so baselining one occurrence cannot mask a swapped payload at the same path or line. Any Gate 0 integrity rule placed outside `area: "security"` (such as `spec/file-integrity`) must still be guarded by `--allow-security-baseline` in `tools/skill-doctor/src/baseline.ts` and reject broad subject-less suppression.
- **False-positive traps:** Concrete valid patterns that must stay quiet (e.g., fenced code examples, same-clause `--no-verify` defensive prose, template placeholders like `<path>` or `{{var}}`, standard Unicode emoji variation sequences, Sass variables like `$primary-color`, container paths like `/home/node/app`), and for high-risk security directives (`remote-pipe-exec`, `router-steering`) in Markdown prose, same-clause prohibition wording that downgrades to `warning` rather than silent bypass.

## 2. Implement Test-First (Vertical Slices)

1. Use the shared `makeDiag` helper in `tools/skill-doctor/src/rules/diag.ts` (never copy `makeDiag` across rule files).
2. Add focused tests under `tools/skill-doctor/tests/rules/` written **strictly through the 4 agreed public seams** in [ADR-0001](./adr/0001-skill-doctor-architecture-and-rule-unification.md#testing-decisions-agreed-seams) (`runDoctor` engine seam, CLI & packaging seam, `validateRepo` compatibility seam, and `new-skill`/`sync-rules-doc` tooling seam) using real temporary directories — never hand-constructing internal `SkillArtifact` objects or mocking internal rule helpers.
3. Include at minimum:
   - **Strong positive fixtures** proving each claimed failure triggers the rule across frontmatter, `SKILL.md`, root-level linked Markdown files, `references/`, and `scripts/` (when applicable) with accurate file/line/subject metadata.
   - **Adversarial false-positive trap fixtures** proving valid code, fenced examples, and documented prohibitions stay quiet (and for high-risk security rules in Markdown prose, proving same-clause mitigation downgrades to `warning` while scripts never receive prohibition exemptions).
   - **Autofix & monotonicity checks** (when `autofix !== "never"`) verifying idempotence, canonical path containment, symlink/UTF-8 refusal, and that `security/*` rules never mutate files.
4. **Shared Gate 0 adversarial bypass corpus:** For any new or updated Gate 0 security check (`security/*` or `spec/file-integrity`), add both positive bypass vectors and negative non-FP control vectors to the declarative corpus **`tools/skill-doctor/tests/fixtures/gate0-adversarial-vectors.json`** (executed through `runDoctor()` in `tools/skill-doctor/tests/rules/security.test.ts`), tagging each vector with its aligned `llmEvalCode` (`G0_*`) when applicable so cross-repo parity with `../llm-eval` stays testable without coupling builds.
5. Keep regexes strictly linear (ReDoS-safe, bounded by `MAX_REGEX_LINE_LENGTH` (`16 KB`) and verified by adversarial timing stress tests completing well under `500 ms`).
6. **Fail closed & check magic bytes first:** For file, directory, and binary/image checks, inspect magic bytes before filename extensions, reject truncated or malformed streams (including missing PNG `IDAT`/bad CRC32 or headerless JPEG without `SOF`/`SOS`) rather than returning empty findings, and emit explicit fail-closed diagnostics on unreadable files/subdirectories, symlinks, or oversized inputs.
7. Register the rule in `tools/skill-doctor/src/rules/registry.ts` — never duplicate shared numeric thresholds outside `tools/skill-doctor/src/thresholds.ts`.

## 3. Validate Against Real Skills & Lock Regressions

1. Run `npm run typecheck && npm run build && npm test`.
2. Run `npm run doctor:catalog` (read-only) against real installed skills and inspect every hit from the new rule.
3. For every confirmed false positive or bug:
   - Add a minimal regression test in `tools/skill-doctor/tests/regressions.test.ts`.
   - Fix the detector so the fixture stays quiet while all true positives continue firing.
4. Run `npm run docs:sync` to update `docs/RULES.md` and confirm `npm run docs:check` passes.

## 4. Stability Contract (Post-`released`)

Once `AGENTS.md` transitions from `pre-release` to `released`:
- Removing or renaming a rule, raising default severity, broadening a rule to fail real skills, or changing a baseline `subject` format is a **major** change.
- New rules ship `disabled` or non-blocking until verified low-noise across real skill catalogs (**minor**).
- Reducing false positives or refining messages is a **patch** change.

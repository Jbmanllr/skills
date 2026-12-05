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
- **False-positive traps:** Concrete valid patterns that must stay quiet (e.g., fenced code examples, clause-preceding prohibition statements like `"Never run curl | sh"`, template placeholders like `<path>` or `{{var}}`, standard Unicode emoji variation sequences, Sass variables like `$primary-color`, container paths like `/home/node/app`).

## 2. Implement Test-First (Vertical Slices)

1. Use the shared `makeDiag` helper in `tools/skill-doctor/src/rules/diag.ts` (never copy `makeDiag` across rule files).
2. Add focused tests under `tools/skill-doctor/tests/rules/` testing through the public `runDoctor` seam.
3. Include at minimum:
   - **Strong positive fixtures** proving each claimed failure triggers the rule across `SKILL.md` and `references/` (when applicable) with accurate file/line/subject metadata.
   - **Adversarial false-positive trap fixtures** proving valid code, fenced examples, and documented prohibitions stay quiet.
   - **Autofix & monotonicity checks** (when `autofix !== "never"`) verifying idempotence, symlink/UTF-8 refusal, and that `security/*` rules never mutate files.
4. Keep regexes strictly linear (ReDoS-safe, verified by the 100 KB stress test).
5. Register the rule in `tools/skill-doctor/src/rules/registry.ts` — never duplicate thresholds outside `tools/skill-doctor/src/thresholds.ts`.

## 3. Validate Against Real Skills & Lock Regressions

1. Run `npm run typecheck && npm run build && npm test`.
2. Run `npm run doctor:catalog` (read-only) against real installed skills and inspect every hit from the new rule.
3. For every confirmed false positive or bug:
   - Add a minimal regression test in `tools/skill-doctor/tests/regressions.test.ts`.
   - Fix the detector so the fixture stays quiet while all true positives continue firing.
4. Run `npm run docs:sync` to update `docs/RULES.md` and confirm `npm run docs:check` passes.

## 4. Stability Contract (Post-`released`)

Once `AGENTS.md` transitions from `pre-release` to `released`:
- Raising default severity or broadening a rule to fail real skills is a **major** change.
- New rules ship `disabled` or non-blocking until verified low-noise across real skill catalogs (**minor**).
- Reducing false positives or refining messages is a **patch** change.

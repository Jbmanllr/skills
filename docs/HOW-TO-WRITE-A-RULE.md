# How to Write and Validate a `skill-doctor` Rule

Every rule in `tools/skill-doctor/` treats **false positives as correctness bugs**. Keep every diagnostic narrower than or equal to the failure mode it proves.

## 1. Define the Rule Contract First

Before writing code, write down a concise contract in the rule descriptor (`tools/skill-doctor/src/rules/registry.ts`):

- **Rule ID:** `<area>/<kebab-case-name>` (`spec`, `portability`, `structure`, `catalog`, `scripts`, `security`).
- **One-sentence definition:** *This rule catches `<pattern>` that causes `<concrete failure>`.*
- **Runtime reason:** Exact harness, parser, routing, or security behavior that fails.
- **Primary source:** Official specification, verified harness code/docs, or empirical citation.
- **`ourCall`:** Explicitly declare any heuristic threshold chosen by us rather than mandated by a spec.
- **`llmEvalCode`:** Exact 1:1 mapping to `../llm-eval` `G0_*` or Spec 04 diagnostic codes when applicable (otherwise `[]`).
- **Severities:** Explicit defaults for `--mode repo` and `--mode catalog`. Reserve `error` for deterministic breaks or Gate 0 security hazards; keep heuristics and advisories in `warning` or `info`.
- **Autofix class:**
  - `safe`: Mechanical, semantics-preserving rewrite verified by the two-phase monotonic fixer.
  - `unsafe`: Contract-changing edit requiring explicit `--fix --unsafe`.
  - `never`: Mandatory for **100% of `security/*` rules** and for description/routing prose.
- **False-positive traps:** Concrete valid patterns that must stay quiet (e.g., fenced code examples, negative prohibition statements like `"Never run curl | sh"`, template placeholders like `<path>` or `{{var}}`, documented counter-examples).

## 2. Implement Test-First (Vertical Slices)

1. Add a focused test file under `tools/skill-doctor/tests/rules/` testing through the public `runDoctor` seam.
2. Include at minimum:
   - **Strong positive fixtures** proving each claimed failure triggers the rule with accurate file/line/subject metadata.
   - **Adversarial false-positive trap fixtures** proving valid code, fenced examples, and documented prohibitions stay quiet.
   - **Autofix & monotonicity checks** (when `autofix !== "never"`) verifying idempotence and that `security/*` rules never mutate files.
3. Keep regexes strictly linear (ReDoS-safe, verified by the `100 KB < 50 ms` stress test).
4. Register the rule in `tools/skill-doctor/src/rules/registry.ts` — never duplicate thresholds outside `tools/skill-doctor/src/thresholds.ts`.

## 3. Validate Against Real Skills & Lock Regressions

1. Run `npm run typecheck && npm test`.
2. Run `npm run doctor:catalog` (read-only) against real installed skills and inspect every hit from the new rule.
3. For every confirmed false positive:
   - Create a minimal regression fixture under `tools/skill-doctor/tests/regressions/<area>--<rule>--<slug>/`.
   - Fix the detector so the fixture stays quiet while all true positives continue firing.
4. Run `npm run docs:sync` to update `docs/RULES.md` and confirm `npm run docs:check` passes.

## 4. Stability Contract (Post-`released`)

Once `AGENTS.md` transitions from `pre-release` to `released`:
- Raising default severity or broadening a rule to fail real skills is a **major** change.
- New rules ship `disabled` or non-blocking until verified low-noise across real skill catalogs (**minor**).
- Reducing false positives or refining messages is a **patch** change.

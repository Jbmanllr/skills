# Production Seam Removal, Orphan Specs, and Assertion Attribution

Use this reference when auditing production source for leaked test-only hooks, wiring explicit dependency injection instead of environment branches, uncovering orphaned test files, or resolving whether an assertion actually caused a test failure.

## 1. Detecting and Removing Leaked Production Test Seams

Scanning only `tests/` misses test-only branches embedded inside `src/`. Run:

```bash
node scripts/seam-scan.mjs --root . --src-dirs src --test-globs "<globs>" --format json
```

### Common Leaked Seam Classes

- **Environment-variable branches in production logic:** `process.env.NODE_ENV === 'test'`, `process.env.VITEST`, `process.env.JEST_WORKER_ID`, `PYTEST_CURRENT_TEST`, `testing.Testing()`, `cfg!(test)` inside business logic, or `isTestEnv()` checks altering rates, auth, caching, or side effects.
- **Test-only public exports and backdoors:** `resetForTest()`, `__testOnly*`, global singleton overrides, or extra route flags with zero production callers. In Rust, `#[cfg(test)] pub` items are flagged as **advisory heuristics** — check ownership to distinguish idiomatic crate-internal unit-test helper modules from leaked production seams (whereas `cfg!(test)` inside production logic branches is always a blocking seam).
- **Coupled private-helper exports:** Underscore-prefixed internals exported solely so tautological tests can recompute expected values.

### Parnas Dependency-Injection Replacement

When a production module genuinely needs a deterministic seam (clock, ID generator, external HTTP transport, FX rate provider), replace the hidden test-environment branch with an explicit **Parnas boundary interface**:

1. Accept the dependency explicitly through constructor/function parameters or a typed boundary port with the real production adapter as the default.
2. Delete the `NODE_ENV === 'test'` conditional and any global reset exports from production code.
3. Update boundary tests to pass a contract-verified fake or deterministic stub through the public port, keeping zero test-only branches in production artifacts.

### Temporary Seam Allowlist Governance

If a production test seam cannot be retired in the current PR (for example, a platform hook awaiting a multi-PR migration):

- Record it explicitly in a tracked allowlist file passed via `--allowlist <path>` with `{ file, rule, reason }` (naming the tracking issue and removal owner).
- Treat the allowlist as a strict ratchet: allow entries to be removed freely, and require explicit owner justification before adding any new entry.

## 2. Discovering Orphan Test Files

Runner configuration globs (`*.test.mjs`, `testMatch`, `python_files`) silently exclude misnamed files (`*.spec.mjs`, stray directories), causing `exit 0` green runs while broken behavior hides unexecuted on disk.

1. Run `node scripts/seam-scan.mjs --root . --config <runner-config>` (or `--test-globs <csv>`) to compare every test-like file on disk (`*.test.*`, `*.spec.*`, `*_test.*`, `test_*.py`) against configured globs.
2. Execute every discovered orphan test file directly before deciding its fate:
   - If it **fails** and exposes a real broken invariant, treat it as a discovered product defect (fix the owner, then bring the test into the active glob).
   - If it **passes** and guards a live contract, normalize its filename or register it in the active runner config.
   - If it is genuinely obsolete, run it through the `R/F/C/D` ledger and mandatory Deletion Preservation Review (`Law T4`) before deleting.

## 3. Prefix-vs-Assertion Attribution (`TOGA`)

When deciding whether to credit, repair, or delete a specific assertion inside a regression test, a green-on-fixed / red-on-buggy result can still be misleading: in empirical replications (`Hossain et al., ESEC/FSE 2023`), `38/57` detections failed from an uncaught exception during the test prefix rather than from the written assertion.

Apply targeted **prefix-only ablation** when failure attribution is ambiguous:

1. Run the test **with only the setup/invocation prefix** (assertions temporarily commented out) against the faulty and fixed revisions.
2. Run the **full test** (with assertions restored) against the same two revisions.
3. Interpret the four-way outcome strictly:
   - **Prefix fails on faulty, passes on fixed:** The prefix exception — not the trailing assertion — caught that defect. Note whether the exception itself is the intended contract (keep explicit `throws`/`rejects`/`#[should_panic]` oracle) or accidental setup noise.
   - **Prefix passes on both; full test fails on faulty, passes on fixed:** The explicit assertion genuinely caught the defect.
   - **Full test passes on faulty:** Weak or tautological oracle — mark `F` (repair) or `D` (if covered by a stronger keeper).
   - **Flaky or shared-fixture interference:** Re-establish deterministic control or record attribution as `unknown` instead of guessing.

**Guardrail:** Failing to catch one named fault NEVER by itself licenses deleting a generally useful assertion that protects other contracts. Always confirm remaining coverage across all contracts the test touches before pruning.

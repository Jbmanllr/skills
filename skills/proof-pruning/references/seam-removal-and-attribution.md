# Production Seam Removal, Orphan Specs, and Assertion Attribution

Use this reference when auditing production source for leaked test-only hooks, replacing environment branches with explicit boundary ports, uncovering orphaned test files, or resolving whether an assertion actually caused a test failure.

Define `<skill-dir>` as the directory containing `proof-pruning`'s `SKILL.md`.

## 1. Detecting and Removing Leaked Production Test Seams

Scanning only `tests/` misses test-only branches embedded inside `src/`. Run:

```bash
node <skill-dir>/scripts/seam-scan.mjs --root <target-repo> --src-dirs src --config <runner-config> --format json
```

### Common Leaked Seam Classes

- **Environment-variable branches in production logic (`prod-test-env-branch`, blocking):** `process.env.NODE_ENV === 'test'` (including bracket access, optional chaining, destructured aliases, `Bun.env.NODE_ENV`, `import.meta.env.MODE`, `Deno.env.get('NODE_ENV')`), runner env vars (`VITEST`, `JEST_WORKER_ID`, `NODE_TEST_CONTEXT`, `PLAYWRIGHT_TEST`, `CYPRESS`), Python `PYTEST_CURRENT_TEST` (`getenv`/`in os.environ`/`os.environ[...]`, including inside `f"..."` expressions) and explicit `APP_ENV`/`NODE_ENV == 'test'` comparisons, Go `testing.Testing()` / `flag.Lookup("test.v")`, Rust `cfg!(test)` / `cfg!(any(..., test, ...))` and statement-level `#[cfg(test)]` / `#[cfg(not(test))]` inside production function bodies, or `isTestEnv` / `__TEST__` predicates.
- **Test-only public exports and backdoors (`leaked-test-only-export`, blocking):** `resetForTest()`, `export { resetForTest }`, `__test*` (case-insensitive), `def reset_for_test`, `func ResetForTest`, unconditional `pub fn reset_for_test`, global singleton overrides, or extra route flags with zero production callers.
- **Advisory heuristics (non-blocking — require ownership check):**
  - `leaked-cfg-test-pub-helper` (Rust): `#[cfg(test)] pub` items — verify crate ownership to distinguish idiomatic unit-test helper modules from leaked seams (private inline `#[cfg(test)] mod <name> { ... }` blocks are excluded automatically).
  - `import-meta-vitest` (JS/TS): `import.meta.vitest` references — verify build-time dead-code elimination (`define: { 'import.meta.vitest': 'undefined' }`) and confirm it only guards idiomatic in-source tests, not production logic.
- **Coupled private-helper exports:** Underscore-prefixed internals exported solely so tautological tests can recompute expected values.

### Feathers Object Seam / Explicit Boundary Port

Keep internal secrets and representation details hidden behind the module boundary; inject **only** volatile external ports (clock, ID generator, HTTP transport, FX rate provider, filesystem/queue client) using additive, language- and ABI-safe patterns:

1. **Inject the volatile port without breaking callers or ABI:**
   - *TypeScript / Python:* Accept an optional boundary-port argument or options object defaulting to the real production adapter.
   - *Rust:* Add an explicit constructor/builder (e.g., `Client::with_clock(clock)`) while keeping `Client::new()` wired to the production clock.
   - *Go:* Use functional options (`NewClient(WithClock(c))`) so existing call sites stay source-compatible.
   - *C / C++ ABI:* Add a new additive entrypoint (`foo_create_with_clock(...)`) instead of altering existing struct layouts or default arguments across shared-library ABI boundaries.
2. **Apply the `release_status` export deprecation gate:** Read `release_status` (`pre-release` vs. `released`; default `released`) from trusted base-ref `AGENTS.md`:
   - *`pre-release`:* Delete `NODE_ENV === 'test'` conditionals and global reset exports in place and update every caller.
   - *`released`:* Audit external and downstream consumers before removing any exported test seam (`resetForTest`, `__testOnly*`, exported hooks). If external callers cannot be ruled out, deprecate or quarantine (`QUARANTINE_TIER2`) with a removal window rather than hard-deleting.
3. **Wire contract-verified fakes in tests:** Update boundary tests to pass a deterministic fake through the public port, keeping zero test-only branches in production artifacts.

### Temporary Seam Allowlist Governance

If a production test seam cannot be retired in the current PR (for example, a platform hook awaiting a multi-PR migration):

- Record it in a tracked JSON allowlist passed via `--allowlist <path>` (relative paths resolve against `--root` first). Every entry is strictly validated (`exit 2` on malformed objects, unknown keys, unknown rule IDs, or empty `reason`) and uses `{ file, rule?, line? | maxCount?, reason }` (naming the tracking issue and removal owner).
- **Tight ratchet defaults:** Pin each entry to an explicit `line` OR `maxCount`. When `line` is omitted, `maxCount` defaults to `1` so one file-level entry never swallows newly added same-rule seams in the same file.
- **Prune stale entries:** `seam-scan.mjs` reports unused entries in `staleAllowlistEntries[]` (JSON and text `WARN:`). Remove stale entries immediately as seams are retired; require explicit owner justification before adding any new entry.

## 2. Discovering Orphan Test Files

Runner configuration globs (`*.test.mjs`, `include`, `testMatch`, `python_files`) and exclusion arrays (`exclude`, `testPathIgnorePatterns`) silently drop misnamed or excluded test files, causing `exit 0` green runs while broken behavior hides unexecuted on disk.

1. Run `node <skill-dir>/scripts/seam-scan.mjs --root <target-repo> --config <runner-config>` (or `--test-globs <brace-aware-csv>`) so `orphanCheckSkipped` is `false`.
   - `--config` resolves relative paths against `--root` first, strips JS/TS/TOML comments, scopes JS/TS `include`/`exclude` under `test:` (ignoring `coverage`), honors `exclude` and `testPathIgnorePatterns` (flagging excluded test files as orphans), normalizes slash-less `pyproject.toml` `python_files` to `**/<pattern>`, excludes non-code assets (`.snap`, `.yaml`, `.json`, `.md`, `.xml`, etc.), and discovers Cargo `tests/*.rs` integration tests when `Cargo.toml` exists.
   - Passing `--config` with `0` extractable globs exits `2`; omitting both `--config` and `--test-globs` prints `WARN: orphan test check skipped` on `stderr` and in text output.
2. Execute every discovered orphan test file directly (respecting the untrusted-PR firewall) before deciding its fate:
   - If it **fails** and exposes a real broken invariant, treat it as a discovered product defect (fix the owner, then bring the test into the active glob).
   - If it **passes** and guards a live contract, normalize its filename or register it in the active runner config.
   - If it is genuinely obsolete, run it through the `R/F/C/D` ledger and mandatory Deletion Preservation Review (`Law T4`) before deleting.

## 3. Prefix-vs-Assertion Attribution (`TOGA`)

When deciding whether to credit, repair, or delete a specific assertion inside a regression test, a green-on-fixed / red-on-buggy result can still be misleading: in empirical replications (`Hossain et al., ESEC/FSE 2023`), `38/57` detections failed from an uncaught exception during the test prefix rather than from the written assertion.

Apply targeted **prefix-only ablation** when failure attribution is ambiguous:

1. **Hoist inline SUT calls before ablating:** Rewrite inline assertion calls (`assert.equal(sut(x), expected)`) into an explicit invocation statement followed by the assertion (`const actual = sut(x); assert.equal(actual, expected);`) before commenting out assertions. Both arms MUST execute identical setup and SUT invocation side effects.
2. Run the **bare prefix** (setup + hoisted SUT invocation, assertions commented out) against the faulty and fixed revisions.
3. Run the **full test** (assertions restored) against the same two revisions.
4. Interpret the outcome table strictly:
   - **Bare prefix fails (crashes/throws) on faulty; bare prefix passes on fixed:** Credit the **implicit no-crash oracle** — the prefix execution itself caught the crash defect, not the trailing assertion. Retain the reproducer and strengthen post-state assertions; **NEVER** wrap the call in `throws`/`rejects`/`#[should_panic]` (that would invert the oracle and break the fixed revision).
   - **Intended-exception contract (bare prefix throws on fixed; full test asserts typed error):** When throwing is the expected contract on the fixed revision, the bare prefix throws on fixed while the full test passes on fixed via an explicit `throws`/`rejects`/`#[should_panic]` oracle (matching error class/code) and fails on faulty when the exception is missing or wrong-typed.
   - **Bare prefix passes on both; full test fails on faulty and passes on fixed:** The explicit assertion genuinely caught the defect.
   - **Full test passes on faulty and fixed:** Weak or tautological oracle — mark `F` (repair) or `D` (if covered by a stronger keeper).
   - **Full test passes on faulty, fails on fixed:** Bug-confirming / misguided oracle encoding buggy behavior — mark `F` (rewrite oracle from spec) or `D` if superseded by a valid keeper.
   - **Full test fails on both faulty and fixed:** False alarm or broken fixture/assertion — repair harness or oracle before attributing defect detection.
   - **Flaky or shared-fixture interference:** Re-establish deterministic control or record attribution as `unknown` instead of guessing.

**Guardrail:** Failing to catch one named fault NEVER by itself licenses deleting a generally useful assertion that protects other contracts. Always confirm remaining coverage across all contracts the test touches before pruning.

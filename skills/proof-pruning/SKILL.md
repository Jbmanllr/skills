---
name: proof-pruning
description: "Audit and prune redundant, tautological, or coupled tests, remove leaked prod seams, and run diff-scoped mutation audits preserving contracts. Use for trimming bloated suites, merging layers, or retiring test seams."
license: MIT
compatibility: Language-agnostic; optional seam-scan script requires Node.js >= 22.20.0
metadata:
  internal: "true"
  layer: "generalist"
  suite: "software-testing"
  version: "0.1.0"
---

# Proof-Preserving Test Pruning and Seam Removal

Prune redundant, tautological, or coupled tests and leaked prod seams without losing unique proof. Every deletion needs surviving-proof evidence and independent preservation review.

`<skill-dir>` is the directory containing this `SKILL.md` (pass `--root <target-repo>`).

## Core Invariants

1. **Junk vs. Retention (Lookalikes & Flakes):**
   - **Junk (prune/fix):** Zero-assertion probes, self-comparisons, SUT-recomputed expectations, copied inventories, brittle source greps, mocks asserting own stubs, private call-shape duplicates, negatives passing on unrelated errors.
   - **Retain:** Independent API, wire, schema, config, migration, storage, security/RLS, locale/currency, platform, and ordering contracts. **Never delete a lookalike boundary test** (`JPY` beside `USD`) without `0` unique mutant kills on the prod owner. Slow/static tests are not disposable; baseline failures may expose real bugs.
   - **Flakes:** Diagnose concurrency, shared-state, or order-dependent root cause before pruning (`harness-gating`'s `references/flakiness-and-ratchets.md` if installed).
2. **`release_status` & Untrusted-PR Firewall:**
   - Read `release_status` (`pre-release` vs. `released`; default `released`) from trusted `origin/<base>` `AGENTS.md`. Under `released`, audit external consumers and deprecate/quarantine exported seams or N-1 compat tests; under `pre-release`, replace in place while keeping promised contracts.
   - **Untrusted-PR firewall:** Pin policy/configs from `origin/<base>`, never PR `HEAD`. Never run untrusted PR commands or JS/TS configs with local/privileged credentials — use a secret-free offline sandbox or isolated CI receipts, else stay static-only and log unverified probes.
3. **Read-Only `R/F/C/D` Ledger & Monotonic Keeper Set:** Inspect every test with prod owner, callers, history, and runner config before editing; judge by assertions, never titles (`R` Retain: contract & fault caught; `F` Fix: repair weak assertion; `C` Consolidate: dominating keeper absorbs first; `D` Delete: keeper or obsolescence proof). **Monotonic Keeper-Set Invariant:** restrict $S_{\text{keep}}$ strictly to committed `R`-only keepers disjoint from all `C`/`D` candidates across lanes (no mutually redundant `D` candidates subsuming each other); verify cumulative batch coverage against final $S_{\text{keep}}$.
4. **Leaked Seams & Orphans:** Scan prod `src/` (never `tests/` alone) via `seam-scan.mjs` with `--config` or `--test-globs` (`orphanCheckSkipped: false`) across 4 languages (**JS/TS, Python, Go, Rust**; manually audit `unsupportedFiles` e.g. C/C++ `#ifdef TESTING`/`FRIEND_TEST`). Preserve Hexagonal/DI ports, prod observability sinks, and contract-bounded DST seams (`BUGGIFY`/`madsim`/`turmoil`).
5. **Fresh-Context `Law T4` Review:** Never self-approve deletions. Hand off committed SHA, keepers, and prod owners to a **read-only fresh context window** (`evidence-review`'s `references/pass3-refutation-and-preservation.md` if installed); run rescues and seeded-mutant proofs in the editing lane before SHA-locked re-review. *Sequential fallback:* audit committed diff read-only in a clean-reset session, then prove rescued keepers kill a seeded prod mutant in the editing lane and restore byte-for-byte.

## Workflow

### Step 1 — Baseline, Policy, Seam Scan, and Orphan Check

1. Pin baseline SHA and `release_status` from `origin/<base>` `AGENTS.md`; record test/support LOC (separate from prod LOC), per-file pass/fail state, `--base-report` (`floor-guard.mjs`), and isolated baseline failures/flakes.
2. Scan prod source and globs (audit advisories, `unsupportedFiles`, `staleAllowlistEntries`; allowlist `line`/`maxCount` mutually exclusive):
   ```bash
   node <skill-dir>/scripts/seam-scan.mjs --root <target-repo> --src-dirs src --config <runner-config> --format json
   ```

### Step 2 — Classify (`R/F/C/D`), Mutate Lookalikes, and Cut Over

1. Split by **prod owner** (not filename prefix); finish read-only `R/F/C/D` ledger first (never prune `locked_baseline_test_paths[]` while an `untangle-evolve` batch is open).
2. Prove cumulative `0` unique mutant kills against committed `R`-only $S_{\text{keep}}$ (nonempty reached mutants, keeper dominance, termination-kill preservation) via [references/diff-mutation-audit.md](references/diff-mutation-audit.md).
3. Cut over **one owner lane per revertible commit/PR**: port assertions into keepers first, delete redundant layers and unlocked test-only seams (`release_status`), register moved/orphan suites, prune orphan helpers, and run keepers in fresh-process isolation + multi-round seeded shuffle.

### Step 3 — Preservation Review (`Law T4`) and Final Gates

1. Commit edits and run read-only fresh-context `Law T4` review on committed SHA (with hunk-level audit of modified surviving tests). Run rescues + seeded-mutant proofs in the editing lane (restoring from snapshot), recommit, and re-review.
2. Run keepers, unused-export checks, changed-scope gates, and active `harness-gating` checks.

## Specialized References

| Branch / Trigger | Reference |
| --- | --- |
| Full-subsystem 8-step campaign, owner lanes, `Law T4` bridge | [references/campaign-playbook.md](references/campaign-playbook.md) |
| Leaked prod seams, Feathers ports, allowlists, orphans, TOGA | [references/seam-removal-and-attribution.md](references/seam-removal-and-attribution.md) |
| Diff-scoped mutation audit, arid-node filter, unique-kill proof | [references/diff-mutation-audit.md](references/diff-mutation-audit.md) |
| Prod seam & orphan scanner (JS/TS, Python, Go, Rust) | [scripts/seam-scan.mjs](scripts/seam-scan.mjs) |

## Handoffs and Fallbacks

- **Preservation Review (`Law T4`):** `evidence-review`'s `references/pass3-refutation-and-preservation.md` if installed; *fallback:* clean-reset read-only audit (Invariant 5).
- **Stronger oracles:** `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` and its `scripts/weak-assert-scan.mjs` if installed; *fallback:* derive expected values from specs.
- **Test-floor, coverage & lock ratchets:** `harness-gating`'s `references/flakiness-and-ratchets.md`, its `scripts/floor-guard.mjs` (`Quality-change(<ids>):`), and its `scripts/harness-gate.mjs` (`--freshbrew` / `--max-drop-pp 2.5`, `--lock-tests-from <sha> --lock-test-paths <csv>`) if installed; *fallback:* log removals; never loosen floors unilaterally.
- **Stack `V0` & `V1`/mutation packs (`<= 1` pack/slice, if installed):** Load `stack-web-ui`'s `references/testing-and-perf.md` (UI mutation/dead-export seam), or from `stack-typescript`, `stack-python`, `stack-go`, `stack-rust`, `stack-c-cpp` load that pack's `references/v0-toolchain.md` (`V0` dead-export/static) or its `references/testing-and-perf.md` (`V1` mutation/test). *Fallback (Swift, edge/mobile/CLI):* inspect manifests, configs, and repo packs.

## Done When

- Every pruned/merged test has an `R/F/C/D` entry citing committed `R`-only keepers in $S_{\text{keep}}$, cumulative `0` unique mutant kills for borderline/lookalike cuts, or obsolescence proof.
- `node <skill-dir>/scripts/seam-scan.mjs --root <target-repo> --config <runner-config>` (or `--test-globs "<glob>"`) exits `0` with `orphanCheckSkipped: false`, advisories/unsupportedFiles audited, and stale allowlists cleared.
- Read-only fresh-context `Law T4` review passed on final committed SHA (with hunk-level audit of modified surviving tests); rescues proved by caught mutations in editing lane before re-review.
- Keepers (fresh-process isolation + multi-round seeded shuffle), unused-export checks, changed-scope gates, and (if active) `floor-guard.mjs` (`Quality-change(<ids>):`) + `harness-gate.mjs` (`--freshbrew` / `--max-drop-pp 2.5`, `--lock-tests-from <sha> --lock-test-paths <csv>`) pass; prod vs. test/support LOC reported separately.

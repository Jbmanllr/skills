---
name: proof-pruning
description: "Audit and prune redundant, tautological, or coupled tests, delete leaked production seams, and run diff-scoped mutation reviews preserving contracts. Use for cleaning bloated tests, merging layers, or verifying cuts."
license: MIT
compatibility: Language-agnostic; optional seam-scan script requires Node.js >= 22.0.0
metadata:
  internal: "true"
  layer: "generalist"
  version: "0.1.0"
---

# Proof-Preserving Test Pruning and Seam Removal

Prune redundant, tautological, or coupled tests and leaked production seams without losing unique proof. Every deletion needs surviving-proof evidence and independent preservation review.

Define `<skill-dir>` as the directory containing this `SKILL.md` when invoking bundled scripts with `--root <target-repo>`.

## Core Invariants

1. **Junk Bar vs. Retention Bar (Lookalikes & Flakes):**
   - **Junk bar (prune/fix):** Zero-assertion probes, self-comparisons, SUT-recomputed expectations, copied inventories, brittle source greps, mocks asserting their own stubs, private call-shape duplicates, and negatives passing on unrelated errors.
   - **Retention bar (keep):** Independent API, wire, schema, config, migration, storage, security/RLS, locale/currency, platform, and ordering contracts. **Never delete a lookalike boundary test** (e.g., zero-decimal `JPY` beside two-decimal `USD`) without proving `0` unique mutant kills against the prod owner. Slow/static tests are not disposable; baseline failures may expose real bugs.
   - **Flaky-test retention:** Never prune a flaky/intermittent test as redundant before diagnosing concurrency, shared-state, or order-dependent root cause (load `harness-gating`'s `references/flakiness-and-ratchets.md` if installed).
2. **`release_status` Gate & Untrusted-PR Firewall:**
   - Read `release_status` (`pre-release` vs. `released`; default `released`) from trusted `origin/<base>` `AGENTS.md`. On `released` packages, never hard-delete exported test seams or N-1 compat tests without external-consumer audit and deprecation; on `pre-release`, replace in place while keeping promised contracts.
   - **Untrusted-PR firewall:** Pin policy and configs from `origin/<base>`, never candidate PR `HEAD`. Never execute untrusted PR test commands or JS/TS config files with reviewer/privileged credentials — use a secret-free offline sandbox or isolated CI receipts, else stay static-only and log unverified probes.
3. **Read-Only `R/F/C/D` Registry:** Inspect each test in full with its prod owner, callers, history, and runner config before editing. Judge by assertions, never titles:
   - `R` (**Retain**): contract and failure caught. · `F` (**Fix**): keep contract, repair weak assertion.
   - `C` (**Consolidate**): stronger boundary keeper absorbing it first. · `D` (**Delete**): surviving keeper proof, or explicit obsolescence proof when no contract remains.
4. **Leaked Prod Seams & Orphans:** Run `node <skill-dir>/scripts/seam-scan.mjs --root <target-repo>` on production source (`src/`, never `tests/` alone) with `--config` or `--test-globs` (`orphanCheckSkipped: false`) to catch test-env branches, test-only exports, orphan/excluded tests, and advisories (`leaked-cfg-test-pub-helper`, `import-meta-vitest`).
5. **Fresh-Context `Law T4` Review:** Never self-approve deletions. Hand off the committed SHA, keepers, and prod owners to a **read-only fresh context window** (`evidence-review`'s `references/pass3-refutation-and-preservation.md` if installed); run rescues and mutant proofs in the editing lane before SHA-locked re-review. *Clean-reset sequential fallback:* audit the committed diff read-only in a fresh session, then prove rescued keepers fail a seeded prod mutant in the editing lane and restore byte-for-byte.

## Workflow

### Step 1 — Baseline, Policy, Seam Scan, and Orphan Check

1. Pin baseline SHA and `release_status` from `origin/<base>` `AGENTS.md`; record test/support LOC (separate from prod LOC), per-file pass/fail state, `--base-report` (`floor-guard.mjs`), and isolated baseline failures or flakes.
2. Scan prod source and globs (`--config` resolves vs. `--root` first, honors exclusions, exits `2` on `0` globs; `--allowlist` enforces `line`/`maxCount`; review advisories, `unsupportedFiles`, `staleAllowlistEntries`):
   ```bash
   node <skill-dir>/scripts/seam-scan.mjs --root <target-repo> --src-dirs src --config <runner-config> --format json
   ```

### Step 2 — Classify (`R/F/C/D`), Mutate Lookalikes, and Cut Over

1. Split sweeps by **production owner** (not filename prefix); finish the read-only `R/F/C/D` ledger first (never prune `locked_baseline_test_paths[]` while an `untangle-evolve` batch is open).
2. Prove `0` unique mutant kills on borderline/lookalike `C`/`D` candidates via [references/diff-mutation-audit.md](references/diff-mutation-audit.md).
3. Cut over by owner: port assertions into keepers first, delete redundant layers and unlocked prod seams (per `release_status`), register moved/orphan suites, prune orphaned support exports, and run keepers in isolation plus shuffled/reversed order.

### Step 3 — Preservation Review (`Law T4`) and Final Gates

1. Commit edits and run the read-only fresh-context `Law T4` review on the committed SHA. Execute any rescue and seeded-mutant proof in the editing lane (restoring from a pre-mutation snapshot), recommit, and re-review.
2. Run keeper suites, unused-export checks, changed-scope gates, and `harness-gating` checks when active.

## Specialized References

| Branch / Trigger | Reference |
| --- | --- |
| Full-subsystem 8-step campaign, owner lanes, `Law T4` bridge | [references/campaign-playbook.md](references/campaign-playbook.md) |
| Leaked prod seams, Feathers ports, allowlists, orphans, TOGA | [references/seam-removal-and-attribution.md](references/seam-removal-and-attribution.md) |
| Diff-scoped mutation audit, arid-node filter, unique-kill proof | [references/diff-mutation-audit.md](references/diff-mutation-audit.md) |
| Prod test seam and orphan test-file scanner | [scripts/seam-scan.mjs](scripts/seam-scan.mjs) |

## Handoffs and Fallbacks

- **Preservation Review (`Law T4`):** `evidence-review`'s `references/pass3-refutation-and-preservation.md` if installed; *fallback:* clean-reset read-only audit (Invariant 5).
- **Stronger oracles:** `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` and `spec-tdd`'s `scripts/weak-assert-scan.mjs` if installed; *fallback:* derive expected values from specs.
- **Test-floor & flake ratchets:** `harness-gating`'s `references/flakiness-and-ratchets.md` and `harness-gating`'s `scripts/floor-guard.mjs` if installed; *fallback:* log removals; never loosen floors unilaterally.
- **Stack mutation tools:** Matching pack's `references/testing-and-perf.md` from `stack-typescript`, `stack-python`, `stack-go`, `stack-rust`, or `stack-c-cpp` if installed.
- **Stack dead-export / unused-code tools:** Matching pack's `references/v0-toolchain.md` from `stack-typescript`, `stack-python`, `stack-go`, `stack-rust`, or `stack-c-cpp` if installed. *Fallback (UI, Apple/Swift, edge/desktop/mobile/CLI):* inspect manifests, runner configs, and any per-repo stack packs.

## Done When

- Every pruned/merged test has an `R/F/C/D` entry with keeper proof, `0` unique mutant kills for borderline/lookalike `C`/`D` candidates, or explicit obsolescence proof when no keeper exists.
- `node <skill-dir>/scripts/seam-scan.mjs --root <target-repo>` exits `0` with `orphanCheckSkipped: false`, advisories reviewed, `unsupportedFiles` audited, and stale allowlist entries cleared.
- Read-only fresh-context `Law T4` review passed on the final committed SHA; rescues proved by caught mutations in the editing lane before re-review.
- Keeper suites (including isolation and shuffled-order check), unused-export checks, changed-scope gates, and (when `harness-gating` is active) `Quality-change(<ids>):` / `FreshBrew` (`--max-drop-pp 2.5`) / `--lock-tests-from` compliance pass, with prod vs. test/support LOC reported separately.

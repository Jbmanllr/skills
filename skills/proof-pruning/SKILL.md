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

## Core Invariants

1. **Junk Bar vs. Retention Bar (Protect Lookalike Contracts):**
   - **Junk bar (prune/fix):** Zero-assertion probes, self-comparisons, SUT-recomputed expectations, copied inventories, brittle source greps, mocks asserting their own stubs, private call-shape duplicates, and negatives passing on unrelated errors.
   - **Retention bar (keep):** Independent API, wire, schema, config, migration, storage, security/RLS, locale/currency, platform, and ordering contracts. **Never delete a lookalike boundary test** (e.g., zero-decimal `JPY` beside two-decimal `USD`) without proving `0` unique mutant kills against the production owner. Slow/static tests are not disposable; baseline failures may expose real bugs.
2. **Read-Only `R/F/C/D` Registry:** Inspect each test in full with its prod owner, callers, history, and runner config before editing. Judge by assertions, never titles:
   - `R` (**Retain**): contract and failure caught.
   - `F` (**Fix**): keep contract, repair weak assertion.
   - `C` (**Consolidate**): stronger boundary keeper absorbing it first.
   - `D` (**Delete**): surviving keeper proof, or why no contract exists.
3. **Remove Leaked Prod Seams and Orphans:** Run `node scripts/seam-scan.mjs` on production source (`src/`, never `tests/` alone) to catch `NODE_ENV === 'test'`, runner env checks, `__TEST__`, `isTestEnv`, advisory `#[cfg(test)] pub` helpers (verify ownership vs. idiomatic Rust test modules), and orphan test files outside runner globs. Delete obsolete prod seams with their coupled tests.
4. **Mandatory Fresh-Context Deletion Preservation Review (`Law T4`):** Never self-approve test deletions. Hand off the deletion diff, keepers, and prod owners to a **fresh context window** via `evidence-review`'s `references/pass3-refutation-and-preservation.md` if installed. *Clean-reset sequential fallback:* in a fresh session with only the deletion diff, keepers, and prod source, prove every removed contract fails a seeded prod mutant in a keeper and restore any gap.

## Workflow

### Step 1 — Baseline, Seam Scan, and Orphan Check

1. Pin baseline SHA; record test/support LOC (separate from prod LOC) and per-file pass/fail state; isolate baseline failures.
2. Scan production source and runner globs (`--config` auto-reads globs; `--allowlist` tracks approved seams; check `unsupportedFiles` manually):
   ```bash
   node scripts/seam-scan.mjs --root . --src-dirs src --test-globs "<globs>" --format json
   ```

### Step 2 — Classify (`R/F/C/D`), Mutate Lookalikes, and Cut Over

1. Split sweeps by **production owner** (not filename prefix) and complete the read-only `R/F/C/D` ledger first.
2. Prove `0` unique mutant kills on borderline or lookalike candidates via [references/diff-mutation-audit.md](references/diff-mutation-audit.md).
3. Cut over by owner: port assertions into keepers first, delete redundant layers and unlocked prod seams, register moved/orphan suites, and prune orphaned support exports.

### Step 3 — Preservation Review (`Law T4`) and Final Gates

1. Run the fresh-context Deletion Preservation Review on every deleted or rewritten assertion. For each rescued contract, seed one prod mutant, prove the keeper turns red, and restore byte-for-byte.
2. Run keeper suites, unused-file/export checks, and changed-scope repository gates.

## Specialized References

| Branch / Trigger | Reference |
| --- | --- |
| Full-subsystem 8-step campaign, owner lanes, handoff | [references/campaign-playbook.md](references/campaign-playbook.md) |
| Leaked prod seams, DI, allowlists, orphans, TOGA attribution | [references/seam-removal-and-attribution.md](references/seam-removal-and-attribution.md) |
| Diff-scoped mutation audit, arid-node filter, unique-kill proof | [references/diff-mutation-audit.md](references/diff-mutation-audit.md) |
| Prod test seam and orphan test-file scanner | [scripts/seam-scan.mjs](scripts/seam-scan.mjs) |

## Handoffs and Fallbacks

- **Preservation Review (`Law T4`):** Load `evidence-review`'s `references/pass3-refutation-and-preservation.md` if installed; *fallback:* clean-reset audit in Invariant 4.
- **Stronger oracles:** Load `spec-tdd`'s `references/pack-a-oracles-and-doubles.md` and `spec-tdd`'s `scripts/weak-assert-scan.mjs` if installed; *fallback:* derive expected values from specs.
- **Test-floor updates:** Load `harness-gating`'s `references/flakiness-and-ratchets.md` and `harness-gating`'s `scripts/floor-guard.mjs` if installed; *fallback:* log removals; never loosen floors unilaterally.
- **Stack mutation and dead-export tools:** Load `stack-typescript`'s `references/testing-and-perf.md`, `stack-web-ui`'s `references/testing-and-perf.md`, `stack-python`'s `references/testing-and-perf.md`, `stack-go`'s `references/testing-and-perf.md`, `stack-rust`'s `references/testing-and-perf.md`, or `stack-c-cpp`'s `references/testing-and-perf.md` if installed. *Fallback (including Apple/Swift and edge/desktop/mobile/CLI stacks):* inspect repository manifests, runner configs, and any optional per-repo stack packs when installed.

## Done When

- Every pruned or merged test has an `R/F/C/D` entry naming keeper proof and `0` unique mutant kills.
- `node scripts/seam-scan.mjs` exits `0` (zero unallowlisted prod seams or unhandled orphans; `unsupportedFiles` checked).
- Fresh-context Deletion Preservation Review (`Law T4`) completed; rescued contracts proved by caught mutations.
- Keeper suites, unused-export checks, and changed gates pass, with prod vs. test/support LOC reported separately.

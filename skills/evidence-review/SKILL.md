---
name: evidence-review
description: "Review PR diff changes and audit codebases or services using T0-T4 risk routing, 4-pass seam slices, security, retries, and 3-verdict refutation. Use when reviewing a pull request, checking blast radius, or bug audits."
license: MIT
compatibility: Deterministic intake, Pass 0, and Pass 3 scripts require Git and Node.js >= 22.20.0; manual review fallback works with Git alone.
metadata:
  internal: "true"
  layer: "generalist"
  suite: "software-engineering"
  version: "0.1.0"
---

# Evidence-First Code & Architecture Review

Strictly **READ-ONLY** PR review and codebase audit grounded in deterministic scripts, fresh-context lenses, exact-span verbatim anchors, and 3-verdict refutation.

## Core Invariants

- **Read-only & untrusted PR safety:** Zero repo edits; write artifacts only in gitignored `.scratch/<run-id>/` or OS temp dir. Pin `AGENTS.md`, `TESTING.md`, `SECURITY.md`, and `--policy-files` from trusted `origin/<base>` (`base_sha` — verify target repo + base OID on fork clones), never `merge-base` or PR `HEAD`. Never run untrusted PR code with reviewer credentials — consume isolated CI receipts or an offline no-secret sandbox, else static review (`UNVERIFIED_RUNTIME` / `NOT_RECORDED`).
- **Distinct tiers:** PR risk (`tier`/`pr_tier: T0–T3`), async dynamic proof (`T4`), codebase tiers (`T1_HOTSPOT`, `T2_ACTIVE`, `T3_COLD`, `SEAM_MANDATORY`, `JOURNEY_MANDATORY`, `SPECIALIST_MANDATORY`), and deletion preservation (`Law T4`).
- **Premise check & zero-finding runs:** Verify claims against live blobs (`premise_checks[]`). **`0` findings is valid** once every required unit has a bound active clean receipt.
- **Fresh-context caps & fallbacks:** Dispatch 1 lens (`<= 5` invariants, local caps `<= 25–32K` tokens, `<= 10–15` turns, zero debate) per fresh context, writing `schema_version: "1.0"` shards to `<abs-out-dir>/shards/<id>.json`. Without subagents (or `< 15K` LOC), clean-reset per unit; without reset or Node, emit a `PENDING_INDEPENDENT_REVIEW` receipt for `H1`.
- **Closure vs `H1`:** `pass3-verify-gate.mjs` `exit 0` certifies **protocol closure** only (can coexist with `blocking_findings_count > 0`, `unverified_runtime_probes[]`, or `non_functional_gates_status: "FAILED"`); `H1` owns merge/launch approval.

## Entry Modes & Scale Profiles

Run helpers from `<skill-dir>` with `--repo <target-repo>` and gitignored/temp `<abs-out-dir>`:

1. **PR / Diff Review (`T0–T3` + manual `T4`; requires committed candidate tree, never `UNCOMMITTED`):**
   ```bash
   node <skill-dir>/scripts/diff-intake-and-route.mjs --repo <target-repo> --base origin/main --head HEAD --out-dir <abs-out-dir> --format json
   ```
   Pass `--pr-meta-file <json> --redact-pr-metadata` before security scans; use `--purge-clone-hooks <dir> --confirm-disposable-clone` only on a marked OS-temp clone at `--head`. *(Fallback: `git show <base-sha>:AGENTS.md` + `git diff --no-ext-diff --no-textconv --name-status <merge-base>...HEAD`.)* Clean `T0` fast-exit (`tier === "T0"`, `fast_exit_eligible === true`, safe green base-pinned doc checks) exits with `0` findings and `intake-route.json` (no Pass 3 receipt unless finalized in `--mode pr` -> `preservation_status: "NOT_APPLICABLE_T0"`); on `exit 10` or `T3`, load [references/risk-routing-t0-t4.md](references/risk-routing-t0-t4.md).

2. **Full-Codebase Audit (`Pass 0–3`; `--mode codebase` emits `preservation_status: "NOT_EVALUATED"`):**
   ```bash
   node <skill-dir>/scripts/pass0-ledger.mjs --repo <target-repo> --out-dir <abs-out-dir> --format json
   ```
   Reads strictly from pinned `HEAD^{tree}`, guarantees mandatory coverage on non-empty repos, and emits `specialist:ABI-FFI-01` for native/FFI sources. *(Fallback: `git rev-parse HEAD HEAD^{tree}`, `git ls-tree -r --full-tree <tree-oid>`, `git log --no-merges --since="90 days ago" --numstat HEAD`.)*
   - **Profiles (local heuristics):** `small` (`< 15K` LOC) clean-reset sequential; `medium` (`15K–150K`) `3–6` parallel workers/wave (top `25%` `T1_HOTSPOT`); `large` (`> 150K`) top `15%` + mandatory units, listing unread in `UNVERIFIED_SCOPE`.

## 4-Pass Execution & Optional Stack Slots

1. **Pass 0 (`V0`):** Run safe-sandbox or isolated-CI checks first (if `harness-gating` is installed, wrap test runners via its `scripts/harness-gate.mjs` with `--parser <kind> --min-tests 1`, static `V0` linters/typecheckers with `--parser none --min-tests 0`, plus its `scripts/floor-guard.mjs`; record `v0_tool_runs[]` with matching `head_sha`, `tool`, `exit_code: 0`, and `executed_tests >= 1` for tests).
2. **Pass 1A & 1B (2D + Journeys):** Dispatch 1 lens + `<= 1` active `stack-*` slot/worker. Load **one** slot of `stack-typescript`, `stack-python`, `stack-go`, `stack-postgres-data`, `stack-web-ui`, `stack-rust`, or `stack-c-cpp` (its `references/v0-toolchain.md` in Pass 0, its `references/review-footguns.md` in review); open specialty slots (`stack-postgres-data`'s `references/migrations-rls.md`, `stack-web-ui`'s `references/a11y-rendering.md`, `stack-rust`'s `references/unsafe-ffi-formal.md`, `stack-c-cpp`'s `references/unsafe-ffi-formal.md`) in a **separate** slice.
3. **Pass 2 (`S1–S7` + `ABI/FFI`):** Load *both sides* (`<= 25K` tokens/seam) via def-use; anchor both sides before filing or marking clean.
4. **Pass 3 (Merge, Refutation & Gate):** Merge shards first (`--merge-shards --merge-only --namespace-shard-ids`), spawn a fresh refuter with **only** `(claim_only_summary, invariant_id, anchors[], trigger_trace)` + raw blobs/callers/tests (zero finder CoT), then gate:
   ```bash
   node <skill-dir>/scripts/pass3-verify-gate.mjs --run-dir <abs-out-dir> --repo <target-repo> --mode codebase --format json
   ```
   *(Modes: `--mode pr`, or `--mode untangle --base <ref> --expected-delete-sha <sha>`. Exits: `2` schema/base, `3` stale, `5` anchor/verdict, `6` coverage/bilateral/deletion; every run invalidates stale `pass3-gate-receipt.json`.)*

## Reference Routing (One per Fresh Context)

| Phase or Lens | Reference |
| :--- | :--- |
| PR `tier`/`pr_tier` `T0–T3` + `T4`, risk order, AI-PR | [references/risk-routing-t0-t4.md](references/risk-routing-t0-t4.md) |
| Pass 1A slices, Pass 1B journeys, cold-start, fallback | [references/pass1-2d-and-journeys.md](references/pass1-2d-and-journeys.md) |
| Pass 2 `S1–S7` + `ABI/FFI`, bilateral receipts, 1-slot | [references/pass2-seven-seams.md](references/pass2-seven-seams.md) |
| `L1–L2` systems: locks, SI write skew, idempotency | [references/lens-l1-l2-systems.md](references/lens-l1-l2-systems.md) |
| `L3–L4` arch: Shared Kernel, compat, WCAG, unsafe | [references/lens-l3-l4-arch-design.md](references/lens-l3-l4-arch-design.md) |
| Security diff: `origin/<base>`, RLS, JWT/CSRF, TOCTOU | [references/lens-security-diff.md](references/lens-security-diff.md) |
| Pass 3 schemas, 3-verdict, receipt contract, `Law T4` | [references/pass3-refutation-and-preservation.md](references/pass3-refutation-and-preservation.md) |

## Output & Done When

Emit: (1) `head_sha`, `head_tree_oid`, `release_status` + `policy_source`, tier/profile, `non_functional_gates_status`, `deterministic_counters`; (2) confirmed `P0`→`P3` findings (anchor, invariant, trigger trace, repro first); (3) `pass3-gate-receipt.json` (or `intake-route.json` on clean `T0` fast-exit, for `untangle-evolve` / `ops-readiness`), `UNVERIFIED_SCOPE`, and `H1` notice.

**Done when:** Clean `T0` fast-exited OR `pass3-verify-gate.mjs` exited `0` (or `PENDING_INDEPENDENT_REVIEW` manual receipt logged limits), zero repo edits, and all output fields above are cited.

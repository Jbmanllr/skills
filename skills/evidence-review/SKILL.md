---
name: evidence-review
description: "Review PR diff changes and audit codebases or services using T0-T4 risk routing, 4-pass seam slices, security, retries, and 3-verdict refutation. Use when reviewing a pull request, checking blast radius, or bug audits."
license: MIT
compatibility: Deterministic intake, Pass 0, and Pass 3 scripts require Git and Node.js >= 22.20.0; manual review fallback works with Git alone.
metadata:
  internal: "true"
  layer: "generalist"
  version: "0.1.0"
---

# Evidence-First Code & Architecture Review

Strictly **READ-ONLY** PR review and codebase audit grounded in deterministic scripts, fresh-context lenses, contiguous verbatim anchors, and 3-verdict refutation.

## Core Invariants

- **Read-only & untrusted PR safety:** Zero repo edits; write JSON only in gitignored `.scratch/<run-id>/` or OS temp dir. Pin `AGENTS.md`, `TESTING.md`, `SECURITY.md`, and CI from trusted `origin/<base>` SHA (`base_sha` vs `merge_base_sha`), never PR `HEAD`. Never run untrusted PR build/test/doc scripts with reviewer credentials — use isolated CI receipts or a no-secret offline sandbox, else static review (`UNVERIFIED_RUNTIME` / `NOT_RECORDED`).
- **Distinct tier domains:** Separate PR risk (`pr_tier: T0–T3`), async dynamic proof (`T4`), codebase unit priority (`T1_HOTSPOT`, `T2_ACTIVE`, `T3_COLD`, `SEAM_MANDATORY`, `JOURNEY_MANDATORY`, `SPECIALIST_MANDATORY`), and deletion preservation (`Law T4`).
- **Premise check & clean receipts:** Verify comments/docs against live code (`premise_checks[]`). **`0` findings is valid** once every required unit has an inspected clean receipt.
- **Worker caps & fallbacks:** Each specialist runs in a **fresh context** (`<= 25–32K` tokens, `<= 10–15` turns, 1 lens / `<= 5` invariants, zero debate), writing worker-namespaced `schema_version: "1.0"` shards to `<out-dir>/shards/<id>.json`. Without subagents (or `< 15K` LOC), reset cleanly per unit; if reset/Node is absent, emit a manual receipt noting reduced independence and unrun gates for human owners (`H1`).
- **Closure vs `H1` authority:** `pass3-verify-gate.mjs` `PASS` (`exit 0`) certifies **protocol closure** only and can coexist with confirmed `P0`/`P1` defects (`blocking_findings_count > 0`) or `unverified_runtime_probes[]`; `H1` decides merge/launch separately.

## Entry Modes & Scale Profiles

Resolve helpers from `<skill-dir>` with explicit `--repo <target-repo>` and `<abs-out-dir>`:

1. **PR / Diff Review (`pr_tier: T0–T3` + manual `T4` dynamic proof):**
   ```bash
   node <skill-dir>/scripts/diff-intake-and-route.mjs --repo <target-repo> --base origin/main --head HEAD --out-dir <abs-out-dir> --format json
   ```
   Use `--pr-meta-file <json>` + `--redact-pr-metadata` before security scans; `--purge-clone-hooks <dir> --confirm-disposable-clone` works **only** on a disposable git clone in OS temp root carrying `.evidence-review-disposable-clone` at `--head`. *(Fallback: `git show <base-sha>:AGENTS.md` + `git diff --name-status <merge-base>...HEAD`.)*
   - **`T0` fast-exit:** Stop with `0` findings **only** when `tier === "T0"` AND `fast_exit_eligible === true` (pure prose — never `*.txt` manifests/builds, executable `.mdx`, or risk triggers) and safe doc checks pass.
   - **Exit `10` or `T3`:** Force `T3` security + orthogonal lenses in risk order; load [references/risk-routing-t0-t4.md](references/risk-routing-t0-t4.md).

2. **Full-Codebase 4-Pass Audit (`Pass 0–3`):**
   ```bash
   node <skill-dir>/scripts/pass0-ledger.mjs --repo <target-repo> --out-dir <abs-out-dir> --format json
   ```
   Reads strictly from pinned `HEAD^{tree}`, records `policy_source`, and emits `specialist:ABI-FFI-01` for native/FFI/headers. *(Fallback: `git rev-parse HEAD HEAD^{tree}`, `git ls-tree -r --full-tree`, 90d `git log --numstat HEAD`.)*
   - **`small` (`< 15K` LOC):** Clean-Reset Sequential across mandatory hotspots, seams, specialists, journeys.
   - **`medium` (`15K–150K` LOC):** `3–6` parallel fresh-context workers/wave.
   - **`large` (`> 150K` LOC):** Top `15%` `T1_HOTSPOT` + mandatory exceptions + seams + journeys; list unread in `UNVERIFIED_SCOPE`.

## 4-Pass Execution & Optional Stack Slots

1. **Pass 0 (`V0` — Repo-Native Checks):** Run safe-sandbox or isolated-CI typecheck, lint, DDL, API/ABI diff, and SAST gates first (if `harness-gating` is installed, wrap with its `scripts/harness-gate.mjs` and its `scripts/floor-guard.mjs`; else check tool exits, counting `executed_tests >= 1` only for test runners). Record `v0_tool_runs[]`; omit raw SAST dumps.
2. **Pass 1A & 1B (2D + Journeys):** Dispatch 1 lens + `<= 1` active `stack-*` slot/worker returning receipts to coordinator. Check `.agents/skills/` and package docs first. Load **one** slot of `stack-typescript`, `stack-python`, `stack-go`, `stack-postgres-data`, `stack-web-ui`, `stack-rust`, or `stack-c-cpp` (its `references/v0-toolchain.md` in Pass 0, its `references/review-footguns.md` in review); open specialty slots (`stack-postgres-data`'s `references/migrations-rls.md`, `stack-web-ui`'s `references/a11y-rendering.md`, `stack-rust`'s `references/unsafe-ffi-formal.md`, or `stack-c-cpp`'s `references/unsafe-ffi-formal.md`) in a **separate** slice. Else inspect manifests.
3. **Pass 2 (`S1–S7` + `ABI/FFI` Seams):** Load *both sides* (`<= 25K` tokens/seam) via def-use; verify external idempotency/reconciliation, storage, and ABI contracts before filing or dismissing.
4. **Pass 3 (Gate & Refutation):** Spawn a fresh refuter with **only** `(claim_only_summary, anchors[], trigger_trace)` + raw files/callers/tests (never finder CoT), then run:
   ```bash
   node <skill-dir>/scripts/pass3-verify-gate.mjs --run-dir <abs-out-dir> --repo <target-repo> --mode codebase --merge-shards --format json
   ```
   *(Use `--mode pr` blocking empty `T3`, or `--mode untangle --expected-delete-sha <sha>`. Exits: `2` schema; `3` stale SHA; `5` anchor/collision/verdict; `6` missing receipts, reuse, shallow/unaudited receipt, or undeclared/`RESCUE_REQUIRED` deletion.)*

## Reference Routing (One per Fresh Context)

| Phase or Lens | Reference |
| :--- | :--- |
| PR `T0–T3` + `T4` dynamic, risk order, `T0` rule, AI-PR | [references/risk-routing-t0-t4.md](references/risk-routing-t0-t4.md) |
| Pass 1A 2D slices, Pass 1B journeys, cold-start, fallback | [references/pass1-2d-and-journeys.md](references/pass1-2d-and-journeys.md) |
| Pass 2 `S1–S7` + `ABI/FFI` seams, `S4` reconcile, 1-slot | [references/pass2-seven-seams.md](references/pass2-seven-seams.md) |
| `L1–L2` systems: boundaries, locks, idempotency, deadlines | [references/lens-l1-l2-systems.md](references/lens-l1-l2-systems.md) |
| `L3–L4` arch: bounded contexts, compatibility, WCAG, premise | [references/lens-l3-l4-arch-design.md](references/lens-l3-l4-arch-design.md) |
| Security diff: `origin/<base>` policy, RLS, ASVS `V15`/`V17` | [references/lens-security-diff.md](references/lens-security-diff.md) |
| Pass 3 SHA lock, 3-verdict, handoff receipts, `Law T4` | [references/pass3-refutation-and-preservation.md](references/pass3-refutation-and-preservation.md) |

## Evidence-First Output & Handoffs

1. **Header & Receipt:** Pinned `head_sha`, `head_tree_oid`, `release_status` + `policy_source`, tier/profile, `non_functional_gates_status`, `deterministic_counters`.
2. **Confirmed (`P0` → `P3`):** Contiguous `file:start-end` anchor, invariant ID, trigger trace, repro/reason **first**; explanation **second**.
3. **Handoffs (`untangle-evolve` / `ops-readiness`):** Persist `pass3-gate-receipt.json` (`head_sha`, `head_tree_oid`, `reviewed_sha`, `status`, `preservation_passed`, `blocking_findings_count`, `unverified_runtime_probes[]`, `non_functional_gates_passed`), `UNVERIFIED_SCOPE`, and `H1` notice.

**Done when:** `HEAD`/`HEAD^{tree}` + `policy_source` pinned, clean `T0` fast-exited after safe checks OR `pass3-verify-gate.mjs` exited `0` (or manual receipt logged limits/unrun gates), zero repo edits, and counters/probes/`UNVERIFIED_SCOPE` cited.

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

Strictly **READ-ONLY** PR review and codebase audit grounded in deterministic scripts, fresh-context orthogonal lenses, verbatim disk anchors, and 3-verdict refutation.

## Core Invariants

- **Read-only boundary:** Edit zero repo source/test/config files; write run JSON only inside gitignored `.scratch/<run-id>/` (`git check-ignore -q .scratch`) or OS temp dir.
- **Base-ref policy & release status:** Read `AGENTS.md`, `TESTING.md`, and CI rules strictly from `merge-base` (`origin/<base>`), never PR `HEAD`. Read `release_status` (`pre-release` vs `released`; default `released`).
- **Premise check & calibration:** Verify PR comments, issues, or stale docs against live code (`premise_checks[]`). **`0` findings is a valid outcome**; omit ungrounded nits.
- **Worker caps & disk JSON:** Each specialist runs in a **fresh context window** (`<= 25–32K` active code tokens, `<= 10–15` turns, **1 lens / `<= 5` invariants**, **zero peer debate**), writing `schema_version: "1.0"` JSON to `.scratch/<run-id>/shards/<worker-id>.json` (zero prose summaries between workers).
- **Clean-reset sequential fallback:** Without parallel subagents (or `< 15K` LOC), run **one `(Slice, Lens)` or `Seam` per clean session reset** (never in-place compaction), saving each shard first.
- **`H1` authority & `UNVERIFIED_RUNTIME`:** Agents block, flag, refute with code, or escalate — never self-approving `T3`, breaking, or regulated merges. Live load, metastability, failover, assistive-tech a11y, or compliance claims take `verdict: "UNVERIFIED_RUNTIME"` (`final_severity: null`) plus an `H1` probe.

## Entry Modes & Scale Profiles

1. **PR / Diff Review (`T0–T4`):**
   ```bash
   node scripts/diff-intake-and-route.mjs --base origin/main --head HEAD --out-dir .scratch/<run-id> --policy-files AGENTS.md --format json
   ```
   Use `--pr-meta-file <json>` for PR metadata, `--redact-pr-metadata` before security scans, and `--purge-clone-hooks <clone-dir> --confirm-disposable-clone` only on a separate disposable clone. *(Fallback: `git show <merge-base>:AGENTS.md` + `git diff --name-status <merge-base>...HEAD`.)*
   - **`T0` docs-only fast-exit:** When `docs_only: true` with zero alerts, run registered base-ref doc checks (e.g., `npm run docs:check`), especially if `fenced_code_changed: true`. If green and `fenced_code_changed: false`, stop with `0` findings and skip `T2`/`T3` lenses.
   - **Exit `10` or `T3`:** Force `T3` security + orthogonal lenses in risk-sorted order (never alphabetical); load [references/risk-routing-t0-t4.md](references/risk-routing-t0-t4.md).

2. **Full-Codebase 4-Pass Audit (`Pass 0–3`):**
   ```bash
   node scripts/pass0-ledger.mjs --out-dir .scratch/<run-id> --format json
   ```
   *(Fallback: `git rev-parse HEAD HEAD^{tree}`, `git ls-files`, 90-day `git log --numstat`.)*
   - **`small` (`< 15K` LOC):** Clean-Reset Sequential across `T1` slices, seams, and journeys.
   - **`medium` (`15K–150K` LOC):** `3–6` parallel fresh-context read-only workers per wave.
   - **`large` (`> 150K` LOC):** Top `10–15%` churn×health `T1` slices + all `S1–S7` seams + `3–7` journeys; list unread units under `UNVERIFIED_SCOPE`.

## 4-Pass Execution & Optional Stack Slots

1. **Pass 0 (`V0` First):** Run repo typecheck, lint, boundary, DDL, API diff, and SAST gates before LLM passes (if `harness-gating` is installed, wrap with its `scripts/harness-gate.mjs` and its `scripts/floor-guard.mjs`; else use `bash -euo pipefail` + `executed_tests >= 1`). Record `v0_tool_runs[]`; omit raw SAST dumps.
2. **Pass 1A & 1B (2D + Journeys):** Dispatch 1 lens + `<= 1` optional `stack-*` slot per fresh worker. Check `.agents/skills/` and installed package docs first for 1st-party framework skills. When installed, load only the active slot of `stack-typescript`, `stack-python`, `stack-go`, `stack-postgres-data`, `stack-web-ui`, `stack-rust`, or `stack-c-cpp` (its `references/v0-toolchain.md` in Pass 0, its `references/review-footguns.md` in review slices); in a separate triggered slice, load `stack-postgres-data`'s `references/migrations-rls.md`, `stack-web-ui`'s `references/a11y-rendering.md`, `stack-rust`'s `references/unsafe-ffi-formal.md`, or `stack-c-cpp`'s `references/unsafe-ffi-formal.md`. Else derive checks from manifests.
3. **Pass 2 (`S1–S7` Seams):** Load *both sides* (`<= 25K` tokens/seam) via active def-use lookup; check downstream adapters and storage constraints before filing or dismissing.
4. **Pass 3 (Gate & 3-Verdict Refutation):** Spawn a fresh refuter with **only** `(claim_only_summary, anchors[], trigger_trace)` + raw files/callers/tests (never finder CoT), then run:
   ```bash
   node scripts/pass3-verify-gate.mjs --run-dir .scratch/<run-id> --mode codebase --merge-shards --format json
   ```
   *(Use `--mode pr` or `--mode untangle`. Exit `3` stale -> re-run; `5` bad anchor/verdict -> fix or drop; `6` incomplete `T1`/seam ledger, shallow/unaudited receipt, or `RESCUE_REQUIRED` deletion -> resolve first.)*

## Reference Routing (One per Fresh Context)

| Phase or Lens | Reference |
| :--- | :--- |
| PR `T0–T4`, risk order, `T0` doc checks, AI-PR, myths | [references/risk-routing-t0-t4.md](references/risk-routing-t0-t4.md) |
| Pass 1A 2D slices, Pass 1B `3–7` journeys, def-use | [references/pass1-2d-and-journeys.md](references/pass1-2d-and-journeys.md) |
| Pass 2 `7` seams (`S1–S7`, outbox `S4`, co-change `S7`) | [references/pass2-seven-seams.md](references/pass2-seven-seams.md) |
| `L1–L2` systems: boundaries, locks, idempotency, retries | [references/lens-l1-l2-systems.md](references/lens-l1-l2-systems.md) |
| `L3–L4` arch: bounded contexts, Hyrum, errors, premise | [references/lens-l3-l4-arch-design.md](references/lens-l3-l4-arch-design.md) |
| Security diff: ASVS v5.0 `V15`/`V17`, BOLA/RLS, crypto, RAG | [references/lens-security-diff.md](references/lens-security-diff.md) |
| Pass 3 SHA lock, 3-verdict, siblings, Parnas, `Law T4` | [references/pass3-refutation-and-preservation.md](references/pass3-refutation-and-preservation.md) |

## Evidence-First Output (`P11`)

1. **Header & Gate Counters:** Pinned `head_sha`, `head_tree_oid`, `release_status`, tier/profile, `V0` exits, and verbatim `deterministic_counters`.
2. **Confirmed (`CONFIRMED_EVIDENCE`, `P0` → `P3`):** Raw `file:start-end` anchor, invariant ID, trigger trace, and repro receipt **first**; concise explanation **second**.
3. **Dynamic Proof / Owner Check (`UNVERIFIED_RUNTIME`):** `final_severity: null`, static stop reason, and dynamic probe or `H1` sign-off.
4. **Scoped Sign-Off:** Verified `T1`/seam/journey totals, `UNVERIFIED_SCOPE` list, dismissal count, and `H1` merge-authority notice.

**Done when:** intake or Pass 0 pinned `HEAD`/`HEAD^{tree}`, clean `T0` fast-exited after green doc checks or `pass3-verify-gate.mjs` exited `0`, zero repo files changed, and output cites gate counters and `UNVERIFIED_SCOPE`.

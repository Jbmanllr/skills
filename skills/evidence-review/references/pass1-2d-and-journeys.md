# Pass 1: Bounded 2D Slices and Vertical Critical Journeys

Eliminate whole-repo skimming, passive context stuffing, and unfocused trajectory over-reading across full-codebase and service audits.

## 1. Scale Profiles and Pass-0 Cold-Start Calibration

Read `pass0-inventory.json#repo_stats` produced by `node scripts/pass0-ledger.mjs --out-dir .scratch/<run-id>`:

| `scale_profile` | In-Scope LOC | Dispatch Strategy | Coverage Requirement |
| :--- | :--- | :--- | :--- |
| **`small`** | `< 15,000` | Single-Agent Clean-Reset Sequential (default; avoids multi-agent token overhead on compact repos) | `100%` of `T1_HOTSPOT`, `SEAM_MANDATORY`, and `JOURNEY_MANDATORY` units; remaining `T2` slices inspected or explicitly itemized |
| **`medium`** | `15,000–150,000` | `3–6` parallel fresh-context read-only workers per wave (or Clean-Reset Sequential if subagents are unavailable) | `100%` of `T1_HOTSPOT`, all `S1–S7` seams, and `3–7` vertical journeys; unread `T3_COLD` units logged as `DEFERRED_COLD` |
| **`large`** | `> 150,000` | Two-stage hotspot funnel: top `10–15%` churn×health `T1_HOTSPOT` slices + all `S1–S7` seams + `5–7` vertical journeys | `100%` of selected `T1`, seams, and journeys; every unread `T2`/`T3` unit listed verbatim under `UNVERIFIED_SCOPE` |

- **Automatic Cold-Start Mode (`commit_count_analyzed < 50`):** When `cold_start_mode: true`, git churn history is too sparse to rank hotspots reliably. Rely on Pass 0's structural cold-start weights (trust-boundary ingress, cyclic cores, static import fan-in, and complexity deficit) rather than 90-day commit counts.

## 2. Pass 1A — Bounded 2D Specialists (`Slice × 1 Orthogonal Lens`)

Each Pass 1A worker owns **one** `slice_id` paired with **exactly one** procedural lens (`lens-l1-l2-systems.md`, `lens-l3-l4-arch-design.md`, or `lens-security-diff.md`) and at most **one** matching opt-in `stack-*` pack loading only its `references/review-footguns.md`.

Enforce these five operational caps on every worker:
1. **Active code ceiling (`<= 25–32K` tokens):** Never load a whole repository or dump an entire AST into one prompt. When a single file carries `oversized_subslice_required: true` (`> 32K` tokens), slice it by exported symbol or call-graph def-use subgraph rather than blind head/tail truncation.
2. **Exploration turn cap (`<= 10–15` turns):** Stop reading once the slice's invariants are resolved or traced to a concrete anchor; avoid wandering across unrelated helper files.
3. **Active def-use navigation over passive stuffing:** Start from the slice's entrypoints, state mutations, and trust boundaries, then follow concrete symbol definitions and call sites on demand.
4. **Selective `2×` order-shuffled independent draws:** Run two independent fresh-context passes with reversed file order *only* on `T1_HOTSPOT` security, billing, or concurrency slices (`order_shuffled_passes: 2`) to counter primacy/recency decay; aggregate findings on disk with zero inter-worker debate.
5. **Direct disk shard output (`schema_version: "1.0"`):** Write findings, premise checks, Parnas clean receipts, and `ledger_updates[]` atomically to `.scratch/<run-id>/shards/<worker-id>.json`. Never hand natural-language summaries between workers.

## 3. Pass 1B — `3–7` Vertical Critical Journeys

Horizontal layer slices miss cross-layer control-flow and contract breaks. Trace `3–7` highest-impact user or business journeys end-to-end across every boundary they cross:

```text
Client / UI -> Edge / AuthN-AuthZ -> API / Validation -> Domain Logic -> DB / DDL / Tx -> Queue / Outbox -> External API -> Telemetry
```

For each `JOURNEY_MANDATORY` unit (`vertical_journeys_suggested[]` plus any user-named critical path):
1. **Follow real execution edges:** Read each concrete hop in order (route handler -> middleware -> service -> repository/query -> background consumer), recording exact `file:start-end` anchors at every handoff.
2. **Verify context propagation:** Check tenant identity, authorization claims, idempotency keys, request deadlines/cancellation signals, and trace correlation headers (`traceparent` or structured request IDs) across every boundary.
3. **Inspect failure and retry branches:** At every external call or durable write along the journey, trace what happens on timeout, partial commit, process crash, and duplicate redelivery.
4. **Ground against runtime traces if present:** When OpenTelemetry span definitions, structured logs, or static taint paths exist in the repository, cross-check whether the live journey matches documented topology (`live code overrides stale diagrams`).
5. **Emit a journey receipt:** Record either grounded findings (`INSPECTED_FINDING`) or a Parnas Active Clean Receipt (`INSPECTED_CLEAN`) naming the exact end-to-end invariant and adversarial failure scenario checked.

## 4. Clean-Reset Sequential Fallback Protocol

When parallel subagents are unavailable (or `scale_profile === "small"`):
1. Read `pass0-inventory.json` and `coverage-ledger.json` to pick the next `UNASSIGNED` `T1` slice, journey, or seam.
2. Load only that unit's files and its single assigned lens reference (`<= 25–32K` tokens).
3. Write the worker shard JSON to `.scratch/<run-id>/shards/<unit-slug>.json` and update `coverage-ledger.json` status.
4. Start a **fresh clean session** (never rely on in-place compaction) before moving to the next `(Slice, Lens)` unit so prior reasoning cannot bias subsequent inspections.

**Done when:** Every `T1_HOTSPOT` slice and every `JOURNEY_MANDATORY` unit has a persisted disk shard with verbatim `file:start-end` anchors (either findings or Parnas active clean receipts) locked to `head_sha` and `head_tree_oid`.

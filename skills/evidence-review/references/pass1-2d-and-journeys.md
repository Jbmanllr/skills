# Pass 1: Bounded 2D Slices and Vertical Critical Journeys

Eliminate whole-repo skimming, passive context stuffing, and unfocused trajectory over-reading across full-codebase and service audits.

## 1. Scale Profiles, Pinned Provenance, and Cold-Start Calibration

Resolve the bundled helper from the installed skill directory (`<skill-dir>`) with explicit `--repo <target-repo>` and `<abs-out-dir>`:

```bash
node <skill-dir>/scripts/pass0-ledger.mjs --repo <target-repo> --out-dir <abs-out-dir> --format json
```

Pass 0 enumerates and reads blobs strictly from the pinned Git commit tree (`HEAD^{tree}` or `--head-sha`) via `git ls-tree` and `git cat-file --batch`, never uncommitted working-tree files, and confines in-repo `--out-dir` strictly to gitignored paths (never overwriting tracked files). Symlinks (`120000`) and submodules (`160000`) are explicitly classified as `OUT_OF_SCOPE` (`SYMLINK`, `GITLINK_SUBMODULE`). Pass 0 records `policy_source` (`ref`, `sha`, `merge_base_sha`, `path`, `basis` — pinning `origin/<base>` when `--base` is supplied, and auto-propagating `intake-route.json`'s base-pinned policy provenance when present in `--out-dir` or passed via `--intake`), guarantees at least one mandatory `T1_HOTSPOT` unit on any non-empty in-scope repo, persists bilateral `side_a`/`side_b`/`entry_point` scope on seam/journey/specialist units for Pass 3 binding, and emits `specialist:ABI-FFI-01` (`SPECIALIST_MANDATORY`) only when native headers or FFI-capable source files trigger it (never prose docs).

Scale profile and numeric caps (`15K`/`150K` LOC, top `25%`/`15%`, `< 50` commits, `90` days, `>= 5` co-changes / `0.35`, `3–6` workers, `25–32K` tokens, `10–15` turns, `3–7` journeys) are **local operational heuristics** (not universal empirical breakpoints), computed **before** hotspot ranking (`pass0-inventory.json#repo_stats`):

| `scale_profile` | In-Scope LOC | Dispatch Strategy | Coverage Requirement |
| :--- | :--- | :--- | :--- |
| **`small`** | `< 15,000` | Single-Agent Clean-Reset Sequential (default on compact repos) | `100%` of `T1_HOTSPOT` (top `25%` + mandatory exceptions), `SEAM_MANDATORY`, `SPECIALIST_MANDATORY`, and `JOURNEY_MANDATORY` units; remaining `T2_ACTIVE` slices inspected or explicitly itemized |
| **`medium`** | `15,000–150,000` | `3–6` parallel fresh-context read-only workers per wave (or Clean-Reset Sequential if subagents are unavailable) | `100%` of `T1_HOTSPOT` (top `25%` + mandatory exceptions), all active seams/specialists, and verified critical journeys; unread `T3_COLD` units logged as `DEFERRED_COLD` |
| **`large`** | `> 150,000` | Two-stage hotspot funnel: top `15%` churn×health `T1_HOTSPOT` slices (plus mandatory trust-boundary, cyclic-core, and ABI/FFI exceptions) + active seams/specialists + critical journeys | `100%` of selected `T1_HOTSPOT`, mandatory seams, specialists, and journeys; every unread `T2_ACTIVE`/`T3_COLD` unit listed verbatim under `UNVERIFIED_SCOPE` |

- **Window-Bounded Cold-Start Mode (`commit_count_analyzed < 50`, local heuristic):** `cold_start_mode` counts non-merge, non-ignored commits touching `>= 1` in-scope file inside `--churn-days` (`commit_count_analyzed`), not lifetime repo history (`total_repo_commits`) or lockfile/merge noise, so dormant repos automatically fall back to structural weights.
- **Candidate Seams & Import Graph Coverage:** Path-based seams (partitioned against `maxSliceTokens`) and `vertical_journeys_suggested[]` are **candidates**, not exhaustive product inventories; reconcile them with owner-named critical paths (libraries without recognized HTTP/CLI entrypoints may legitimately record `0` suggested journeys with reason). Built-in static import resolution covers JS/TS, Python (including relative imports), and Rust (`mod` + `use crate::`/`super::`/`self::`); for languages without a built-in extractor (e.g., Go, C/C++), `S7_invisible_cochange` marks `static_import_edge: "unknown"` unless `--import-graph <json>` is supplied — verify both sides before claiming hidden coupling.

## 2. Pass 1A — Bounded 2D Specialists (`Slice × 1 Orthogonal Lens`)

Each Pass 1A worker owns **one** `slice_id` paired with **exactly one** procedural lens (`lens-l1-l2-systems.md`, `lens-l3-l4-arch-design.md`, or `lens-security-diff.md`) and at most **one** matching opt-in `stack-*` pack loading only its `references/review-footguns.md`, returning receipts to the coordinator.

Enforce five operational caps on every worker:
1. **Active code ceiling (`<= 25–32K` tokens):** Never load a whole repository or dump an entire AST into one prompt. When a single file carries `oversized_subslice_required: true` (`> 32K` tokens), slice it by exported symbol or call-graph def-use subgraph rather than blind head/tail truncation.
2. **Exploration turn cap (`<= 10–15` turns):** Stop reading once the slice's invariants are resolved or traced to a contiguous verbatim anchor.
3. **Active def-use navigation over passive stuffing:** Start from the slice's entrypoints, state mutations, and trust boundaries, then follow concrete symbol definitions and call sites on demand.
4. **Selective `2×` order-shuffled independent draws:** Run two independent fresh-context passes with reversed file order *only* on `T1_HOTSPOT` security, billing, or concurrency slices (`order_shuffled_passes: 2`); merge findings on disk with zero inter-worker debate.
5. **Worker-namespaced disk shards (`schema_version: "1.0"`):** Prefix local finding/receipt IDs by worker (e.g., `w-01:F-01`, or pass `--namespace-shard-ids` at merge time) so independent workers never collide on `F-01`. Write shards atomically to `<abs-out-dir>/shards/<worker-id>.json`; Pass 3 unions `ledger_updates[]` across lenses per unit.

## 3. Pass 1B — Vertical Critical Journeys

Horizontal layer slices miss cross-layer control-flow and contract breaks. Reconcile `vertical_journeys_suggested[]` with user/owner-named critical flows (typically `3–7` journeys for services, or explicitly `0` with reason for pure libraries) and trace each end-to-end across every boundary it crosses:

```text
Client / UI -> Edge / AuthN-AuthZ -> API / Validation -> Domain Logic -> DB / DDL / Tx -> Queue / Outbox -> External API -> Telemetry
```

For each `JOURNEY_MANDATORY` unit:
1. **Follow real execution edges:** Read each concrete hop in order (route handler -> middleware -> service -> repository/query -> background consumer), recording contiguous verbatim `file:start-end` anchors at every handoff.
2. **Verify context propagation:** Check verified tenant identity, authorization claims, idempotency keys, propagated deadlines/cancellation signals, and trace correlation headers (`traceparent` or structured request IDs) across every boundary.
3. **Inspect failure and retry branches:** At every external call or durable write along the journey, trace timeout, partial commit, process crash before/after remote effect, unknown remote outcome reconciliation, and duplicate redelivery.
4. **Ground against runtime traces if present:** Cross-check live spans/logs against documented topology (`live code overrides stale diagrams`).
5. **Emit a journey receipt:** Record either grounded findings (`INSPECTED_FINDING`) or an active clean receipt (adapted from Parnas & Weiss, 1985; `INSPECTED_CLEAN`) bound 1-to-1 to the journey unit and its `entry_point`/hops.

## 4. Clean-Reset Sequential and Single-Context Fallbacks

- **Clean-Reset Sequential (subagents unavailable or `scale_profile === "small"`):**
  1. Read `pass0-inventory.json` and `coverage-ledger.json` to pick the next `UNASSIGNED` `T1_HOTSPOT`, seam, specialist, or journey.
  2. Load only that unit's files and its single assigned lens (`<= 25–32K` tokens).
  3. Write `<abs-out-dir>/shards/<unit-slug>.json` atomically.
  4. Start a **fresh clean session** (never in-place compaction) before moving to the next unit.
- **Single-Context Host Fallback (host cannot spawn subagents or reset context):** Persist each unit's shard to disk in sequence, then emit an explicit **manual completion receipt** marked `PENDING_INDEPENDENT_REVIEW` disclosing `(a)` single-context execution (reduced independence), `(b)` any unexecuted automated gate, and `(c)` which high-risk units require an independent second reader (`H1` decision).

**Done when:** Every `T1_HOTSPOT`, `SEAM_MANDATORY`, `SPECIALIST_MANDATORY`, and `JOURNEY_MANDATORY` unit has a persisted disk shard with contiguous verbatim anchors bound 1-to-1 to its unit and locked to `head_sha` and `head_tree_oid`.

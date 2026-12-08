# Pass 3: Deterministic Gate, 3-Verdict Refutation, and Deletion Preservation

Pass 3 is the final verification firewall. It enforces immutable revision parity, contiguous verbatim disk grounding, collision-safe shard merging, fresh-context claim-only 3-verdict refutation, 1-to-1 unit/path binding, Parnas clean-receipt audits, hard coverage-ledger and PR-tier completeness, and **`Law T4` Independent Deletion Preservation Review** (canonically owned by `evidence-review`).

## 1. Anti-TOCTOU Lock, Pre-Refutation Merge, and Machine-Consumable Gate

Resolve the bundled helper from the installed skill directory (`<skill-dir>`) with explicit `--repo` and gitignored/temp `<abs-out-dir>`:

```bash
# Step A (when workers wrote shards/*.json): merge deterministically BEFORE Pass 3 refutation
node <skill-dir>/scripts/pass3-verify-gate.mjs --run-dir <abs-out-dir> --repo <target-repo> --merge-shards --merge-only --namespace-shard-ids --format json

# Step B (after fresh-context refuter writes refutation-report.json): run final Pass 3 gate
node <skill-dir>/scripts/pass3-verify-gate.mjs --run-dir <abs-out-dir> --repo <target-repo> --mode codebase --format json
```

- Use `--mode pr` for PR diff reviews (requires `intake-route.json`; enforces changed-file coverage including large test-only `T3` PRs and logs omitted paths in `unverified_scope_manifest`) or `--mode untangle --base <ref> --expected-delete-sha <step3_delete_sha>` for refactor handoffs (`--base` or pinned `merge_base_sha` is **mandatory** in `untangle` mode — missing baseline fails closed `exit 2`; snapshot-only runs without a base emit `preservation_status: "NOT_EVALUATED"` and `preservation_passed: null`).
- **Stale receipt invalidation:** On every non-`--merge-only` invocation, any pre-existing `pass3-gate-receipt.json` is removed before validation and re-written **only** on `exit 0` so downstream consumers can never read a stale `PASS` receipt after a failing retry.
- *(Standalone / single-context fallback without Node: verify `git rev-parse HEAD HEAD^{tree}` matches every artifact, check exact contiguous lines via `git show <sha>:<path>`, audit deletions via `git diff --no-ext-diff --no-textconv --diff-filter=DMR -M -U0 <base>...<head>`, and emit a minimal partial-review receipt carrying `status: "PENDING_INDEPENDENT_REVIEW"`, `head_sha`, `head_tree_oid`, `release_status`, `policy_source` (`origin/<base>`), unrun gates, and `UNVERIFIED_SCOPE`.)*

| Exit Code | Meaning | Required Action |
| :---: | :--- | :--- |
| **`0`** | `PASS` — **Review-protocol closure** (SHA/tree match, exact-span blob anchors, complete required units/bilateral receipts, deletions reconciled). **Does NOT auto-approve merge:** can coexist with confirmed `P0`/`P1` defects (`blocking_findings_count > 0`) or open `unverified_runtime_probes[]`. | Render evidence-first report from `pass3-gate-receipt.json`; merge/launch owners (`H1`) evaluate `blocking_findings_count`, `unverified_runtime_probes[]`, `non_functional_gates_status`, and `UNVERIFIED_SCOPE`. |
| **`2`** | Invalid CLI arguments, unignored in-repo `--run-dir`, missing `--base`/`merge_base_sha` in `untangle` mode, missing/malformed mode-required schema, missing shard IDs, or conflicting `run_id` across artifacts | Fix missing baseline/artifact, shard IDs, or schema |
| **`3`** | `STALE_REVIEW` — `HEAD`, `HEAD^{tree}`, or `--expected-delete-sha` drifted after review started | Discard stale verdicts and re-run against current `HEAD` |
| **`5`** | Non-blob (dir/symlink), empty, inflated-span, or altered-indentation anchor; invalid `confirmed_siblings[]` anchor; shard ID collision (never writes partial merge); invalid `premise_checks[].status`, finding fields, PR diff causality, or 3-verdict / sibling-sweep field | Correct exact-span anchors from committed blobs, namespace worker IDs via `--merge-only`, or fix verdict fields |
| **`6`** | Incomplete `T3` PR / large test PR coverage, uninspected mandatory unit (`T1_HOTSPOT`, `SEAM_MANDATORY`, `SPECIALIST_MANDATORY`, `JOURNEY_MANDATORY`), missing bilateral seam/specialist side anchor, `REFUTED_EVIDENCE`-only unit lacking a clean receipt, ledger `tier` tampering vs `pass0-inventory.json`, cross-unit receipt reuse, shallow/unaudited receipt, or undeclared/`RESCUE_REQUIRED`/absent-`QUARANTINE_TIER2` deletion | Complete missing bilateral inspection with 1-to-1 bound receipt, audit sampled receipts, or restore/retain deletions |

## 2. Fresh-Context Claim-Only 3-Verdict Refutation (`max 1` Round)

Spawn an isolated **fresh-context verifier** (or clean-reset sequential pass; if host lacks context reset, record single-context limitation in manual receipt) for all candidate findings:
- **Strict input firewall:** Pass **ONLY** `(a)` each candidate's neutral `claim_only_summary` (`>= 10` chars), `invariant_id`, contiguous `anchors[]`, and structured `trigger_trace` and `(b)` raw referenced source files, upstream callers, middleware, and tests. **NEVER pass finder chain-of-thought.**
- **PR diff causality (`--mode pr`):** Every `CONFIRMED_EVIDENCE` finding in PR mode must anchor in at least one changed file from `intake-route.json` or provide a substantive `causal_link_to_diff` explaining how the diff triggers the defect.
- **Three mandatory typed verdicts** written to `refutation-report.json`:
  1. **`CONFIRMED_EVIDENCE`:** Verifier cites confirming raw disk `verifier_anchors[]` (and executes a counterfactual repro inside an isolated sandbox when feasible — if `harness-gating` is installed, invoke its `scripts/harness-gate.mjs`; otherwise run a bounded command with explicit exit/test-count capture). **Only this verdict may carry `final_severity` in `P0–P3`.**
  2. **`REFUTED_EVIDENCE`:** Verifier cites neutralizing live code (proved atomic protocol, upstream verified auth guard, parameterized query, unreachable branch). Sets `final_severity: null`, populates non-empty `neutralizing_evidence`, and logs a matching `dismissal_audit_trail[]` entry.
  3. **`UNVERIFIED_RUNTIME`:** Static inspection cannot prove or refute live runtime, external provider, DI, load, or assistive-tech behavior. Sets **`final_severity: null`**, populates `unverified_runtime_reason`, `recommended_dynamic_probe`, `expected_outcome`, and explicit boolean **`blocking`** (`true` for merge-blocking runtime unknowns; `false` for advisory probes), emitting an item in `unverified_runtime_probes[]` for `H1` / `ops-readiness` PRR resolution.
- **Calibrated FP operating target (not a guarantee):** Separating `UNVERIFIED_RUNTIME` supports a **local operating target** of `< 10%` effective false positives (modeled on Tricorder's static-analysis admission criterion), which must be measured over an explicit denominator of independently author-adjudicated displayed reports with sampled misses tracked separately — never claimed automatically from 3-verdict counts alone.
- **Zero-candidate runs:** When `findings[]` is empty, Pass 3 persists a minimal `refutation-report.json` with `refuter_context_isolated: null` and `refutation_mode: "no_candidates"` (never claiming an isolated refuter ran when none participated).

## 3. Bounded Depth-1 Sibling Sweep (`max 5` Siblings)

On every `CONFIRMED_EVIDENCE` `P0` or `P1` defect, run **at most 1 bounded depth-1 sibling sweep (`depth <= 1`, `confirmed_siblings.length <= 5`, local heuristic caps)** across 6 structural axes (peer fields/endpoints, parallel branches, upstream callers/pools, adjacent layers, related authz/idempotency claims, allowlists/exclusions) without recursing past depth `1`. Every entry in `confirmed_siblings[]` must carry a verified exact-span anchor.

## 4. Active Clean Receipts, 1-to-1 Bilateral Binding, and Trusted Strata

Every `INSPECTED_CLEAN` unit (and every clean required PR file, plus any unit whose findings were all `REFUTED_EVIDENCE`) MUST record a substantive `clean_receipts[]` entry bound **1-to-1** to its declared `unit_id` and target scope (adapted from Parnas & Weiss, 1985; reusing one `receipt_id` across two units exits `6`):
- Exact-span contiguous indentation-preserving `guard_anchor` verified against a regular committed Git blob (`100644`/`100755`, >= 1 non-empty line); bilateral `SEAM_MANDATORY` and two-sided `SPECIALIST_MANDATORY` units MUST carry verified anchors on **both** Side A and Side B (`guard_anchor` + `secondary_guard_anchor` or `bilateral_anchors[]`, or two receipts).
- Concrete `adversarial_scenario_checked` and substantive `why_guard_holds` (bare `"LGTM"` / `"ok"` / `< 10` chars exits `6`).
- `pass3-verify-gate.mjs` derives spot-audit strata from the **trusted ledger / `intake-route.json`** (ignoring spoofed worker `tier` or `security_or_concurrency` flags and verifying `unit.tier` against `pass0-inventory.json`), selecting **`100%` of security/concurrency/ABI-FFI `T1`, `SEAM` (`S2`/`S4`/`S5`), and security `JOURNEY` receipts plus `sample-rate` (local default `20%`) of remaining mandatory receipts** for fresh verification (`spot_audit_status: "VALID"`).

## 5. `Law T4`: Independent Deletion Preservation Review (Canonical Owner)

Applies to all non-`T0` diffs (`fast_exit_eligible: false`) deleting files, guards, exported symbols, branches, error handlers, or tests (including `proof-pruning` and `untangle-evolve` handoffs) — the editing agent never self-approves deletions:
1. `pass3-verify-gate.mjs` reconciles pinned `git diff --diff-filter=D` and `--diff-filter=MR -M` (disabling ext-diff/`textconv`, using a strict hunk-counter parser and code-only declaration extraction across JS/TS, Python, Go, and Rust) against `refutation-report.json#deletion_preservation_audit[]`. Treat Git diff extraction as a **mechanical lower bound**: manually review internal guards, branches, error handlers, and languages outside the built-in extractors. Whole-file deletions require file-level entries (a `file::sym` entry never covers a deleted file).
2. Watch for **lookalike boundary contracts** (e.g., zero-decimal JPY rounding tests resembling USD tests) and silently dropped error/auth guards (`git blame` against `merge-base`).
3. Record every audited deletion with one of three verdicts:
   - `SAFE_DELETE` — requires substantive `preservation_evidence` citing the surviving replacement contract/test or proving obsolescence (shallow evidence fails `exit 6`).
   - `QUARANTINE_TIER2` — unproven runtime silence on a `released` or consumer-facing exported/DI/webhook surface; the surface MUST **remain retained in `HEAD`** (deprecated + instrumented with expiry; an already-deleted `QUARANTINE_TIER2` target fails closed `exit 6`). Consult `untangle-evolve`'s `references/chesterton-two-tier-deletion.md` if installed.
   - `RESCUE_REQUIRED` — live invariant lost with no replacement (**mechanically blocks via `exit 6`** until restored).

## 6. Canonical JSON Schemas & Handoff Contract (`pass3-gate-receipt.json`)

**Minimal worker shard (`<out-dir>/shards/<worker-id>.json`, `schema_version: "1.0"`):**
```json
{
  "schema_version": "1.0", "run_id": "<id>", "worker_id": "w-01",
  "head_sha": "<40-hex>", "head_tree_oid": "<40-hex>",
  "v0_tool_runs": [{ "tool": "npm test", "kind": "test", "exit_code": 0, "executed_tests": 12, "head_sha": "<40-hex>" }],
  "premise_checks": [{ "premise_id": "PM-1", "status": "CONFIRMED", "live_code_anchor": { "path": "src/a.ts", "start_line": 1, "end_line": 1, "verbatim_lines": ["export function f() {}"] } }],
  "findings": [{ "finding_id": "F-1", "unit_id": "file:src/a.ts", "invariant_id": "S4-IDEMPOTENCY", "claim_only_summary": "Neutral >=10-char claim.", "trigger_trace": { "precondition": "Retry after timeout", "observable_failure": "Duplicate charge" }, "anchors": [{ "path": "src/a.ts", "start_line": 2, "end_line": 2, "verbatim_lines": ["  charge();"] }] }],
  "clean_receipts": [{ "receipt_id": "CR-1", "unit_id": "seam:SEAM-S2-01", "guard_anchor": { "path": "src/auth.ts", "start_line": 1, "end_line": 1, "verbatim_lines": ["checkAuth();"] }, "secondary_guard_anchor": { "path": "db/rls.sql", "start_line": 1, "end_line": 1, "verbatim_lines": ["ENABLE ROW LEVEL SECURITY;"] }, "adversarial_scenario_checked": "Cross-tenant read attempt", "why_guard_holds": "Auth checks signed tenant and RLS enforces tenant_id match.", "spot_audit_status": "VALID" }],
  "ledger_updates": [{ "unit_id": "seam:SEAM-S2-01", "status": "INSPECTED_CLEAN", "clean_receipt_ids": ["CR-1"] }]
}
```
*(Map `harness-gating` or `slot_schema: v1` stack receipts into `v0_tool_runs[]`; test runners MUST record `executed_tests >= 1`, whereas pure static linters/typecheckers record `kind: "lint"|"typecheck"` and `exit_code: 0`. All-`NOT_APPLICABLE` yields `NOT_RECORDED`.)*

**`refutation-report.json`:** `verdicts[]` (`finding_id`, `verdict`, `final_severity`, `verifier_anchors[]`, plus `neutralizing_evidence` + `dismissal_audit_trail[].{finding_id, refutation_reason}` for `REFUTED_EVIDENCE`, or `unverified_runtime_reason`, `recommended_dynamic_probe`, `expected_outcome`, `blocking: true|false` for `UNVERIFIED_RUNTIME`) and `deletion_preservation_audit[].{deleted_item, path, verdict, preservation_evidence}`.

**Canonical `pass3-gate-receipt.json` (shared with `untangle-evolve` & `ops-readiness`):** persisted atomically on `exit 0` with `artifact_type: "pass3-gate-receipt"`, `mode` (`"pr"|"codebase"|"untangle"`), `head_sha`, `head_tree_oid`, `base_sha`, `merge_base_sha`, `release_status`, `policy_source` (`origin/<base>` authority), `unverified_scope_manifest[]`, `preservation_passed`, `preservation_status` (`PASSED|FAILED|NOT_EVALUATED|NOT_APPLICABLE_T0`), `migration_completeness_passed` (`boolean` in `untangle` mode), `blocking_findings_count`, `findings[]`, `unverified_runtime_probes[]` (each with explicit boolean `blocking`, `owner_required`, `head_sha`, `expected_outcome`), `non_functional_gates_status` (`PASSED|FAILED|NOT_RECORDED`), `non_functional_gates_passed` (`true|false|null`), `deterministic_counters`, and `summary`.

**Done when:** `pass3-verify-gate.mjs` exits `0` (persisting `pass3-gate-receipt.json`, `refutation-report.json`, and updated `coverage-ledger.json`), `preservation_passed: true` when diff-compared, every required unit has a 1-to-1 bilateral receipt, and `blocking_findings_count`, `unverified_runtime_probes[]`, and `unverified_scope_manifest[]` are surfaced to `H1` and downstream consumers.

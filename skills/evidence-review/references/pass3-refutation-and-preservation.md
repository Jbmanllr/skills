# Pass 3: Deterministic Gate, 3-Verdict Refutation, and Deletion Preservation

Pass 3 is the final verification firewall. It enforces immutable revision parity, contiguous verbatim disk grounding, collision-safe shard merging, fresh-context claim-only 3-verdict refutation, 1-to-1 unit/path binding, Parnas clean-receipt audits, hard coverage-ledger and PR-tier completeness, and **`Law T4` Independent Deletion Preservation Review** (canonically owned by `evidence-review`).

## 1. Anti-TOCTOU Lock, Protocol Closure, and Machine-Consumable Gate

Resolve the bundled helper from the installed skill directory (`<skill-dir>`) and pass explicit `--repo` and `<abs-out-dir>`:

```bash
node <skill-dir>/scripts/pass3-verify-gate.mjs --run-dir <abs-out-dir> --repo <target-repo> --mode codebase --merge-shards --format json
```

- Use `--mode pr` for PR diff reviews (requires `intake-route.json`; blocks zero-coverage `T3` `PASS` with `exit 6`) or `--mode untangle --expected-delete-sha <step3_delete_sha>` for refactor handoffs.
- Pass `--namespace-shard-ids` when merging raw shards whose workers used identical local IDs (`F-01`); without it, conflicting content under the same ID fails closed (`exit 5`) rather than silently dropping findings.
- *(Standalone fallback without Node: verify `git rev-parse HEAD HEAD^{tree}` matches every artifact, check contiguous exact lines via `git show <sha>:<path>`, reconcile deletions via `git diff --diff-filter=D <base> <head>`, and emit an explicit manual completion receipt noting any unrun automated gate.)*

| Exit Code | Meaning | Required Action |
| :---: | :--- | :--- |
| **`0`** | `PASS` — **Review-protocol closure** (SHA/tree match, contiguous anchors, complete required units/receipts, deletions reconciled). **Does NOT auto-approve merge:** can coexist with confirmed `P0`/`P1` defects (`blocking_findings_count > 0`) or open `unverified_runtime_probes[]`. | Render evidence-first report from `pass3-gate-receipt.json`; merge/launch owners (`H1`) evaluate `blocking_findings_count`, `unverified_runtime_probes[]`, `non_functional_gates_status`, and `UNVERIFIED_SCOPE`. |
| **`2`** | Invalid CLI arguments or missing/malformed mode-required schema (`intake-route.json` in `pr` mode, `coverage-ledger.json#units[]` in `codebase`/`untangle`, mixed shard `run_id`) | Fix missing artifact or malformed schema |
| **`3`** | `STALE_REVIEW` — `HEAD`, `HEAD^{tree}`, or `--expected-delete-sha` drifted after review started | Discard stale verdicts and re-run against current `HEAD` |
| **`5`** | Non-contiguous or altered-indentation anchor, shard ID collision, missing finding fields/PR diff causality, or invalid 3-verdict / sibling-sweep field | Correct anchor from raw committed blob, namespace worker IDs, or fix verdict fields |
| **`6`** | Zero-coverage `T3` PR, uninspected mandatory unit (`T1_HOTSPOT`, `SEAM_MANDATORY`, `SPECIALIST_MANDATORY`, `JOURNEY_MANDATORY`), cross-unit receipt reuse, shallow/unaudited clean receipt, or undeclared/`RESCUE_REQUIRED`/shallow-`SAFE_DELETE` deletion | Complete missing inspection with 1-to-1 bound receipt, audit sampled receipts, or restore/document deletions |

## 2. Fresh-Context Claim-Only 3-Verdict Refutation (`max 1` Round)

Spawn an isolated **fresh-context verifier** (or clean-reset sequential pass; if host lacks context reset, record single-context limitation in manual receipt) for all candidate findings:
- **Strict input firewall:** Pass **ONLY** `(a)` each candidate's neutral `claim_only_summary` (`>= 10` chars), `invariant_id`, contiguous `anchors[]`, and structured `trigger_trace` and `(b)` raw referenced source files, upstream callers, middleware, and tests. **NEVER pass finder chain-of-thought.**
- **PR diff causality (`--mode pr`):** Every `CONFIRMED_EVIDENCE` finding in PR mode must anchor in at least one changed file from `intake-route.json` or provide a substantive `causal_link_to_diff` explaining how the diff triggers the defect.
- **Three mandatory typed verdicts** written to `refutation-report.json`:
  1. **`CONFIRMED_EVIDENCE`:** Verifier cites confirming raw disk `verifier_anchors[]` (and executes a counterfactual repro inside an isolated sandbox when feasible — if `harness-gating` is installed, invoke its `scripts/harness-gate.mjs`; otherwise run a bounded command with explicit exit/test-count capture). **Only this verdict may carry `final_severity` in `P0–P3`.**
  2. **`REFUTED_EVIDENCE`:** Verifier cites neutralizing live code (proved atomic protocol, upstream verified auth guard, parameterized query, unreachable branch). Sets `final_severity: null`, populates non-empty `neutralizing_evidence`, and logs a matching `dismissal_audit_trail[]` entry.
  3. **`UNVERIFIED_RUNTIME`:** Static inspection cannot prove or refute live runtime, external provider, DI, load, or assistive-tech behavior. Sets **`final_severity: null`**, populates `unverified_runtime_reason` and `recommended_dynamic_probe`, and emits an item in `unverified_runtime_probes[]` for `H1` / `ops-readiness` PRR resolution.
- **Calibrated FP operating target (not a guarantee):** Separating `UNVERIFIED_RUNTIME` supports a **local operating target** of `< 10%` effective false positives (modeled on Tricorder's static-analysis admission criterion), which must be measured over an explicit denominator of independently author-adjudicated displayed reports with sampled misses tracked separately — never claimed automatically from 3-verdict counts alone.

## 3. Bounded Depth-1 Sibling Sweep (`max 5` Siblings)

On every `CONFIRMED_EVIDENCE` `P0` or `P1` defect, run **at most 1 bounded depth-1 sibling sweep (`depth <= 1`, `confirmed_siblings.length <= 5`)** across 6 structural axes (peer fields/endpoints, parallel branches, upstream callers/pools, adjacent layers, related authz/idempotency claims, allowlists/exclusions) without recursing past depth `1`.

## 4. Parnas Active Clean Receipts, 1-to-1 Binding, and Trusted Strata

Every `INSPECTED_CLEAN` unit (and every clean required PR file) MUST record a substantive `clean_receipts[]` entry bound **1-to-1** to its declared `unit_id` and `guard_anchor.path` (a receipt anchored in File A can never credit File B; reusing one `receipt_id` across two units exits `6`):
- Contiguous exact-indentation `guard_anchor` verified against the pinned Git blob.
- Concrete `adversarial_scenario_checked` and substantive `why_guard_holds` (bare `"LGTM"` / `"ok"` / `< 10` chars exits `6`).
- `pass3-verify-gate.mjs` derives spot-audit strata from the **trusted ledger / `intake-route.json`** (ignoring spoofed worker `tier` or `security_or_concurrency` flags), selecting **`100%` of high-priority security/concurrency/ABI-FFI receipts plus `sample-rate` (`15–25%`) of remaining `T1` receipts** for fresh verification (`spot_audit_status: "VALID"`).

## 5. `Law T4`: Independent Deletion Preservation Review (Canonical Owner)

Applies to all non-`T0` diffs (`fast_exit_eligible: false`) deleting files, guards, exported symbols, branches, error handlers, or tests (including `proof-pruning` and `untangle-evolve` handoffs) — the editing agent never self-approves deletions:
1. `pass3-verify-gate.mjs` reconciles pinned `git diff` deleted files and removed exported symbols/tests against `refutation-report.json#deletion_preservation_audit[]`; any undeclared deletion fails closed (`exit 6`, `preservation_passed: false`).
2. Watch for **lookalike boundary contracts** (e.g., zero-decimal JPY rounding tests resembling USD tests) and silently dropped error/auth guards (`git blame` against `merge-base`).
3. Record every audited deletion with one of three verdicts:
   - `SAFE_DELETE` — requires substantive `preservation_evidence` citing the surviving replacement contract/test or proving obsolescence (shallow evidence fails `exit 6`).
   - `QUARANTINE_TIER2` — unproven runtime silence on a `released` or consumer-facing exported/DI/webhook surface; deprecate and instrument with expiry rather than hard-deleting (consult `untangle-evolve`'s `references/chesterton-two-tier-deletion.md` if installed). In `pre-release` repos, verify whether promised consumers exist before prescribing quarantine over owner-approved in-place replacement.
   - `RESCUE_REQUIRED` — live invariant lost with no replacement (**mechanically blocks via `exit 6`** until restored).

## 6. Machine-Consumable Handoff Receipt (`pass3-gate-receipt.json`)

Every run atomically persists `<abs-out-dir>/pass3-gate-receipt.json` (and persists a minimal `refutation-report.json` even on zero-candidate clean `PASS`):
- **To `untangle-evolve`:** consume `head_sha`, `head_tree_oid`, `reviewed_sha`, `status`, `preservation_passed`, `blocking_findings_count`, `unverified_runtime_probes[]`, `non_functional_gates_status` (`PASSED` | `FAILED` | `NOT_RECORDED`), `non_functional_gates_passed` (`true` | `false` | `null`), and `summary`.
- **To `ops-readiness` PRR/ORR:** pass `head_sha`, `head_tree_oid`, `release_status` + `policy_source`, confirmed findings by severity, `UNVERIFIED_SCOPE`, and `unverified_runtime_probes[]` (`finding_id`, `reason`, `recommended_dynamic_probe`, `anchors`, `owner_required: "H1"`).

**Done when:** `pass3-verify-gate.mjs` exits `0` (persisting `pass3-gate-receipt.json`, `refutation-report.json`, and updated `coverage-ledger.json`), `preservation_passed: true`, every required unit has a 1-to-1 bound receipt, and `blocking_findings_count` + `unverified_runtime_probes[]` are surfaced to `H1` and downstream consumers.

# Pass 3: Deterministic Gate, 3-Verdict Refutation, and Deletion Preservation

Pass 3 is the final verification firewall. It enforces immutable revision parity, verbatim disk grounding, fresh-context claim-only 3-verdict refutation, Parnas clean-receipt audits, hard coverage-ledger closure, and **`Law T4` Independent Deletion Preservation Review** (canonically owned by `evidence-review`).

## 1. Anti-TOCTOU Lock and `0`-Token Disk Gate

Merge worker shards and verify structural integrity deterministically before accepting any result:

```bash
node scripts/pass3-verify-gate.mjs --run-dir .scratch/<run-id> --mode codebase --merge-shards --format json
```

*(Use `--mode pr` for PR diff reviews or `--mode untangle` for refactor verification; standalone fallback without Node: verify `git rev-parse HEAD HEAD^{tree}` matches every artifact, check every cited line range with `git show <sha>:<path>`, and audit `coverage-ledger.json` manually.)*

| Exit Code | Meaning | Required Action |
| :---: | :--- | :--- |
| **`0`** | `PASS` — SHA/tree match, all anchors verbatim, all 3-verdict & ledger invariants green | Render evidence-first report using gate-written `deterministic_counters` |
| **`3`** | `STALE_REVIEW` — `HEAD` or `HEAD^{tree}` drifted after review started | Discard stale verdicts and re-run against current `HEAD` |
| **`5`** | Hallucinated file/line/snippet anchor OR invalid 3-verdict / sibling-sweep field | Correct anchor from raw disk or fix malformed verdict fields |
| **`6`** | Uninspected `T1`/seam/journey unit, shallow/unaudited clean receipt, or `RESCUE_REQUIRED` deletion | Complete missing inspection, replace shallow receipt, audit sampled receipts, or restore rescued contract |

## 2. Fresh-Context Claim-Only 3-Verdict Refutation (`max 1` Round)

Spawn an isolated **fresh-context verifier** (or clean-reset sequential pass) for all candidate findings.
- **Strict input firewall:** Pass **ONLY** `(a)` each candidate's neutral `claim_only_summary`, `anchors[]`, and `trigger_trace` and `(b)` raw referenced source files, upstream callers, middleware, and tests. **NEVER pass the finder's chain-of-thought or persuasive narrative.**
- **Three mandatory typed verdicts** written to `refutation-report.json`:
  1. **`CONFIRMED_EVIDENCE`:** Verifier cites confirming raw disk `verifier_anchors[]` (and executes a counterfactual/catching repro inside a serialized heavy slot when feasible — if `harness-gating` is installed, invoke its `scripts/harness-gate.mjs`; otherwise run `bash -euo pipefail -c '<cmd>' > <log> 2>&1`). **Only this verdict may carry `final_severity` in `P0–P3`.**
  2. **`REFUTED_EVIDENCE`:** Verifier cites neutralizing live code (atomic DB unique index, upstream auth middleware, parameterized query, unreachable branch). Sets `final_severity: null`, populates non-empty `neutralizing_evidence`, and logs a matching `dismissal_audit_trail[]` entry. Dropped from confirmed findings (`0` reported findings when all candidates are refuted).
  3. **`UNVERIFIED_RUNTIME`:** Static inspection cannot prove or refute live runtime/DI/external-infra/load behavior. Sets **`final_severity: null`**, populates `unverified_runtime_reason` and `recommended_dynamic_probe`, and routes to the separate `Hypotheses Requiring Dynamic Proof / Owner Check` report section (keeping confirmed findings strictly under `< 10%` effective FP without silently erasing real runtime risks).

## 3. Bounded Depth-1 Sibling Sweep (`max 5` Siblings)

On every `CONFIRMED_EVIDENCE` `P0` or `P1` defect, run **at most 1 bounded depth-1 sibling sweep (`depth <= 1`, `confirmed_siblings.length <= 5`)** across 6 structural axes:
1. Peer fields or sibling endpoints in the same resource/module.
2. Parallel control-flow branches (create/update/delete/bulk/webhook).
3. Upstream callers or sibling worker pools/adapters.
4. Adjacent layers (edge, service, storage, cache).
5. Related authorization/idempotency claims.
6. Exclusions or allowlists masking the same invariant.

Do **not** rely solely on literal-string grep of the parent defect, and never recurse past depth `1`.

## 4. Parnas Active Clean Receipts and Hard Ledger Gate

Every `INSPECTED_CLEAN` unit MUST record a substantive `clean_receipts[]` entry citing:
- Exact `guard_anchor` (`file:start-end` + verbatim lines verified against disk).
- Concrete `adversarial_scenario_checked` (attack or failure input tested mentally or dynamically).
- Exact `why_guard_holds` and `runtime_assumptions[]`.

Bare `"LGTM"`, `"no issues"`, or empty strings fail mechanically (`exit 6`). `pass3-verify-gate.mjs` deterministically selects **`100%` of `T1_HOTSPOT` security/concurrency clean receipts plus `sample-rate` (`15–25%`) of remaining `T1` clean receipts** for fresh spot-audit verification (`spot_audit_status: "VALID"`). Unread `T2`/`T3` units appear verbatim under `UNVERIFIED_SCOPE`.

## 5. `Law T4`: Independent Deletion Preservation Review (Canonical Owner)

Every deletion or rewrite of symbols, guards, branches, error handlers, comments, or tests (including test-pruning handoffs from `proof-pruning` and refactor PRs from `untangle-evolve`) requires a **fresh-context preservation audit** — the editing agent never self-approves deletions:
1. Inspect every removed item in `git diff <merge-base>...HEAD` against live contracts, schemas, incident history (`git blame`), and surviving test suites.
2. Watch specifically for **lookalike boundary contracts** (such as zero-decimal currency rounding tests like JPY that resemble USD tests but uniquely guard a separate edge invariant) and silently dropped error/auth guards.
3. For refactoring PRs, verify **Stage-1 migration completeness** (confirm the retired legacy path is genuinely gone rather than duplicated or bypassed).
4. Record every audited deletion in `refutation-report.json#deletion_preservation_audit[]` with one of three verdicts:
   - `SAFE_DELETE` — concrete replacement contract/test cited or proven obsolete.
   - `QUARANTINE_TIER2` — unproven runtime silence on exported/DI/webhook surface; deprecate and instrument with expiry rather than hard-deleting (consult `untangle-evolve`'s `references/chesterton-two-tier-deletion.md` if installed).
   - `RESCUE_REQUIRED` — live invariant lost with no replacement (**mechanically blocks merge via `exit 6`** until restored!).

**Done when:** `pass3-verify-gate.mjs` exits `0`, `deterministic_counters` and `gate_summary` are atomically persisted on disk, zero `RESCUE_REQUIRED` deletions remain, and every confirmed finding has verbatim verified anchors.

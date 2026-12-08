# Diagnostic Lens, Hotspot Triage, and L1–L2 Protection

Diagnose structural debt strictly on high-ROI hotspots without breaking runtime resilience controls or collapsing independent bounded contexts.

## 1. Pass-0 Hotspot Triage & `DEFERRED_COLD` Exemption

Never untangle a codebase alphabetically or "until nothing is left." Rank refactor candidates mechanically first:
- Run `evidence-review`'s `scripts/pass0-ledger.mjs --repo <repo> --out-dir <repo>/.scratch/<run-id>/phase0-diag` if installed *(fallback: `git rev-parse HEAD HEAD^{tree}`, `git ls-files`, and 90-day `git log --numstat`)*. Pin `policy_source` to `origin/<base>` tip (in a contributor fork clone where `origin` points to the fork, verify target repository identity + base branch + OID; cite the local base ref explicitly if no remote exists) and record `diagnostic_start_sha` at intake so zero-edit runs remain verifiable. Keep Phase 0 diagnosis artifacts separate from Phase 4 candidate review artifacts.
- **Hotspot priority formula (matches `evidence-review`'s `scripts/pass0-ledger.mjs`):** `(relative_churn + commit_weight) * (1 + complexity_deficit) + trust_boundary_bonus + cyclic_core_bonus` — treat cyclic-core membership as an **additive bonus**, never a multiplier (so busy acyclic modules are not zeroed out).
- **Cold-start & shallow-history handling (local heuristic default: `< 50` commits in window):** Check history completeness separately (`git rev-parse --is-shallow-repository`); a shallow clone with `>= 50` visible commits still yields a **local-history-limited** rank. Shift weights toward trust-boundary ingress (routes, auth, billing, migrations, queues), cyclic core membership, high import fan-in, and branch complexity whenever history is shallow or `< 50` commits.
- **Invisible co-change seams (`S7`) & incomplete static import graphs:** Surface file pairs that co-change together across local heuristic defaults (`>= 5` commits in `90` days with `>= 0.35` confidence) when no static import edge exists. Distinguish verified absence of a static import edge from **`static_import_edge: "unknown"`** (unsupported language, dynamic imports, reflection, code generation, or incomplete static graph): treat incomplete static import graphs as explicit unknowns with named verification steps (direct source inspection or native compiler/language-server import graph check) before prioritizing a pair as `S7`. Always inspect representative commits for shared domain causation first to filter out generated files, lockfiles, or mechanical formatting sweeps.
- **`DEFERRED_COLD` exemption:** Files with zero recent churn, zero open CVEs, clean `V0` checks, and no trust-boundary role stay untouched and are recorded as `DEFERRED_COLD`. When all candidates are cold or escalated to `route_queue[]`, finish cleanly via `mode: "diagnostic_noop"` (`0` edits, clean working tree outside `.scratch/`).

## 2. The Fused Diagnostic Lens: *"Should These Pieces Change Together?"*

Inspect one bounded hotspot slice (local budget defaults: `<= 25–32K` active code tokens, `<= 10–15` turns) in a fresh read-only context window and classify every structural finding into one of four buckets (`apply_queue[].diagnostic_bucket`):

| Bucket | Core Signal | Target Action |
| :--- | :--- | :--- |
| **`hidden_link`** | Two modules inside one bounded context duplicate a rule, schema, or state machine and co-change silently (`S7`). | Extract one canonical owner inside that bounded context and migrate all callers. |
| **`needless_link`** | Unrelated axes of change share a mutable state bag, god module, or bidirectional import cycle. | Cut the cycle along the seam that separates independent change rates. |
| **`surplus`** | Zero-value pass-through layers, dead feature toggles, speculative factories with one implementation, or duplicate adapters. | Collapse the indirection once callers point directly to the deep owner. |
| **`special_case_synthesis`** | Multiple callers repeat ad-hoc `if` guards, coercions, or normalization patches to paper over a leaky upstream invariant. | Fix the broken invariant at its single owner and remove caller band-aids. |

**Premise verification:** Read live source lines before acting on any issue, ADR, or comment claiming a module is tangled or redundant. Confirming clean code (`0` tasks queued, `mode: "diagnostic_noop"`) is a valid outcome.

## 3. Hard Guardrail: L1–L2 Runtime Resilience Properties Are NOT Smells

Special-case synthesis applies **only** to accidental domain/API workarounds. Before deleting or simplifying any guard, retry, timeout, or lock branch, inspect it against `evidence-review`'s `references/lens-l1-l2-systems.md` if installed and explicitly verify `l1_l2_invariants_checked[]` in `untangle-ledger.json`:

- **Idempotency & deduplication:** Idempotency keys, payload-hash conflict checks, and transactional outbox unique receipts.
- **Locking & concurrency safety:** Explicit lock ordering, `lock_timeout` / `statement_timeout`, optimistic version columns, and fencing tokens.
- **Bounded retries & overload defense:** Retry loops with exponential backoff + jitter, retry-budget caps, circuit breakers, load shedding, and outer > inner deadline propagation.
- **Cache & async integrity:** Stampede single-flight locks, `Vary` / tenant cache-key partitioning, and cancellation/abort propagation across async boundaries.

Protect the **proved failure semantics and measured end-to-end attempt/deadline budget**, rather than blindly preserving every retry implementation: if duplicated retry layers (for example, application wrapper plus client SDK) stack and multiply attempts under overload, consolidating to a single retry owner IS permitted **after** identifying the surviving owner and verifying the counted-attempt and failure path with a test.

## 4. Bounded-Context SSOT (No Global Cross-Context Sharing)

- **Inside one Bounded Context:** Enforce strict Single Source of Truth (one canonical fee calculator, one state-transition owner, one validator).
- **Across Bounded Contexts:** Keep domain models independent and communicate through explicit translated contracts or versioned events. Two structs that look identical today (e.g., `BillingAddress` vs `ShippingAddress`) change for different business reasons; merging them into a shared global utility creates a `needless_link`.
- When untangling requires introducing or changing a cross-context boundary, record a `route_queue[]` escalation (`cross_team_boundary`) and consult `system-architect`'s `references/l3-boundaries-and-contracts.md` if installed.

## 5. Design It Twice & The Deletion Test

Before moving a task into `apply_queue[]`:
1. **Design It Twice:** Compare at least two structurally distinct designs in `options_compared[]` (for example, deep domain module inside the context vs shared cross-context helper) and justify `chosen_option` by coupling, blast radius, and cognitive load. Consult `software-design`'s `references/deep-modules-and-types.md` if installed.
2. **The Deletion Test (`deletion_test_passed`):** Prove the proposed structure lets you delete more conceptual surface (duplicated rules, branching glue, redundant adapters) than it adds. If the refactor only relocates complexity behind an equally thick wrapper, drop it.
3. **No prose summaries between phases:** Persist ranked slices, chosen options, and L1–L2 checks directly into `.scratch/<run-id>/untangle-ledger.json` so Phase 2 and Phase 3 workers consume structured JSON and raw file paths.

**Done when:** Every hot slice is either assigned a verified `apply_queue[]` task (with `>= 2` options compared, `deletion_test_passed: true`, and `l1_l2_invariants_checked[]`), escalated non-blockingly in `route_queue[]`, or explicitly marked `DEFERRED_COLD`.

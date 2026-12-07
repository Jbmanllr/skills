# Diagnostic Lens, Hotspot Triage, and L1–L2 Protection

Diagnose structural debt strictly on high-ROI hotspots without breaking runtime resilience controls or collapsing independent bounded contexts.

## 1. Pass-0 Hotspot Triage & `DEFERRED_COLD` Exemption

Never untangle a codebase alphabetically or "until nothing is left." Rank refactor candidates mechanically first:
- Run `evidence-review`'s `scripts/pass0-ledger.mjs` if installed *(fallback: `git rev-parse HEAD HEAD^{tree}`, `git ls-files`, and 90-day `git log --numstat`)*.
- **Hotspot priority formula:** High 90-day relative churn (`commits` × `lines touched / LOC`) × complexity/health deficit × membership in an import cyclic core.
- **Cold-start fallback (`< 50` commits or shallow clone):** Shift weights to trust-boundary ingress (routes, auth, billing, migrations, queues), high import fan-in, and branch complexity.
- **Invisible co-change seams (`S7`):** Surface file pairs that co-change together across `>= 5` commits with `>= 0.35` confidence despite having zero static import edge — prime indicators of hidden domain duplication.
- **`DEFERRED_COLD` exemption:** Files with zero recent churn, zero open CVEs, clean `V0` checks, and no trust-boundary role stay untouched and are recorded as `DEFERRED_COLD`. Refactoring stable cold code burns review budget and injects regression risk with zero velocity gain.

## 2. The Fused Diagnostic Lens: *"Should These Pieces Change Together?"*

Inspect one bounded hotspot slice (`<= 25–32K` active code tokens, `<= 10–15` turns) in a fresh read-only context window and classify every structural finding into one of four buckets (`apply_queue[].diagnostic_bucket`):

| Bucket | Core Signal | Target Action |
| :--- | :--- | :--- |
| **`hidden_link`** | Two modules inside one bounded context duplicate a rule, schema, or state machine and co-change silently (`S7`). | Extract one canonical owner inside that bounded context and migrate all callers. |
| **`needless_link`** | Unrelated axes of change share a mutable state bag, god module, or bidirectional import cycle. | Cut the cycle along the seam that separates independent change rates. |
| **`surplus`** | Zero-value pass-through layers, dead feature toggles, speculative factories with one implementation, or duplicate adapters. | Collapse the indirection once callers point directly to the deep owner. |
| **`special_case_synthesis`** | Multiple callers repeat ad-hoc `if` guards, coercions, or normalization patches to paper over a leaky upstream invariant. | Fix the broken invariant at its single owner and remove caller band-aids. |

**Premise verification:** Read live source lines before acting on any issue, ADR, or comment claiming a module is tangled or redundant. Confirming clean code (`0` tasks queued) is a valid outcome.

## 3. Hard Guardrail: L1–L2 Runtime Resilience Controls Are NOT Smells

Special-case synthesis applies **only** to accidental domain/API workarounds. Before deleting or simplifying any guard, retry, timeout, or lock branch, inspect it against `evidence-review`'s `references/lens-l1-l2-systems.md` if installed and explicitly verify `l1_l2_invariants_checked[]` in `untangle-ledger.json`:

- **Idempotency & deduplication:** Idempotency keys, payload-hash conflict checks, and transactional outbox unique receipts.
- **Locking & concurrency safety:** Explicit lock ordering, `lock_timeout` / `statement_timeout`, optimistic version columns, and fencing tokens.
- **Bounded retries & overload defense:** Retry loops with exponential backoff + jitter, retry-budget caps, circuit breakers, load shedding, and outer > inner deadline propagation.
- **Cache & async integrity:** Stampede single-flight locks, `Vary` / tenant cache-key partitioning, and cancellation/abort propagation across async boundaries.

Never classify any L1–L2 resilience control above as a "special-case smell" or "surplus branch."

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

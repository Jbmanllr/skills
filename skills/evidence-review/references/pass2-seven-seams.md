# Pass 2: The 7 Canonical Cross-Seam Audits (`S1–S7`)

A large share of production defects live **between** modules rather than inside a single file. Pass 2 loads **both sides of every boundary simultaneously** (`<= 25K` code tokens per seam) in a fresh context window (or clean-reset sequential pass) so implicit assumptions on Side A are checked directly against concrete implementations on Side B.

## Canonical `S1–S7` Seam Catalog

Consume `pass0-inventory.json#seam_manifest` (and any PR-triggered seams from `intake-route.json`) and audit every active seam class:

| Seam ID | Boundary (Side A <-> Side B) | Mandatory Bilateral Checks |
| :--- | :--- | :--- |
| **`S1` Client <-> API** | Frontend / SDK / legacy consumers <-> HTTP/RPC/webhook serializers & schemas | Field names, nullability, enum exhaustiveness, pagination cursors, error status shapes, `released` backward compatibility (verify wire JSON byte parity against pinned schemas and concrete consumers, not only updated local unit tests). |
| **`S2` AuthN/AuthZ <-> Data/RLS** | Edge/middleware identity extraction <-> service handlers, DB roles, and row-level policies | Tenant ID derived strictly from verified auth context (never request params/body); serving pools never connect as table owner or bypass-RLS roles; negative cross-tenant isolation enforced on read, update, and delete paths. |
| **`S3` Domain <-> Storage/DDL** | Domain services / ORM queries <-> SQL migrations, indexes, constraints, and query plans | Lock safety on online migrations (`released` repos require multi-step safe DDL), missing unique/foreign-key constraints relied on by application code, N+1 query loops, transaction boundary leaks, and unindexed hot predicates. |
| **`S4` Async / Outbox / Retries** | Event producers / queue transports / webhook dispatchers <-> job handlers, state stores, and ledgers | At-least-once redelivery safety: **never execute an irreversible external side effect before durable deduplication unless the downstream adapter enforces an atomic unique idempotency key**. Check transactional outbox atomicity, poison-pill dead-letter bounds, and duplicate webhook replays. |
| **`S5` Timeouts / Retries / Budgets** | Outer caller / gateway / scheduler <-> inner HTTP/DB/RPC clients and retry loops | Strict timeout nesting (`outer_timeout > inner_timeout * max_attempts + backoff`), bounded exponential backoff with jitter, retry-budget / circuit-breaker caps preventing retry amplification storms, and non-retry of non-idempotent mutations. |
| **`S6` Config / Secrets / IaC <-> Runtime** | CI workflows, Docker/IaC templates, env schemas, feature flags <-> runtime startup & rollback paths | Env var naming/default parity, fail-closed startup validation on missing secrets, destructive IaC replacements (`N-1` rollback safety), and least-privilege CI workflow permissions. |
| **`S7` Evolutionary Invisible Co-Change** | File pairs mined in `S7_invisible_cochange` (`co_change_commits >= 5`, `confidence >= 0.35`, `static_import_edge: false`) | Uncover hidden shared contracts (duplicated pricing math, mirrored enum tables, synchronized regex/validators, or implicit feature-flag coupling) that have zero static import edges and silently drift when one side changes alone. |

## Bilateral Inspection Procedure (Per Seam Worker)

1. **Load both sides before forming a verdict:** Read Side A and Side B raw files together within the `<= 25K`-token cap. Never file a finding from a single-sided diff hunk when the neutralizing or breaking invariant lives across the seam (for example, an order swap between `chargeAccount` and `markProcessed` is a `P0` double-charge when the ledger adapter lacks uniqueness, and `REFUTED_EVIDENCE` when the ledger enforces atomic `UNIQUE(idempotency_key)`).
2. **Trace the concrete failure transition:** Document exact `(precondition, input_or_event, state_transition, observable_failure)` citing verbatim line anchors on **both** Side A and Side B.
3. **Apply optional single-slot stack specialization:**
   - For SQL/DDL/RLS seams (`S2`/`S3`), if `stack-postgres-data` is installed, load its `references/migrations-rls.md` and its `references/review-footguns.md`; otherwise inspect emitted SQL migrations, serving roles, and query plans directly.
   - For browser/UI client seams (`S1`), if `stack-web-ui` is installed, load its `references/review-footguns.md` and its `references/a11y-rendering.md`; otherwise inspect client serialization and DOM boundaries directly.
   - For multi-deploy `released` contract transitions (`S1`/`S3`/`S6`), if `untangle-evolve` is installed, consult its `references/release-switch-and-expand-contract.md`; otherwise verify additive backward compatibility against pinned `AGENTS.md` release status.
   - For N+1 counted-work verification on `S3`, if `harness-gating` is installed, consult its `references/counted-work-and-load.md`; otherwise inspect loops executing DB/RPC calls per item directly.
4. **Distinguish static proof from `UNVERIFIED_RUNTIME`:** If Side B's constraint lives only in uninspected external cloud/DB infrastructure (not checked into migrations or adapter code), emit `proposed_severity: "UNASSIGNED_RUNTIME"` so Pass 3 routes it to `UNVERIFIED_RUNTIME` with an explicit dynamic probe instead of guessing.
5. **Persist seam receipt to disk:** Write either a grounded finding (`INSPECTED_FINDING`) or a Parnas Active Clean Receipt (`INSPECTED_CLEAN`) naming the exact bilateral guard anchors and adversarial cross-seam scenario tested to `.scratch/<run-id>/shards/<seam-id>.json`.

**Done when:** Every `SEAM_MANDATORY` entry across `S1–S7` has both sides inspected on disk with verbatim anchors and an updated `coverage-ledger.json` transition.

# Security, Non-Superuser RLS, and Authorization Matrix Oracles

Use this reference when designing deterministic automated CI specs for multi-tenant isolation, role- or attribute-based authorization (RBAC/ABAC), negative TLS verification, server-function entry points, or security-sensitive fixtures. Automated CI security specs live here; live unscripted runtime probes live in `exploratory-qa`'s `references/telemetry-a11y-security-probes.md` if installed (otherwise verify live runtime flows manually before graduating defects into CI specs below).

## 1. Engine-Agnostic Multi-Tenant Non-Superuser Isolation Oracles

Row-Level Security (RLS) or tenant-isolation tests executed as a database superuser, bypass role, table owner (without `FORCE ROW LEVEL SECURITY`), or synthetic toy test role pass vacuously while production leaks (*Trooth* failure mode). Always test **through AND catalog-audit the actual deployed application and worker serving roles**, proving each effective role is **non-superuser, non-bypass (`NOBYPASSRLS`), non-owner** (or `FORCE ROW LEVEL SECURITY` enabled on every protected table), cannot escalate via `SET ROLE` to an owner/privileged member, and holds no RLS-bypassing table privileges (`TRUNCATE`, unguarded `REFERENCES` FK side channels). Seed two tenants (`tenant_a`, `tenant_b`) plus an unauthenticated/unset session context:

- **Positive same-tenant CRUD controls (mandatory anti-deny-all guard):** Prove that while scoped to `tenant_a`, every promised same-tenant operation (`SELECT`, `INSERT`, `UPDATE`, `DELETE` on `tenant_a` rows) succeeds and persists the expected durable state — preventing a broken deny-all policy from making every negative cross-tenant test pass vacuously.
- **Cross-tenant `SELECT`:** Scoped to `tenant_a`, queries return `tenant_a` rows and zero `tenant_b` rows without relying solely on application `WHERE` clauses.
- **Cross-tenant `INSERT`:** Inserting a row carrying `tenant_b`'s tenant ID while scoped to `tenant_a` fails with a policy violation error.
- **Cross-tenant `UPDATE`:** Updating a `tenant_b` row affects `0` rows, and attempting to rewrite `tenant_id` from `tenant_a` to `tenant_b` fails.
- **Cross-tenant `DELETE`:** Deleting a `tenant_b` row by primary key affects `0` rows and leaves `tenant_b`'s record intact.
- **Missing or empty tenant context:** Leaving the session tenant context unset or empty returns `0` rows and denies writes (fail-closed, never leaking all rows or falling back to a default tenant).
- **Dirty-session baseline & `SAVEPOINT` rollback ordering:** Start tests from a **dirty pooled session** (pre-populated with a prior session-level tenant setting) and assert the next transaction-scoped request overrides or clears it cleanly without leaking the previous tenant. Bind tenant context (`SET LOCAL ...`) **before** opening application `SAVEPOINT`s — assert normal `ROLLBACK TO SAVEPOINT` preserves the pre-savepoint binding, AND assert that any rollback crossing the tenant-binding statement **fails closed / aborts the transaction** rather than silently reverting to a prior session tenant or empty fallback.
- **Same-backend prepared-statement plan-cache reuse (`CVE-2024-10976` / `CVE-2026-14666`):** Execute repeated prepared/parameterized queries across tenant or role switches on the **same pooled database backend** (crossing the generic-plan threshold, e.g., `>= 6` executions or forced generic plans) to verify cached query plans never leak cross-tenant rows or bypass RLS predicates.
- **Derived views and elevated helpers:** Views, aggregates, and elevated helper functions enforce explicit schema resolution and tenant boundaries without cross-tenant data or error side channels.
- **Connection-pool isolation:** Reusing a pooled connection across sequential `tenant_a` and `tenant_b` requests (with transaction-scoped tenant context rather than sticky session state) never bleeds `tenant_a`'s context into `tenant_b`.

For the canonical PostgreSQL RLS & Catalog Matrix (`FORCE ROW LEVEL SECURITY`, `SAVEPOINT` rollback, `TRUNCATE`/FK/`security_invoker`, `GENERIC_PLAN`, `LEAKPROOF`, `SECURITY DEFINER` `search_path`/`PUBLIC`, and `relrowsecurity` checks), load `stack-postgres-data`'s `references/migrations-rls.md` if installed.

## 2. Authorization Matrix (BOLA / BFLA / Server Functions)

Test every protected route, RPC handler, GraphQL resolver, and directly-callable server action/function against a **role x action x resource-owner** matrix:

- **Unauthenticated caller:** Returns exact `401` (or typed auth error) with no sensitive data or side effect.
- **Authenticated non-owner & dual-tenant single-principal BOLA (IDOR):** Test both (a) a caller in `tenant_b` (or non-owner user) supplying a valid `tenant_a` resource ID and (b) a **single authenticated user who legitimately belongs to BOTH `tenant_a` and `tenant_b`** requesting a `tenant_a` resource while their active session/header/route is scoped to `tenant_b` (catching authz checks that verify user membership without binding the resource to the active tenant). Both MUST receive exact `403` or `404` (per contract), never `200` and never mutating state.
- **Insufficient role (BFLA):** Standard member invoking an admin-only mutation or export receives exact `403` and leaves state unchanged.
- **Duplicate JSON keys (RFC 8259 §4):** Send duplicate-key payloads (e.g., `{"role":"user","role":"admin"}` or duplicate `tenant_id`) through gateways, auth middleware, and handlers to assert fail-closed rejection or canonical single-parse enforcement (preventing parser-differential privilege escalation).
- **Direct server-function entry:** Invoke server actions directly with forged parameters (not only through hidden UI buttons), confirming server-side authorization runs independently of client navigation guards.
- **State-changing CSRF / origin / scope & CORS-blocked-read ≠ blocked-write:** Verify mismatched origin, revoked token, or expired session rejects before domain side effects execute. Never treat a browser CORS console error as write protection — on state-changing endpoints accepting CORS-safelisted content types or post-preflight responses, assert **durable server-side state remained unchanged** after a forged cross-origin write.

## 3. Negative TLS and Certificate Verification Oracles

Default TLS client libraries frequently downgrade certificate verification silently when configured with loose flags (such as skipping CA pinning or disabling peer certificate validation):

- **Positive control:** Connection to a local test server signed by the pinned test CA succeeds.
- **Negative control (mandatory):** Connection to a server presenting an **untrusted self-signed**, **expired**, or **hostname-mismatched** certificate MUST fail with a TLS verification error (explicitly pinned trusted CA/self-signed anchors are permitted per `stack-postgres-data`'s `references/testing-and-perf.md`, while any untrusted cert MUST fail closed). If the negative control connects, certificate verification is broken.

## 4. Auditable Test Fixtures and Supply-Chain Hygiene

Opaque binary test blobs can hide backdoors or malicious payloads inside test suites:

- **Generate fixtures deterministically from text:** Prefer small readable generators or checked-in ASCII/JSON/SQL sources over opaque compressed binary blobs in test directories.
- **Zero real secrets or production PII:** Use synthetic, clearly marked test credentials and deterministic synthetic identities; never embed live API keys or real customer dumps.
- **Egress-free security tests:** Security unit and integration tests must never make outbound network calls to third-party hosts.

## 5. Stack Delegation and Fallback

- **Stack & harness delegation (`<= 1` stack pack per slice):** Open at most one stack pack per slice (splitting cross-stack work into separate fresh slices) — load `stack-postgres-data`'s `references/migrations-rls.md` for the canonical PostgreSQL RLS & Catalog Matrix or its `references/testing-and-perf.md` for connection pooling and driver TLS verification; load `harness-gating`'s `references/db-isolation-teardown.md` for disposable database harnesses if installed.
- For live post-build unscripted security and authorization runtime probes, load `exploratory-qa`'s `references/telemetry-a11y-security-probes.md` if installed.
- *Standalone fallback:* execute multi-tenant isolation, positive same-tenant write controls, dirty-session/savepoint checks, authz, and negative TLS specs against a real disposable database engine using a non-superuser, non-bypass, non-owner role and assert exact status/error codes on every matrix cell.

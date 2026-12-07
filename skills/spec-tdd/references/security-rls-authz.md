# Security, Non-Superuser RLS, and Authorization Matrix Oracles

Use this reference when designing deterministic automated CI specs for multi-tenant isolation, role- or attribute-based authorization (RBAC/ABAC), negative TLS verification, server-function entry points, or security-sensitive fixtures. Automated CI security specs live here; live unscripted runtime probes live in `exploratory-qa`'s `references/telemetry-a11y-security-probes.md` if installed (otherwise verify live runtime flows manually before graduating defects into CI specs below).

## 1. Engine-Agnostic Multi-Tenant Non-Superuser Isolation Oracles

Row-Level Security (RLS) or tenant-isolation tests executed as a database superuser, bypass role, or table owner (without `FORCE ROW LEVEL SECURITY`) pass vacuously. Always execute tenant-isolation specs through a dedicated effective serving role that is **non-superuser, non-bypass (`NOBYPASSRLS`), AND non-owner** (or explicitly verify `FORCE ROW LEVEL SECURITY` on every protected table) across two seeded tenants (`tenant_a`, `tenant_b`) plus an unauthenticated/unset session context:

- **Positive same-tenant CRUD controls (mandatory anti-deny-all guard):** Prove that while scoped to `tenant_a`, every promised same-tenant operation (`SELECT`, `INSERT`, `UPDATE`, `DELETE` on `tenant_a` rows) succeeds and persists the expected durable state — preventing a broken deny-all policy from making every negative cross-tenant test pass vacuously.
- **Cross-tenant `SELECT`:** Scoped to `tenant_a`, queries return `tenant_a` rows and zero `tenant_b` rows without relying solely on application `WHERE` clauses.
- **Cross-tenant `INSERT`:** Inserting a row carrying `tenant_b`'s tenant ID while scoped to `tenant_a` fails with a policy violation error.
- **Cross-tenant `UPDATE`:** Updating a `tenant_b` row affects `0` rows, and attempting to rewrite `tenant_id` from `tenant_a` to `tenant_b` fails.
- **Cross-tenant `DELETE`:** Deleting a `tenant_b` row by primary key affects `0` rows and leaves `tenant_b`'s record intact.
- **Missing or empty tenant context:** Leaving the session tenant context unset or empty returns `0` rows and denies writes (fail-closed, never leaking all rows or falling back to a default tenant).
- **Dirty-session baseline & savepoint-rollback tenant binding:** Start tests from a **dirty pooled session** (pre-populated with a prior session-level tenant setting) and assert the next transaction-scoped request overrides or clears it cleanly without leaking the previous tenant. Also establish tenant binding inside a transaction with a **`SAVEPOINT`**, trigger an error and `ROLLBACK TO SAVEPOINT`, and assert tenant scope does not revert to a prior tenant or bypass isolation.
- **Derived views and elevated helpers:** Views, aggregates, and elevated helper functions enforce explicit schema resolution and tenant boundaries without cross-tenant data or error side channels.
- **Connection-pool isolation:** Reusing a pooled connection across sequential `tenant_a` and `tenant_b` requests (with transaction-scoped tenant context rather than sticky session state) never bleeds `tenant_a`'s context into `tenant_b`.

For the canonical PostgreSQL RLS & Catalog Matrix (`FORCE ROW LEVEL SECURITY`, `SAVEPOINT` rollback, `TRUNCATE`/FK/`security_invoker`, `GENERIC_PLAN`, `LEAKPROOF`, `SECURITY DEFINER` `search_path`/`PUBLIC`, and `relrowsecurity` checks), load `stack-postgres-data`'s `references/migrations-rls.md` if installed.

## 2. Authorization Matrix (BOLA / BFLA / Server Functions)

Test every protected route, RPC handler, GraphQL resolver, and directly-callable server action/function against a **role x action x resource-owner** matrix:

- **Unauthenticated caller:** Returns exact `401` (or typed auth error) with no sensitive data or side effect.
- **Authenticated non-owner (BOLA / IDOR):** Caller in `tenant_b` (or non-owner user) supplying a valid `tenant_a` resource ID receives exact `403` or `404` (per contract), never `200` and never mutating state.
- **Insufficient role (BFLA):** Standard member invoking an admin-only mutation or export receives exact `403` and leaves state unchanged.
- **Direct server-function entry:** Invoke server actions directly with forged parameters (not only through hidden UI buttons), confirming server-side authorization runs independently of client navigation guards.
- **State-changing CSRF / origin / scope checks:** Verify mismatched origin, revoked token, or expired session rejects before domain side effects execute.

## 3. Negative TLS and Certificate Verification Oracles

Default TLS client libraries frequently downgrade certificate verification silently when configured with loose flags (such as skipping CA pinning or disabling peer certificate validation):

- **Positive control:** Connection to a local test server signed by the pinned test CA succeeds.
- **Negative control (mandatory):** Connection to a server presenting a **self-signed**, **expired**, or **hostname-mismatched** certificate MUST fail with a TLS verification error. If the negative control connects, certificate verification is broken.

## 4. Auditable Test Fixtures and Supply-Chain Hygiene

Opaque binary test blobs can hide backdoors or malicious payloads inside test suites:

- **Generate fixtures deterministically from text:** Prefer small readable generators or checked-in ASCII/JSON/SQL sources over opaque compressed binary blobs in test directories.
- **Zero real secrets or production PII:** Use synthetic, clearly marked test credentials and deterministic synthetic identities; never embed live API keys or real customer dumps.
- **Egress-free security tests:** Security unit and integration tests must never make outbound network calls to third-party hosts.

## 5. Stack Delegation and Fallback

- For the canonical PostgreSQL RLS & Catalog Matrix load `stack-postgres-data`'s `references/migrations-rls.md`, for PostgreSQL connection pooling and driver TLS verification load its `references/testing-and-perf.md`, and for disposable database harnesses load `harness-gating`'s `references/db-isolation-teardown.md` if installed.
- For live post-build unscripted security and authorization runtime probes, load `exploratory-qa`'s `references/telemetry-a11y-security-probes.md` if installed.
- *Standalone fallback:* execute multi-tenant isolation, positive same-tenant write controls, dirty-session/savepoint checks, authz, and negative TLS specs against a real disposable database engine using a non-superuser, non-bypass, non-owner role and assert exact status/error codes on every matrix cell.

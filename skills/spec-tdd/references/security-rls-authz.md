# Security, Non-Superuser RLS, and Authorization Matrix Oracles

Use this reference when designing tests for multi-tenant isolation, role-based or attribute-based authorization (RBAC/ABAC), transport TLS verification, server-function entry points, or security-sensitive test fixtures.

## 1. Two-Tenant Non-Superuser RLS Probes

Row-Level Security (RLS) tests executed as a database superuser or table owner with `BYPASSRLS` pass vacuously because policies are bypassed. Always verify RLS through a dedicated **non-superuser, non-`BYPASSRLS` application role** with `FORCE ROW LEVEL SECURITY` enabled on tenant tables.

Cover all **seven probes** across two seeded tenants (`tenant_a`, `tenant_b`) plus an unauthenticated/unset session context:

1. **Cross-tenant `SELECT`:** Role scoped to `tenant_a` reads `tenant_a` rows and receives zero `tenant_b` rows (never relying solely on `WHERE` clauses in application SQL).
2. **Cross-tenant `INSERT` (`WITH CHECK`):** Attempting to insert a row carrying `tenant_b`'s ID while scoped to `tenant_a` fails with a policy violation error.
3. **Cross-tenant `UPDATE` (`USING` + `WITH CHECK`):** Updating a `tenant_b` row affects `0` rows, and attempting to rewrite `tenant_id` from `tenant_a` to `tenant_b` fails.
4. **Cross-tenant `DELETE`:** Deleting a `tenant_b` row by primary key affects `0` rows and leaves `tenant_b`'s record intact.
5. **Missing / reset tenant context:** Leaving the session tenant setting unset or empty returns `0` rows and denies writes (fail-closed, never leaking all rows).
6. **Join, view, and `SECURITY DEFINER` leakage:** Views, materialized helpers, and `SECURITY DEFINER` functions pin explicit `search_path` (excluding untrusted `PUBLIC` schemas) and do not bypass tenant filtering or expose cross-tenant aggregates/error side channels.
7. **Connection-pool bleed:** After resetting a pooled connection between `tenant_a` and `tenant_b` requests (using transaction-local settings rather than sticky session variables), verify `tenant_b` never inherits `tenant_a`'s context.

## 2. Authorization Matrix (BOLA / BFLA / Server Functions)

Test every protected route, RPC handler, GraphQL resolver, and directly-callable server action/function against a **role × action × resource-owner** matrix:

- **Unauthenticated caller:** Returns exact `401` (or typed auth error) with no sensitive data or side effect.
- **Authenticated non-owner (BOLA / IDOR):** Caller in `tenant_b` (or non-owner user) supplying a valid `tenant_a` resource ID receives exact `403` or `404` (per contract), never `200` and never mutating state.
- **Insufficient role (BFLA):** Standard member invoking an admin-only mutation or export receives exact `403` and leaves state unchanged.
- **Direct server-function entry:** Invoke server actions directly with forged parameters (not only through hidden UI buttons), confirming server-side authorization runs independently of client navigation guards.
- **State-changing CSRF / origin / scope checks:** Verify mismatched origin, revoked token, or expired session rejects before domain side effects execute.

## 3. Negative TLS and Certificate Verification Oracles

Default TLS client libraries frequently downgrade certificate verification silently when configured with loose flags (such as `sslmode=require` without CA pinning or `rejectUnauthorized: false`).

- **Positive control:** Connection to a local test server signed by the pinned test CA succeeds.
- **Negative control (mandatory):** Connection to a server presenting a **self-signed**, **expired**, or **hostname-mismatched** certificate MUST fail with a TLS verification error. If the negative control connects, certificate verification is broken.

## 4. Auditable Test Fixtures and Supply-Chain Hygiene

Opaque binary test blobs can hide backdoors or malicious payloads inside test suites:

- **Generate fixtures deterministically from text:** Prefer small readable generators or checked-in ASCII/JSON/SQL sources over opaque compressed binary blobs in test directories.
- **Zero real secrets or production PII:** Use synthetic, clearly marked test credentials and deterministic synthetic identities; never embed live API keys or real customer dumps.
- **Egress-free security tests:** Security unit and integration tests must never make outbound network calls to third-party hosts.

## 5. Stack Delegation and Fallback

- For PostgreSQL DDL, migration lock safety, and RLS harness wiring, load `stack-postgres-data`'s `references/migrations-rls.md` and `harness-gating`'s `references/db-isolation-teardown.md` if installed.
- *Standalone fallback:* execute RLS and authz tests against a real disposable database engine using a non-superuser role and verify exact status/error codes on every negative matrix cell.

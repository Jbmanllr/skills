# Volume 10 Charter — Applied SaaS, Multi-Tenant & Product Platform Engineering

- **Target Directory:** `10-applied-saas-multi-tenant-and-product-platforms/`
- **Domain Mission:** Establish battle-tested engineering foundations for commercial multi-tenant SaaS applications, monetization & B2B identity lifecycles, outbound notifications, content upload pipelines, and online product experimentation.

## Core Questions
1. How do multi-tenant isolation tiers, RLS policies, and cell routing prevent cross-tenant data leakage and noisy-neighbor degradation?
2. Which state-machine, metering, and directory-sync invariants prevent double-billing, stale entitlements, and orphaned B2B access?
3. How do upload quarantine pipelines and email/push deliverability architectures survive abuse, polyglots, and domain blacklisting?
4. How do online controlled experimentation platforms detect Sample Ratio Mismatch, handle interference, and accelerate decision power with CUPED?

## Anchor Problem Classes (Named Items Are Examples, Not Mandatory Checkboxes)
1. **Multi-Tenant SaaS Architecture & Isolation:** Silo vs bridge vs pool isolation models, tenant routing & shuffle-sharded cells, per-tenant fairness/quota policies, Row-Level Security (RLS) query-planner & connection-pool (`SET LOCAL`) leakage traps, regional data residency, tenant rebalancing & crypto-shredding offboarding.
2. **Billing, Usage Metering, Entitlements & Subscriptions:** Usage/token metering pipelines, late-event aggregation & rating, decoupled plan-to-feature entitlement checks, subscription state machines (trials, proration, upgrades/downgrades, dunning, tax compliance, payment-webhook vs UI races).
3. **Enterprise B2B Identity & Tenant Lifecycle:** SAML 2.0 / OIDC enterprise SSO & JIT provisioning, domain verification, `SCIM 2.0` directory sync & deprovisioning, nested org/workspace hierarchies, tamper-evident customer audit logs, audited break-glass impersonation.
4. **Application Scheduling & Outbound Messaging Deliverability:** Distributed cron/scheduler drift & fair tenant job scheduling; transactional email/push/SMS deliverability (`SPF`/`DKIM`/`DMARC`/`ARC`, `RFC 8058` one-click unsubscribe, IP/domain warming, bounce/suppression & quiet-hour state machines).
5. **Media, File Upload & Content Processing Pipelines:** Direct-to-object presigned, multipart & resumable uploads (`tus`), magic-byte verification & polyglot/zip-bomb/EXIF quarantine, byte-landed transcoding/thumbnailing pipelines, signed CDN delivery & orphan garbage collection.
6. **Online Controlled Experimentation (OCE) & Product Analytics:** Assignment hashing & bucketing, Sample Ratio Mismatch (SRM), CUPED variance reduction, online sequential monitoring (`mSPRT`), marketplace network interference & switchback designs, OEC + guardrail metrics, bandits vs A/B; tracking plans, ad-blocker bias, identity stitching & funnel/cohort modeling.

## Open Frontier & Creative Mandate
Focus heavily on commercial production failure modes tutorials omit (RLS tenant bleed, double-billing webhook races, email domain blacklisting, SRM invalidating product experiments, AI token-metering spikes). Split or expand dossiers freely within budget.

## Out-of-Scope (Cross-Link Instead)
- Statistical theory of sequential/e-value testing & causal DAGs → **Vol 00**
- Generic messaging queues, webhooks & durable workflow engines → **Vol 08**
- Rate-limiting algorithms, config push & feature-flag delivery infra → **Vol 09**
- Database internals, OLTP DDL tuning & RecSys ranking → **Vol 11**
- OAuth/OIDC protocol security, RBAC/ReBAC engines & anti-abuse fraud → **Vol 12**
- Double-entry accounting ledgers & payment-rail clearing → **Vol 16**

## Authoritative Ecosystems (Non-Exhaustive Leads)
Kohavi/Tang/Xu (*Trustworthy Online Controlled Experiments*) · AWS SaaS Lens & *Builders' Library* · IETF RFC 7644 (SCIM) / 7208 / 7489 / 8058 · `tus.io` · KDD / WSDM / WWW experimentation papers.

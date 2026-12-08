# Complementary Safety, Security, and Privacy Modeling (`STPA`, `FMEA`, `STRIDE`, `LINDDUN`)

Load this reference in Author Mode (or a dedicated fresh evaluation slice) whenever a design introduces trust boundaries, state machines, control loops, sensitive data, cryptography, or AI/RAG retrieval (`<= 5` core invariants).

## Five Falsifiable Invariants

### Invariant 1 — Complementary End-to-End `STPA` + Sector-Appropriate `FMEA`
Run **both** `STPA` (system-level control interactions) and `FMEA` (component-level failure modes) on critical control paths because each systematically catches hazards the other misses:
- **End-to-end `STPA` trace (never stop at a 4-box UCA checklist):** For critical control loops (charge capture, failover promotion, cache invalidation, access revocation, rate-limit shedding), trace the full chain:
  1. **Losses -> System-Level Hazards -> System Safety Constraints:** Name unacceptable stakeholder losses, the hazardous system states that lead to them, and the constraints that prevent those hazards.
  2. **Control Structure:** Model controllers, control actions, actuators, feedback paths, and controller process models.
  3. **Contextual Unsafe Control Actions (UCAs) -> Controller Constraints:** Use the 4 UCA classes as a **starting scaffold** (not the end of analysis) — (a) not provided when needed, (b) provided unsafely, (c) provided too early/too late/out of order, (d) stopped too soon or applied too long — always naming the hazardous context and resulting controller constraint.
  4. **Causal / Loss Scenarios:** Analyze BOTH (a) why a controller issues an unsafe action (stale process model, missing/delayed feedback, conflicting controllers) AND (b) **why a safe, correct control action is not executed or is executed improperly** (actuator failure, dropped command, race).
  5. **Verifiable Controls & Owners:** Trace every retained loss scenario to a concrete mitigation, observable check, and responsible verification owner. (Label a 4-UCA screen without loss scenarios as preliminary only.)
- **Sector-appropriate `FMEA` prioritization:** Use the FMEA standard required by the project's sector and customer policy (for example, IEC 60812 prioritization methods in general engineering, or AIAG-VDA 2019 Action Priority `H / M / L` where automotive/customer rules mandate it).
  - When AIAG-VDA Action Priority is selected, use the authorized edition's rating scales and official AP lookup table; if the authorized table is unavailable, record raw `S / O / D` inputs and mark classification unresolved rather than inventing `H/M/L` outputs.
  - Record mitigating actions, responsible owners, and post-action reassessment. Never treat ordinal `RPN = S x O x D` products or averaged ordinal 5x5 matrix scores as calibrated probabilities or valid risk rankings.

### Invariant 2 — Paired `STRIDE` + `LINDDUN` Threat and Privacy Modeling
Pair security and privacy threat enumeration across every trust boundary, data flow, and data store from the architecture diagram to lift manual recall:
- **`STRIDE` (Security):** Enumerate **Spoofing** (identity/session forgery), **Tampering** (message/record/pipeline modification), **Repudiation** (missing tamper-evident audit trail), **Information Disclosure** (cross-tenant leaks, verbose errors, log/cache exposure), **Denial of Service** (algorithmic complexity, resource exhaustion, retry amplification), and **Elevation of Privilege** (broken object/function-level authz, privilege confusion).
- **`LINDDUN` (Privacy):** Enumerate **Linkability** (correlating records across contexts), **Identifiability** (re-identifying pseudonymized data), **Non-repudiation** (unintended attribution of sensitive user actions), **Detectability** (inferring record existence via timing/error oracle), **Disclosure of information**, **Unawareness** (opaque data use/retention), and **Non-compliance** (policy/consent/retention drift).
- Tie every accepted threat to an exact boundary/asset and a concrete architectural control (or explicit `H1` risk-acceptance item).

### Invariant 3 — `GDPR` Art. 35 DPIA Screening and Controller / DPO Handoff (`H1`)
Whenever a design processes personal data subject to GDPR (or equivalent privacy law), screen for likely high risk against statutory Article 35(3) cases, applicable supervisory-authority mandatory/exemption lists, and all **9 EDPB (WP248 rev.01) screening indicators**:
1. Evaluation or scoring, including profiling and predicting,
2. Automated decision-making with legal or similarly significant effect,
3. Systematic monitoring of users or publicly accessible areas,
4. Sensitive data or data of a highly personal nature (special-category, health, biometrics, financial vulnerability, minors),
5. Data processed on a large scale,
6. Matching or combining datasets across distinct purposes or operations,
7. Data concerning vulnerable data subjects,
8. Innovative use or applying new technological or organizational solutions,
9. Processing that prevents data subjects from exercising a right or using a service or contract.

- **Screening prompt, not automatic legal determination:** Meeting **`>= 2` indicators** usually warrants a DPIA, and **even `1` high-risk indicator** (or an Art. 35(3) / supervisory-authority trigger) can require one. Conversely, the **data controller** may document why processing is not likely to result in high risk (seeking **Data Protection Officer (DPO)** advice where designated). Label any stricter internal company threshold explicitly as local policy.
- **Timing & handoff:** Statutory DPIAs must be completed **prior to the relevant processing** (including pilots/staging with personal data, not merely pre-GA). Route triggered designs as **`DPIA_REVIEW_REQUIRED (H1)`** to the data controller / DPO / legal owner with the triggered indicators, processing scope, and timing gate.

### Invariant 4 — Cryptographic Protocol, Nonce Uniqueness, and Constant-Time Boundaries
- Mandate standard, vetted cryptographic constructions (authenticated encryption such as AES-GCM or ChaCha20-Poly1305, modern memory-hard password KDFs, TLS 1.3+, explicit algorithm allowlists for JWT/signatures rejecting `none` and key-type confusion, KMS-backed key rotation and envelope encryption).
- **Per-key nonce/IV uniqueness:** For nonce-sensitive AEAD modes (such as AES-GCM), explicitly specify what guarantees per-key nonce uniqueness across process restarts, snapshot/VM restores, multi-replica concurrency, and key rotation (e.g., envelope DEK rotation, nonce-misuse-resistant/extended-nonce constructions, or strictly partitioned monotonic counters).
- Require **constant-time comparison** for HMACs, API tokens, webhook signatures, and password/secret verifiers, and uniform error responses/timings across auth lookup paths to eliminate timing and padding oracles.
- Flag any custom cryptographic protocol, key-exchange handshake, or custom secret-handling hot path for specialist cryptographic review and formal/side-channel verification (for post-code security diff checks, hand off to `evidence-review`'s `references/lens-security-diff.md` or `spec-tdd`'s `references/security-rls-authz.md` if installed; otherwise specify threat-targeted negative tests directly).

### Invariant 5 — End-to-End Tenant Provenance, Effective RLS, and Revocation Propagation
- **End-to-end tenant identity provenance:** Derive tenant and actor identity strictly from authenticated principals propagated through request/worker context into storage sessions (never trusting unverified caller-supplied tenant headers/IDs) and enforce parent-child cross-table tenant consistency.
- **Effective storage-boundary isolation:** Enforce tenant and object-level authorization at the data-access/storage boundary rather than UI or prompt filtering alone. When claiming PostgreSQL/DB RLS protection, explicitly identify the **effective runtime role** and table owner, confirm enabled policies, absence of `BYPASSRLS`, and owner separation or `FORCE ROW LEVEL SECURITY` where applicable, and require positive (authorized) and negative (cross-tenant denied) tests executed under that exact runtime role.
- **AI/RAG ACL isolation & revocation propagation:**
  - Index tenant/ACL security principals directly alongside vector/chunk metadata and apply **pre-retrieval ACL filtering** (never post-filter top-k results after cross-tenant retrieval or leak counts/scores).
  - **Access revocation visibility:** Pre-retrieval filtering alone still leaks data if an asynchronous index, embedding cache, semantic cache, or derived artifact serves stale content after access is revoked. Specify an explicit **revocation freshness contract** (authoritative permission version/epoch checked before disclosure, synchronous invalidation, or bounded max-staleness policy) across retrieval indexes, caches, and derived content, verified by a **grant -> read -> revoke -> read while index and cache lag** test.
  - Isolate untrusted retrieved documents from system control instructions and restrict tool/action permissions to the calling user's least-privilege scope (indirect prompt-injection containment).

**Done when:** Critical control loops complete the full `STPA` Loss -> Hazard -> Constraint -> UCA -> Loss Scenario -> Control trace plus sector-appropriate `FMEA` (zero `RPN` ranking), trust boundaries pair `STRIDE` + `LINDDUN`, `GDPR` Art. 35 DPIA screening escalates to controller/DPO before processing, AEAD nonce uniqueness is owned, and end-to-end tenant provenance, effective RLS roles, and index/cache revocation propagation are verified in the design.

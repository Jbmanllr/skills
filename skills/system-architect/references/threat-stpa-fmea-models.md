# Complementary Safety, Security, and Privacy Modeling (`STPA`, `FMEA`, `STRIDE`, `LINDDUN`)

Load this reference in Author Mode (or a dedicated fresh evaluation slice) whenever a design introduces trust boundaries, state machines, control loops, sensitive data, cryptography, or AI/RAG retrieval (`<= 5` core invariants).

## Five Falsifiable Invariants

### Invariant 1 — Complementary `STPA` + `FMEA` Action Priority (Ban Retired `RPN` Math)
Run **both** `STPA` (system-level control interactions) and `FMEA` (component-level failure modes) on critical control paths because each systematically catches hazards the other misses:
- **`STPA` (`4` Unsafe Control Actions):** Model the controller, control actions, feedback loops, and process model; for every critical control action (e.g., charge capture, fail-over promotion, cache invalidation, access revocation, rate-limit shedding), test all 4 UCA classes:
  1. Control action **not provided** when needed,
  2. Control action **provided unsafely** (wrong target, wrong parameters, unauthorized state),
  3. Control action provided **too early, too late, or out of order**,
  4. Control action **stopped too soon or applied too long**.
- **`FMEA` (AIAG-VDA 2019 Action Priority `H / M / L`):** For each component/dependency failure mode, assess Severity (`S`), Occurrence (`O`), and Detection (`D`) and classify remediation urgency strictly via **Action Priority (`High` / `Medium` / `Low`)** lookup logic (prioritizing high-Severity risks even when Occurrence appears low). **Never compute retired `RPN = S x O x D` products** or average ordinal 5x5 risk-matrix scores to rank engineering controls.

### Invariant 2 — Paired `STRIDE` + `LINDDUN` Threat and Privacy Modeling
Pair security and privacy threat enumeration across every trust boundary, data flow, and data store from the architecture diagram to lift manual recall:
- **`STRIDE` (Security):** Enumerate **Spoofing** (identity/session forgery), **Tampering** (message/record/pipeline modification), **Repudiation** (missing tamper-evident audit trail), **Information Disclosure** (cross-tenant leaks, verbose errors, log/cache exposure), **Denial of Service** (algorithmic complexity, resource exhaustion, retry amplification), and **Elevation of Privilege** (broken object/function-level authz, privilege confusion).
- **`LINDDUN` (Privacy):** Enumerate **Linkability** (correlating records across contexts), **Identifiability** (re-identifying pseudonymized data), **Non-repudiation** (unintended attribution of sensitive user actions), **Detectability** (inferring record existence via timing/error oracle), **Disclosure of information**, **Unawareness** (opaque data use/retention), and **Non-compliance** (policy/consent/retention drift).
- Tie every accepted threat to an exact boundary/asset and a concrete architectural control (or explicit `H1` risk-acceptance item).

### Invariant 3 — `GDPR` Art. 35 DPIA Escalation Trigger (`H1`)
Screen every design processing personal data against EDPB high-risk criteria:
1. Evaluation, scoring, or profiling with legal or similarly significant effects,
2. Automated decision-making with significant impact,
3. Systematic monitoring of users or public spaces,
4. Sensitive or special-category personal data (health, biometrics, financial vulnerability, minors),
5. Large-scale data processing,
6. Matching or combining datasets across distinct purposes,
7. Data concerning vulnerable subjects,
8. Innovative technologies or organizational solutions with uncertain privacy impact,
9. Processing that prevents data subjects from exercising a right or using a service/contract.

Whenever **`>= 2` criteria trigger** (or statutory high-risk processing applies), mark **`DPIA_REQUIRED (H1)`** as a blocking pre-launch gate owned by human legal/privacy stakeholders.

### Invariant 4 — Cryptographic Protocol and Constant-Time Side-Channel Boundaries
- Mandate standard, vetted cryptographic constructions (authenticated encryption such as AES-GCM or ChaCha20-Poly1305, modern memory-hard password KDFs, TLS 1.3+, explicit algorithm allowlists for JWT/signatures rejecting `none` and key-type confusion, KMS-backed key rotation and envelope encryption).
- Require **constant-time comparison** for HMACs, API tokens, webhook signatures, and password/secret verifiers, and uniform error responses/timings across auth lookup paths to eliminate timing and padding oracles.
- Flag any custom cryptographic protocol, key-exchange handshake, or custom secret-handling hot path for specialist cryptographic review and formal/side-channel verification (for post-code security diff checks, hand off to `evidence-review`'s `references/lens-security-diff.md` and `spec-tdd`'s `references/security-rls-authz.md` if installed).

### Invariant 5 — Multi-Tenant AuthZ and AI/RAG Tenant-ACL Isolation
- Enforce tenant and object-level authorization at the **storage or data-access boundary** (e.g., parameterized tenant predicates plus non-superuser database RLS where supported) rather than relying solely on UI filtering or application prompt instructions.
- For AI/ML and RAG architectures:
  - Index tenant/ACL security principals directly alongside vector/chunk metadata and apply **pre-retrieval ACL filtering** (never post-filter top-k results after cross-tenant retrieval or leak counts/scores).
  - Isolate untrusted retrieved documents from system control instructions and restrict tool/action permissions to the calling user's least-privilege scope (indirect prompt-injection containment).
  - Scope embedding caches, semantic caches, and fine-tuning/eval datasets strictly by tenant and consent boundary.

**Done when:** Critical control loops cover both `STPA` 4-UCA and `FMEA` Action Priority (`H/M/L`, zero `RPN`), trust boundaries pair `STRIDE` + `LINDDUN`, `GDPR` Art. 35 DPIA triggers are screened for `H1`, and crypto/RAG tenant-ACL invariants are locked into the design.

# PRR/ORR Verdict Precedence, SPOF Cut Sets, Supply Chain & Accessibility Launch Gates

Use this reference in a fresh context window (or clean-reset sequential pass) when preparing or evaluating an early-engagement Production Readiness Review (PRR), AWS Well-Architected / Operational Readiness Review (ORR), supply-chain gate, or accessibility launch gate.

## 1. Early-Engagement Lifecycle, Review Reconciliation & On-Call Acceptance

Run PRR/ORR starting at design and pre-staging milestones rather than as a launch-eve rubber stamp:

- **Two-phase handoff & upstream reconciliation:** In **Author Mode**, assemble the readiness dossier (approved ADR revision, SLI/SLO definitions, alert/runbook links, redacted IaC plan summary, digest-bound supply-chain receipts, rollback/restore receipts, open risks). In **Fresh-Context Evaluation Mode**, inspect repository code, CI configs, and primary receipts directly — and reconcile upstream `evidence-review` outputs (confirmed defect severities, uninspected scope, and **every open `UNVERIFIED_RUNTIME` probe** mapped to a named owner, deployed artifact digest, and expected result) before recommending `Go`.
- **Named on-call support acceptance:** For services requiring operational support, include one receipt naming the owning on-call team, coverage and escalation path, verified paging/alert delivery test, and first-response privileges (or record an explicit N/A rationale pointing to an existing support arrangement). Launch readiness is incomplete if pages route to an unowned or unreachable escalation path.
- **Prune inapplicable domains explicitly:** Exclude domains that do not apply to the target workload (for example, browser accessibility on a headless internal worker, or stateful PITR restore on a purely stateless cache-less proxy) and log a one-line rationale for each exclusion. Never pad checklists with irrelevant `N/A` passes to inflate completion percentages.

## 2. Priority-Ordered Max-Risk Verdicts (Zero Ordinal Averaging)

Never average ordinal `1-5` readiness ratings into a composite score: category labels carry no defined interval spacing, so recoding an ordinal scale shifts arithmetic means and lets a strong dashboard mask a missing restore drill or unmitigated SPOF. Track **Evidence Status** (`Verified-Pass` / `Missing` / `Verified-Fail`), **Risk Tier** (`Low` / `Standard` / `High` / `Blocking`), **Evaluator Recommendation**, and **`H1` Human Decision + Receipt** separately:

| Tier | Criteria | Launch Effect |
| :--- | :--- | :--- |
| **`Low`** | Evidence verified passing; failure impact bounded and self-healing | Clear for launch |
| **`Standard`** | Minor operational gap with documented workaround and tracked post-launch ticket | Clear with tracked follow-up |
| **`High`** | Material reliability, security, rollback, or cost risk | Must be mitigated and verified passing, OR carry a policy-permitted `H1` `Exception` |
| **`Blocking`** | Confirmed non-waivable legal/statutory violation, failed mandatory objective (e.g., restore drill breaching RTO/RPO, broken `N-1` consumer, digest mismatch, destructive unintended IaC change), or unmitigated critical-path SPOF | `No-Go` unless resolved (or, strictly for policy-waivable technical blockers, covered by an authorized `H1` `Exception`) |

- **Overall readiness class = maximum risk tier across all applicable domains.**
- **Mutually exclusive, priority-ordered launch verdicts (evaluate strictly in order):**
  1. **`No-Go`:** Any confirmed **non-waivable legal/regulatory violation** lacking a verified legal basis/exemption, OR any **failed mandatory objective** (including a restore drill exceeding target RTO/RPO, a broken `N-1` consumer, an unintended destructive IaC replacement, or an artifact-digest mismatch), OR any unmitigated `Blocking` finding without an authorized exception. **Internal management waivers can NEVER override applicable statutory or legal obligations.**
  2. **`Defer`:** Zero `No-Go` failures, but required verification proof is missing or stale (open launch-blocking `UNVERIFIED_RUNTIME` probe, unexecuted mandatory restore or load-hysteresis drill, pending AT evaluation) — unless local policy explicitly makes that missing proof `No-Go`.
  3. **`Exception`:** Zero non-waivable legal/statutory blockers and zero unaddressed `No-Go` failures; applies strictly to **policy-permitted waivable `High`/`Blocking` risks** with a **named `H1` approver distinct from the service author**, written risk rationale, compensating control, tracking issue, and hard calendar expiry date. A refused, expired, or unauthorized waiver automatically reverts to `No-Go`.
  4. **`Go`:** Zero `Blocking` findings, zero unmitigated or unwaived `High` findings (every `High` control verified **passing** by primary code, CI, or fresh staging receipt — a receipt confirming a failure is NEVER `Go`!), zero open launch-blocking `UNVERIFIED_RUNTIME` probes, and on-call support accepted.

## 3. Fault Tree Analysis (FTA), Minimal Cut Sets & Common-Cause Dependencies

For each critical user journey, build a top-down Fault Tree where the top event is SLO-breaching unavailability, silent data corruption, or unrecoverable data loss:

1. Decompose the top event through `AND` (redundant components must fail together) and `OR` (any single failure triggers the top event) gates down to infrastructure, data, identity, network, certificate, secret, and human-operator leaves.
2. Enumerate the **minimal cut sets** — every sufficient set of basic events that has **no sufficient proper subset** (minimal cut sets may have different sizes, e.g., `{A}` and `{B, C}` for `A OR (B AND C)`).
3. **Inspect shared dependencies & common-cause failures:** Two nominally redundant replicas sharing a single identity provider, DNS zone, KMS key, control plane, or deployment pipeline still share a 1-element cut set. Re-evaluate the tree after adding redundancy, document evidence for any assumed independence, and test at least one correlated failure on claimed redundant paths.
4. **Treat every 1-element minimal cut set as a SPOF** (single-node DB/queue with no tested failover, synchronous non-critical third-party API without degradation, single expiring TLS cert/secret without automated renewal and alerting, single operator holding deploy/rollback/KMS break-glass authority) and resolve via genuine redundancy, graceful degradation, or documented `H1` risk acceptance. For upstream pre-code threat/safety modeling, load `system-architect`'s `references/threat-stpa-fmea-models.md` if installed; otherwise list critical hazards and trust boundaries directly.

## 4. Digest-Bound Supply-Chain (`SLSA` / `SBOM` / `VEX` / Native ABI) & License Gate

Verify build provenance, artifact identity, and license terms deterministically with applicable repository `V0` tools (never treating document generation alone as verification):

- **CI workflow hardening:** Pin third-party CI actions, reusable workflows, build plugins, and container base images to immutable full commit SHAs or content digests (never mutable `@v1` or `:latest` tags). Enforce explicit job timeouts and least-privilege token permissions using applicable CI linters.
- **Digest-bound provenance (`SLSA`), `SBOM`, `VEX`, & native ABI:**
  - Verify the **exact deployed candidate artifact digest** against the SLSA provenance attestation's subject digest, trusted signature/identity root, expected builder, and source/build policy for the declared SLSA track and level. Include an **artifact-digest mismatch negative control** so a valid attestation for build A cannot approve digest B.
  - Bind the machine-readable SBOM (`SPDX` or `CycloneDX`) and every versioned product/component **VEX** statement to that exact candidate digest. Record truthful OpenVEX/CISA statuses (`affected`, `fixed`, `under_investigation`, or `not_affected` with specific justification — never defaulting CVEs toward `not_affected`).
  - For native C/Rust/C++ shared libraries or SDKs, bind the verified target-triple ABI diff and precompiled `N-1` consumer pass receipt to the same promoted artifact digest (loading `stack-rust`'s `references/unsafe-ffi-formal.md` or `stack-c-cpp`'s `references/unsafe-ffi-formal.md` in a dedicated slice if installed; otherwise verify target binary digest and `N-1` execution directly).
- **License & `SPDX` compliance gate:** Resolve actual license expressions (`AND`/`OR`/`WITH` operators, exceptions, notices) from artifacts, manifests, and license files when lockfiles lack them:
  - Preserve the SPDX distinction between `NOASSERTION` (insufficient metadata/conclusion), `NONE` (affirmative absence of license), and valid custom `LicenseRef-*` grants.
  - Distinguish **copyleft conveyance** (`GPL`), **modified network-interaction obligations** (`AGPL` §13), and **source-available licenses outside OSI open source** such as `SSPL` (which can trigger service-side obligations on hosted services even without distributing linked binaries). Route actual deployment, distribution, and hosted-service facts to `H1` legal review and verify required third-party notices ship with the release.

## 5. Accessibility (`WCAG` / `WCAG-EM` / Legal Scope) Launch Gate & `H1` Handoff

For any user-facing web, mobile, or client launch (prune explicitly for internal headless services):

1. **Declare scope and applicable law FIRST:** Identify covered entity type, product/service category, geography, compliance date, legal exemptions, and required technical standard before scoring:
   - US **ADA Title II** applies to covered US state/local public entities and adopts **WCAG 2.1 AA** (DOJ compliance dates: April 26, 2027 for entities >= 50,000 population; April 26, 2028 for smaller entities and special district governments).
   - EU **EAA (Directive 2019/882)** applies by Article 2 product/service scope, national transposition, and statutory exemptions.
   - Distinguish **WCAG 2.2 AA** adopted as an engineering quality target from legally mandated baselines; never apply public-entity mandates blindly to unrelated private services.
2. **Deterministic automated & browser pre-checks:** Run automated WCAG checks across supported themes and interactive overlays, alongside keyboard-only traversal, non-obscured focus, **SC 1.4.4 (`200%` text resize)** and **SC 1.4.10 (`320 CSS px` width / `256 CSS px` height reflow with essential 2D exceptions)** tested separately, plus RTL mirroring where RTL locales are supported. Load `stack-web-ui`'s `references/a11y-rendering.md` (and `spec-tdd`'s `references/a11y-visual-journeys.md` in a test slice) if installed; otherwise verify directly in a real browser engine.
3. **Automated scan limits & `H1` WCAG-EM handoff (`UNVERIFIED_RUNTIME`):** Automated scanners detect only a subset of accessibility barriers (for example, Deque reported 57.38% of *issue instances* detected automatically in its audited HTML sample) and never certify legal or WCAG conformance alone. Use **WCAG-EM 2.0** (W3C Group Note) scoping, representative sampling, complete-process assistive-technology testing (screen readers, voice/switch/keyboard), and representative real-user evaluation scoped to the target journeys; route to `H1` and keep unexecuted evaluations `UNVERIFIED_RUNTIME`.

## Done When

1. Applicable PRR/ORR domains carry evidence status, max-risk tier, and priority-ordered verdicts (`No-Go` > `Defer` > `Exception` > `Go`); inapplicable domains list pruning rationales; upstream `evidence-review` defects and `UNVERIFIED_RUNTIME` probes are reconciled; and on-call support acceptance is recorded.
2. Every 1-element FTA minimal cut set (including common-cause shared dependencies) is eliminated, degraded gracefully, or formally accepted by `H1`.
3. Provenance attestations, SBOMs, truthful VEX statuses, and (when native) ABI/`N-1` consumer receipts are verified against the exact deployed artifact digest; licenses preserve `SPDX`/source-available distinctions; and jurisdiction-scoped accessibility / `WCAG-EM` checks are handed off to `H1` as `UNVERIFIED_RUNTIME` where unexecuted.

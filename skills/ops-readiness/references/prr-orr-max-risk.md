# PRR/ORR Max-Risk Tiering, SPOF Cut Sets, Supply Chain & Accessibility Launch Gates

Use this reference in a fresh context window (or clean-reset sequential pass) when preparing or evaluating an early-engagement Production Readiness Review (PRR), AWS Well-Architected / Operational Readiness Review (ORR), supply-chain gate, or accessibility launch gate.

## 1. Early-Engagement Lifecycle & Explicit Denominator Pruning

Run PRR/ORR starting at design and pre-staging milestones rather than as a launch-eve rubber stamp:

- **Two-phase handoff:** In **Author Mode**, assemble the readiness dossier (architecture links, SLI/SLO definitions, alert/runbook links, IaC plan output, rollback/restore receipts, open risks). In **Fresh-Context Evaluation Mode**, inspect repository code, CI configs, and primary receipts directly without trusting author summaries alone.
- **Prune inapplicable domains explicitly:** Exclude domains that do not apply to the target workload (for example, browser accessibility on a headless internal worker, or stateful PITR restore on a purely stateless cache-less proxy) and log a one-line rationale for each exclusion. Never pad checklists with irrelevant `N/A` passes to inflate completion percentages.

## 2. Max-Risk Dimension Tiering (Zero Ordinal Averaging)

Ordinal `1-5` readiness ratings cannot be validly averaged (Fenton Theorem 1): a `5/5` dashboard score never compensates for a `1/5` missing backup restore or unmitigated SPOF. Evaluate each applicable domain independently into four tiers:

| Tier | Criteria | Launch Effect |
| :--- | :--- | :--- |
| **`Low`** | Evidence verified; failure impact bounded and self-healing | Clear for launch |
| **`Standard`** | Minor operational gap with documented workaround and tracked post-launch ticket | Clear with tracked follow-up |
| **`High`** | Material reliability, security, rollback, or cost gap lacking runtime proof | Requires mitigation or `H1` `Exception` before launch |
| **`Blocking`** | Unmitigated SPOF on critical path, destructive IaC/rollback gap, missing restore proof for stateful launch, or statutory blocker | Automatic `No-Go` until resolved or formal `H1` `Exception` |

- **Overall readiness class = maximum risk tier across all applicable domains** (never an arithmetic mean or weighted point score).
- **Four explicit launch verdicts:**
  - **`Go`:** Zero `Blocking` findings; every `High`-risk control backed by primary code, CI, or dated staging receipts.
  - **`No-Go`:** One or more unresolved `Blocking` findings.
  - **`Defer`:** Key runtime evidence (load hysteresis, restore drill, assistive-tech audit) is pending (`UNVERIFIED_RUNTIME`) and launch waits for execution.
  - **`Exception`:** Time-bounded waiver requiring a **named `H1` approver distinct from the service author**, written risk rationale, compensating control, tracking issue, and hard calendar expiry date.

## 3. Fault Tree Analysis (FTA) & 1-Element SPOF Cut Sets

For each critical user journey, build a lightweight top-down Fault Tree where the top event is SLO-breaching unavailability, silent data corruption, or unrecoverable data loss:

1. Decompose the top event through `AND` (redundant failover required to fail together) and `OR` (any single component failure triggers the top event) gates down to infrastructure, data, identity, network, certificate, secret, and human-operator leaves.
2. Enumerate the **minimal cut sets** (smallest combinations of basic events that cause the top event).
3. **Treat every 1-element minimal cut set as a SPOF:**
   - Single-AZ/single-node primary database or queue with no tested failover.
   - Synchronous dependency on a non-critical third-party API, feature-flag host, or identity provider without cached fallback or circuit-breaker degradation.
   - Single expiring TLS certificate, signing key, or rotated secret without automated renewal and pre-expiry alerting.
   - Single operator holding deploy, rollback, or KMS break-glass authority.
4. Resolve each 1-element cut set via redundancy (`AND` gate), graceful degradation, or documented `H1` risk acceptance. For upstream pre-code threat and safety modeling (`STPA`, `FMEA`, `STRIDE`), load `system-architect`'s `references/threat-stpa-fmea-models.md` if installed.

## 4. Supply-Chain (`SLSA` / `SBOM` / `VEX` / SHA-Pinned CI) & FOSS `SPDX` Gate

Verify build and dependency provenance deterministically with repository `V0` scanners before launch:

- **CI workflow hardening:** Pin all third-party CI actions, reusable workflows, build plugins, and container base images to immutable full commit SHAs or content digests (never mutable `@v1` or `:latest` tags). Enforce explicit job `timeout-minutes` and least-privilege token permissions; verify with repo `V0` CI linters (`actionlint`, `zizmor`, OpenSSF Scorecard).
- **Artifact provenance (`SLSA`), `SBOM`, & `VEX`:** Emit build provenance attestations (`SLSA`) and machine-readable SBOMs (`SPDX` or `CycloneDX`) for shipped binaries/containers. Track critical/high CVEs with `VEX` (Vulnerability Exploitability eXchange) statements documenting non-affected call paths rather than blanket scanner ignores.
- **FOSS `SPDX` license gate:** Inspect normalized `SPDX` license expressions across direct and transitive lockfiles before public or commercial release:
  - Flag missing/unrecognized licenses (`NONE`, `NOASSERTION`) and non-standard custom terms (such as source-available, non-commercial, or AI/evaluation restrictions).
  - Flag strong copyleft obligations (`GPL`, `AGPL`, `SSPL`) in linked or distributed artifacts for `H1` legal/owner review; confirm required third-party notices ship with the release.

## 5. Accessibility (`WCAG-EM` / `EAA` / `ADA Title II`) Launch Gate & `H1` Handoff

For any user-facing web, mobile, or client launch (prune explicitly for internal headless services):

1. **Automated & deterministic pre-checks:** Confirm automated WCAG 2.2 AA rule scans pass across light and dark themes and interactive overlays (modals, drawers, validation banners), alongside keyboard-only traversal, non-obscured focus, `200%` zoom without horizontal overflow, and RTL mirroring. Load `stack-web-ui`'s `references/a11y-rendering.md` and `spec-tdd`'s `references/a11y-visual-journeys.md` if installed; otherwise verify directly in a real browser engine.
2. **Automated scan boundary (`UNVERIFIED_RUNTIME`):** Automated accessibility engines miss roughly `43%-70%` of distinct WCAG barriers. Never certify `WCAG-EM`, European Accessibility Act (`EAA`), or `ADA Title II` compliance from automated scans alone.
3. **Mandatory `H1` launch handoff:** Route real assistive-technology evaluation (screen readers such as VoiceOver/NVDA/JAWS, voice control, switch/keyboard ergonomics, reading-order coherence) and `10 +/- 2` real-user usability testing on complex user journeys to `H1`, recording open conformance gaps as `UNVERIFIED_RUNTIME` until signed off.

## Done When

1. Applicable PRR/ORR categories carry primary-evidence max-risk tiers and inapplicable categories list explicit pruning rationales.
2. Every 1-element FTA minimal cut set is either eliminated, degraded gracefully, or formally accepted by `H1`.
3. SHA-pinned CI, SBOM/SLSA/VEX, and `SPDX` license checks are verified via repo `V0` tools, and `WCAG-EM` / assistive-tech / `10 +/- 2` usability checks are handed off to `H1` as `UNVERIFIED_RUNTIME` where unexecuted.

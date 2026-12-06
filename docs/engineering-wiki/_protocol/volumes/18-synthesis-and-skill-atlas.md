# Volume 18 Charter — Cross-Cutting Synthesis, Laws Atlas, Postmortems & Skill Blueprints

- **Target Directory:** `18-synthesis-and-skill-atlas/`
- **Execution Role:** Executed strictly via `roles/synthesizer.md` (NOT `roles/researcher.md`).
- **Domain Mission:** Synthesize verified knowledge across Volumes `00–17` into four cross-cutting atlases unifying laws vs debunked myths, forensic failure archetypes, recurring first-principles invariants (with explicit breakdown boundaries), and a deduplicated, evidence-ranked **Master Skill-Extraction Architecture**.

## Core Questions
1. Which famous engineering "laws" are formally proved theorems, which are bounded empirical regularities, and which are debunked folklore?
2. Which root failure mechanisms recur across landmark historical and modern incidents (from Therac-25 and Ariane 5 to config-push outages, RLS leakage, and agent prompt injection)?
3. Which first-principles invariants recur across multiple engineering domains — and under what exact assumptions does each cross-domain analogy fail?
4. Which deduplicated, evidence-backed Agent Skill packs offer the highest verified leverage, separating observed failures from hypothesized scenarios?

## Synthesis Atlases (4 Core Atlases; Targeted Section & Evidence-Card Retrieval Only)
1. **`01-laws-theorems-heuristics-and-debunked-myths.md`:** Master epistemic audit classifying famous laws, proved theorems, empirical regularities, heuristics, and debunked folklore across Volumes `00–17` (citing `[<DossierID>:S<n>]` and reading owning Section 2/5/9 passages directly for exact validity boundaries).
2. **`02-canonical-failure-modes-and-postmortem-atlas.md`:** Cross-domain forensic atlas mapping landmark failures and modern archetypes (Therac-25, Ariane 5 Flight 501, Mars Climate Orbiter, Knight Capital, Heartbleed, Log4Shell, XZ Utils, Boeing 737 MAX MCAS, config-push outages, metastable cascades, multi-tenant RLS leakage, injected agent loops) back to single-owner invariants across Volumes `00–17`.
3. **`03-cross-domain-invariants-and-mental-models.md`:** Unifying first-principles abstractions recurring across physics, hardware, OS, compilers, databases, distributed systems, SaaS, safety, security, HCI, and AI (locality, indirection, invariants, queueing/backpressure, isolation, idempotency, feedback stability, information hiding, fail-closed design, falsifiability) — recording **at least one explicit assumption under which each cross-domain transfer fails**.
4. **`04-master-skill-extraction-architecture.md`:** Starts from the validator-generated `_meta/SKILLS.tsv` (never manual scraping), deduplicates candidates across Volumes `00–17`, preserves `RED Status` (`observed-in-source` vs `hypothesized`) and `[<DossierID>:S<n>]` backing, distinguishes **reading prerequisites** from **skill-to-skill execution dependencies**, adds one trigger near-miss and observable pass condition per skill, and ranks packs strictly on stated evidence and criteria.

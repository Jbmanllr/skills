# Playbook: Dossier Format Contract (Load ONLY in Step 2 — Format-Last)

- **Trigger:** Read ONLY after Step 1 freeform discovery and `_meta/evidence/<ID>.md` are complete.
- **Freedom Principle:** Keep the 9 numbered top-level headings below so the wiki stays uniformly navigable and mechanically verifiable. Inside each section, choose the sharpest domain-native format (equations, diagrams, matrices, spec excerpts). Any section that genuinely does not apply to a purely formal/historical topic may state `N/A — <one-line reason>` instead of inventing filler. Never pad to hit a length target.

---

## Required Header Block
```markdown
# <Canonical Dossier Title>

- **Dossier ID:** `<VOL>-<NN>`
- **Volume:** [Volume <VOL> — <Volume Name>](./README.md)
- **Status:** `drafted`
- **Last Verified:** `<YYYY-MM-DD from system clock, or pending>`
- **Last Refreshed:** `<YYYY-MM-DD or N/A>`
- **Evidence Pack:** [`_meta/evidence/<VOL>-<NN>.md`](../_meta/evidence/<VOL>-<NN>.md)
- **Exclusive Ownership:** <Topics owned exclusively by this dossier>
- **Deferred / Cross-Linked Topics:** <Adjacent topics owned elsewhere with relative links>
```
*(Tier 0 updates `- **Status:**` and `Last Verified` atomically alongside `_meta/MANIFEST.json`.)*

---

## Required Sections (`## 1.` through `## 9.`; Optional `## 10. Change Log` on Refresh)

### `## 1. Core Mental Model & Governing Invariants`
Problem class, core abstractions, and load-bearing invariants. Add a compact Mermaid diagram only when it clarifies structure or trade-offs better than prose.

### `## 2. Foundational Principles, Formal Models & Authoritative Standards`
First principles, formal definitions with exact model assumptions, and normative standards/specifications. Cite inline with `[S#]` (and claim qualifiers `[Contested]`, `[Folklore/Debunked]`, `[Heuristic/Consensus]`, or `[Unverified]` only where applicable; source-level provenance stays in the Evidence Pack and Section 9).

### `## 3. Empirical Evidence Base & Landmark Literature`
Structured table of verified studies, replications, and canonical benchmarks (or `N/A — <reason>` for purely formal/mathematical topics):
`| Ref | Source (Author, Year, Venue) | Provenance & Depth | Study Design & n | Key Finding / Bound | Replication & Validity Caveats |`

### `## 4. Engineering Trade-Offs, Thresholds & Decision Matrix`
`| Option / Approach | Optimal Regime & Preconditions | Costs & Failure Regime | Verification Signal | Primary Ref |`

### `## 5. Canonical Failure Modes, Anti-Patterns & Debunked Folklore`
- Concrete failure mechanisms, observable failure symptoms, and primary postmortems/incidents `[S#]`.
- Popular engineering folklore audited strictly against primary evidence (`[Folklore/Debunked]` or `[Contested]`).

### `## 6. Verification, Measurement & Falsification Methods`
Formal, static, dynamic, empirical, and operational methods for proving or falsifying properties in this domain — plus metric pathologies and Goodhart traps.

### `## 7. Contested Debates, Open Problems & [Unverified] Gaps`
- Active disagreements with strongest primary evidence per side (`[Contested]`).
- Unsolved frontier problems.
- Explicit bullets listing every `[Unverified]` claim or paywalled/unretrievable primary source.

### `## 8. Skill-Extraction Blueprint`
*(Planning surface only — never author `SKILL.md` here. Maximum 5 high-signal rows; write `No skill candidates — <reason>` if none are empirically warranted.)*
`| Candidate Skill Slug | Atomic Trigger Boundary | Core Invariants | Observable RED Failure | RED Status | Backing [S#] | Verification Gate | Non-Goal Guardrail |`
- `RED Status`: strictly `observed-in-source` (documented failure/incident/study) or `hypothesized` (proposed scenario; never presented as empirical proof).

### `## 9. Primary Source Bibliography`
Numbered canonical references (`[S1]`, `[S2]`, ...) matching `_meta/evidence/<ID>.md` 1-to-1: Author(s)/Org, Year, Title, Venue/Standards Body, verified identifier (DOI / arXiv / RFC / ISO / pinned Git tag+SHA / verified URL / ISBN), Provenance Class, and Inspection Depth.

*(Volume `18` synthesis atlases follow `roles/synthesizer.md`, citing `[<DossierID>:S<n>]` without inventing local depth tags.)*

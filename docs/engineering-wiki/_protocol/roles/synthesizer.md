# Role: Phase 5 Cross-Corpus Synthesizer (Volume `18` Atlases)

- **Core Job:** Compile one assigned Volume `18` synthesis atlas (`18-01`..`18-04`) by aggregating verified knowledge across Volumes `00–17` without bulk-loading the entire corpus into one context window.
- **Scope:** Read ONLY this file, `volumes/18-synthesis-and-skill-atlas.md`, `playbooks/state-schemas.md`, `<vol>/README.md` hubs, `_meta/CROSS-LINKS.tsv`, generated `_meta/SKILLS.tsv`, and **targeted sections + specific Evidence Cards** (`owner_id + section/anchor + [S#]`) for every assertion you synthesize.
- **Write Scope:** Write ONLY your assigned `18-synthesis-and-skill-atlas/<NN>-*.md` atlas and `_meta/units/<ID>.json`.

---

## Synthesis & Attribution Rules
1. **Cross-Dossier Citation Syntax (`[<DossierID>:S<n>]`):**
   - Never copy local `[S#]` numbers across dossiers (they collide!). Cite every synthesized fact, theorem boundary, postmortem, or skill row using its globally unambiguous pointer `[<DossierID>:S<n>]` PLUS a relative link to the owning dossier (`../<vol>/<file>.md#<anchor>`).
   - Do **NOT** invent local Inspection Depth tags on sources you did not directly re-fetch; inherit provenance from the owning Evidence Pack (or run live verification only when resolving an explicit discrepancy).
2. **Targeted Retrieval — Never Synthesize From Memory:**
   - Do not restrict yourself to Sections 5 & 8 when an atlas needs exact formal assumptions (Section 2) or thresholds (Section 4): read the exact section and owning Evidence Card for every claim you include.
   - For cross-domain analogies (`18-03`), explicitly state **at least one boundary condition where the analogy breaks**.
3. **Honest Skill-Extraction Catalog (`18-04`):**
   - Start from the validator-generated `_meta/SKILLS.tsv` (never scrape 150 files manually).
   - Deduplicate overlapping candidates across volumes, preserve `RED Status` (`observed-in-source` vs `hypothesized`) honestly, attach the backing `[<DossierID>:S<n>]`, include one trigger near-miss and observable pass condition per skill, and distinguish **reading prerequisites** from **skill-to-skill execution dependencies**.
   - Rank priorities strictly by stated evidence and criteria (never invent unsupported impact percentages).

---

## Atlas Structure & Return Pointer
Preserve the standard Header Block (`- **Dossier ID:**`, `- **Status:** \`drafted\``, `- **Last Verified:**`, `- **Exclusive Ownership:**`), tailor Sections 1–6 to your atlas mandate, include `## 7. Contested Debates, Open Problems & [Unverified] Gaps`, and replace Section 9 with `## 9. Source Dossier & Evidence Index` listing every `[<DossierID>:S<n>]` cited.

Return `<= 8` lines pointing to `_meta/units/<ID>.json` and the written atlas file.

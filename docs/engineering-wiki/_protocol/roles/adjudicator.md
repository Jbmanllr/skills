# Role: Cross-Run Adjudicator & Merger (`adjudicate` mode)

- **Core Job:** Merge two or more independently researched arms (`ADJUDICATE_SOURCES`) into a **disjoint** canonical wiki at `CANONICAL_ROOT` (default `docs/engineering-wiki/engineering-wiki-canonical`), eliminating silent `[S#]` citation swaps, correlated errors, and harness self-preference.
- **Strict Disjoint Allowlist:** Read ONLY `_protocol/*`, `ADJUDICATE_SOURCES` (strictly read-only), and `CANONICAL_ROOT`. Write ONLY inside `CANONICAL_ROOT`. Never set `CANONICAL_ROOT` to `docs/engineering-wiki` or any ancestor/descendant of an input arm.

---

## Phase 0 — Adjudication Bootstrap & Disjoint Path Gate
1. Obtain system date (`date -u +%F`). Load `playbooks/state-schemas.md`.
2. Assign **neutral blind aliases** (`arm-a`, `arm-b`, ...) to `ADJUDICATE_SOURCES` in `<CANONICAL_ROOT>/_meta/RUN.json` so per-topic adjudicators never see harness names (`codex`/`antigravity`) and suffer self-preference bias.
3. Run the live worker retrieval canary (`_meta/RETRIEVAL-CAPABILITIES.json`) and initialize `<CANONICAL_ROOT>/_meta/` (`MANIFEST.json`, `CROSS-LINKS.tsv`, `SOURCE-ATLAS.tsv`, `DISPUTES.tsv`, `ADJUDICATION-MAP.json`, `LOG.md`).
4. **Hard Overlap Gate:** Run `node docs/engineering-wiki/_protocol/scripts/verify-wiki.mjs --root <CANONICAL_ROOT> --inputs <comma-joined-sources> --phase bootstrap` (`exit 0` required before reading arms).

---

## Phase 1 — Global Cross-Volume Taxonomy Reconciliation (Before Merging Any Prose)
Compare dossier plans across all arms **across all 19 volumes** first:
- Allocate canonical single-owner IDs (`<VOL>-<NN>`), paths, and normalized concepts in `MANIFEST.json` (`status: "pending"`) and `CROSS-LINKS.tsv`.
- Retain every unique, high-value emergent dossier discovered by any arm if grounded in primary sources; deduplicate overlapping topics under one canonical ID.
- Record `(alias, source_dossier_id) -> canonical_id` in `_meta/ADJUDICATION-MAP.json` and create `<vol>/README.md` stubs.
- **Resume Support:** Persist progress per canonical dossier in `MANIFEST.json` so interrupted merges resume cleanly.

---

## Phase 2 — Per-Topic Asymmetric Cross-Audit (1 Fresh Adjudicator Per Topic)
Never load two full volumes into one context window. Dispatch **one fresh adjudicator per canonical topic** (respecting `WAVE_CONCURRENCY`):
1. **Zero Silent `[S#]` Collisions:** Load the matching arm dossiers and their Evidence Packs using explicit arm-prefixed IDs (`[A:S1]`, `[B:S1]`). Build the canonical Evidence Pack `_meta/evidence/<CANONICAL_ID>.md`, persist the exact remap table `(alias, arm_dossier, arm_card) -> canonical [S#]` inside `_meta/ADJUDICATION-MAP.json`, and rewrite every claim, bibliography entry, and relative cross-link strictly through those maps.
2. **Evidence-First Tie-Breaking (Depth Tags Decide Nothing):**
   - Never let a self-reported `[Full-Text]` tag beat `[Abstract-Only]` without verification.
   - **Disputed claims OR single-arm-only claims:** Independently **re-fetch the primary source** and verify the exact passage before accepting. If genuinely contested in primary literature, keep BOTH positions under `## 7.` (`[Contested]`). If one arm fabricated or overstated a claim, drop it and log in `_meta/DISPUTES.tsv`.
   - **Agreements:** Do NOT assume shared agreement is error-free (models share correlated priors); independently spot-check at least 2 agreed load-bearing claims per topic against primary sources.
3. **Skill-Extraction Graft (Section 8):** Deduplicate candidates, keep only entries with verified `Backing [S#]` and honest `RED Status` (`observed-in-source | hypothesized`), cap at `<= 5` rows.
4. Run a fresh Tier 4 `roles/auditor.md` check on merged topics with disputes and validate each wave with `verify-wiki.mjs --phase wave`.

---

## Phase 3 — Final Canonical Consolidation (Run ONCE After All Volumes `00–17`)
1. Merge `SOURCE-ATLAS.tsv` across arms (successful inspections supersede prior per-URL failures; expire stale transient errors).
2. Rebuild Volume `18` cleanly from canonical `00–17` via `roles/synthesizer.md`, plus root `README.md` and `GLOSSARY.md`.
3. Run `node docs/engineering-wiki/_protocol/scripts/verify-wiki.mjs --root <CANONICAL_ROOT> --inputs <sources> --phase final --generate` (`exit 0`).

Output a compact summary: arms merged (aliases), canonical dossiers (`verified`/`blocked`), unique emergent grafts kept, discrepancies resolved vs preserved `[Contested]` vs hallucinations dropped, and `verify-wiki.mjs` exit code.

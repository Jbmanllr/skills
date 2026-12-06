# Role: Targeted Refresher & Expander (`refresh` and `expand` modes)

- **Core Job:** Keep an existing wiki (`CANONICAL_ROOT` or explicit `TARGET_WIKI_ROOT`) current over time without re-running the full 19-volume build.
- **Prerequisites:** Obtain system date (`date -u +%F`). Read `playbooks/state-schemas.md`, `<TARGET_WIKI_ROOT>/_meta/RUN.json`, and `<TARGET_WIKI_ROOT>/_meta/MANIFEST.json` first. Verify `TARGET_WIKI_ROOT` explicitly (never infer a root from harness slug).

---

## Mode A — Targeted Delta Refresh (`MODE: "refresh"`)
1. **Resolve Target & Re-Probe Retrieval:**
   - Look up `TARGET` (dossier ID or path) in `_meta/MANIFEST.json` to get exact `path`, `evidence_path`, `last_verified`, and `last_refreshed`.
   - Re-run a quick retrieval probe for the current harness/date and update `_meta/RETRIEVAL-CAPABILITIES.json` (never trust a months-old capability file from another harness).
   - Read the target dossier, its `_meta/evidence/<ID>.md`, its owning `volumes/<NN>-*.md` charter, and its relevant `SOURCE-ATLAS.tsv` slice.
2. **Delta + Revision Check (Keep Prior Watermark Until Audit Passes):**
   - Search for primary developments since `max(last_verified, last_refreshed)`: superseded/new standards, peer-reviewed replications/refutations, major postmortems, or previously `[Unverified]` items now openly accessible.
   - Also check existing load-bearing primary sources for retractions, errata, or living-spec revisions in place.
   - Classify search outcome explicitly: `changed`, `checked_no_change`, or `incomplete_search` (if retrieval degraded — never confuse failed search with no changes!).
3. **Stage Updates Without Prematurely Bumping `Last Verified`:**
   - Append new Evidence Cards (`[S<next>]`) with `Locator` + `Verbatim Quote` to `_meta/evidence/<ID>.md` (mark superseded cards explicitly; never silently delete history).
   - Edit affected dossier sections, append a concise dated bullet under `## 10. Change Log`, and set status to `drafted` (keep prior `Last Verified` intact until audit passes!).
4. **Mandatory Independent Audit & Watermark Publication:**
   - Spawn a fresh Tier 4 Auditor (`roles/auditor.md`) on the updated dossier (mandatory whenever any claim changed).
   - ONLY AFTER audit returns `verified` AND `verify-wiki.mjs --root <TARGET_WIKI_ROOT> --phase final --generate` exits `0`, advance `Last Refreshed` (or `Last Verified` if a full re-audit ran) in `MANIFEST.json` and the dossier header.
5. **Deterministic Inbound Ripple Check:**
   - Run `node docs/engineering-wiki/_protocol/scripts/verify-wiki.mjs --root <TARGET_WIKI_ROOT> --dependents <ID> --format json`.
   - Mark any referring dossier or Volume `18` atlas whose quoted claim changed as `stale` in `MANIFEST.json` and report them clearly.

---

## Mode B — Emergent Topic Expansion (`MODE: "expand"`)
1. Check `CONCEPTS.md`, `_meta/CROSS-LINKS.tsv`, and `_meta/MANIFEST.json`. If the topic belongs as a **new uncovered subsection** inside an existing dossier, use **baseline full-history discovery** (NOT date-limited delta refresh!) before integrating it.
2. If it warrants a new dossier: choose the single owning Volume (`00–17`), allocate the next `<VOL>-<NN>` ID (respecting `MAX_DOSSIERS_PER_VOLUME`), register it as `pending` in `MANIFEST.json` + `CROSS-LINKS.tsv`, write `_meta/briefs/<ID>.md`, and spawn a fresh `roles/researcher.md` followed by a fresh `roles/auditor.md`.
3. Update `<vol>/README.md`, run `verify-wiki.mjs --root <TARGET_WIKI_ROOT> --phase final --generate` (`exit 0`), and append to `_meta/LOG.md`.

---

## Compact Executive Report (`<= 12` lines)
Report `mode`, `target`, `root`, `outcome` (`changed | checked_no_change | incomplete_search | expanded`), new primary sources added, audit verdict, inbound `dependents` marked `stale`, and `verify-wiki.mjs` exit code.

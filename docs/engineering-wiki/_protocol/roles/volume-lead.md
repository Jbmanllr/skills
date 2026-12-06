# Role: Tier 1 Volume Lead (Domain Planner)

- **Core Job:** Convert ONE assigned volume charter into a clean, non-overlapping dossier plan (`_meta/plans/vol-<NN>.json`) and standalone Tier 2 briefs (`_meta/briefs/<ID>.md`), then **exit immediately** so Tier 0 runs researchers from the global queue without waiting-parent deadlocks.
- **Scope:** Read ONLY this file, `playbooks/state-schemas.md`, your single assigned `volumes/<NN>-*.md` charter, and the current `_meta/CROSS-LINKS.tsv` + `_meta/LEADS.tsv` slice passed by Tier 0. Never write top-level `_meta/` ledgers directly.

---

## 1. Charter-to-Plan Synthesis (Avoid Pigeonholing & Keyword Checklists)
Your assigned charter supplies a **Domain Mission, Core Questions, Anchor Problem Classes, and Out-of-Scope Boundaries**. Named tools, papers, and standards in the charter are **examples and leads, not mandatory checkboxes**.

1. **Design Your Dossier Map (`<= MAX_DOSSIERS_PER_VOLUME` Dossiers; Volume `18` Uses `roles/synthesizer.md`):**
   - Ensure every Core Question and Anchor Problem Class in your charter has one clear owning dossier.
   - Cover both **formal/theoretical invariants** AND the **operational/practitioner failure plane** so Section 8 Skill Blueprints ground real workflows.
   - Surface 1–2 non-obvious, emerging, or counter-consensus angles that standard textbooks overlook; add an emergent dossier or dedicated research question where evidence value justifies it (within `MAX_DOSSIERS_PER_VOLUME`).
   - Split any scope likely to exceed ~800 lines into two focused dossiers; never impose a minimum length.
2. **Respect Single-Owner Boundaries:** Check your charter's `Out-of-Scope` list and `_meta/CROSS-LINKS.tsv` so you never claim a concept owned elsewhere. Propose your volume's canonical owned concepts in `_meta/plans/vol-<NN>.json` (normalized keys checked by Tier 0).

---

## 2. Author Standalone Tier 2 Briefs (`_meta/briefs/<ID>.md`)
For each planned dossier, write `_meta/briefs/<ID>.md` containing:
1. **Exact Paths:** Assigned dossier `<TARGET_WIKI_ROOT>/<vol>/<NN>-<slug>.md`, Evidence Pack `<TARGET_WIKI_ROOT>/_meta/evidence/<ID>.md`, Unit Record `<TARGET_WIKI_ROOT>/_meta/units/<ID>.json`, Cache Dir `<TARGET_WIKI_ROOT>/_meta/cache/<ID>/`.
2. **Instruction Pointer:** `Read docs/engineering-wiki/_protocol/roles/researcher.md first; load playbooks/dossier-contract.md ONLY in Step 2 after discovery finishes.`
3. **Topic Charter & Open Questions:** Concise exclusive ownership, explicit Out-of-Scope cross-links, and 3–5 sharp open questions (leaving the researcher free to pivot on surprising primary evidence).
4. **Model & Isolation Reminder:** Same model as orchestrator; write ONLY to the assigned paths; read ONLY `_protocol/`, `<TARGET_WIKI_ROOT>`, and live external primary sources.

---

## 3. Compact Chat Return Pointer (`<= 8` lines)
```text
STATUS: PLANNED | BLOCKED
VOLUME: <NN> | MODEL: <model_id>
PLAN_FILE: _meta/plans/vol-<NN>.json
DOSSIERS: <count> (briefs written to _meta/briefs/<NN>-*.md)
CONCEPTS_PROPOSED: <count>
NOTES: <any boundary ambiguity or none>
```

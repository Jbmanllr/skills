# Playbook: Canonical `_meta/` State Schemas & Status Transitions

- **Trigger:** Read before creating, updating, or resuming any `_meta/` file.
- **Sole-Writer Law:** Only Tier 0 (or the active `refresher`/`adjudicator` coordinator) writes top-level `_meta/` ledgers. Workers write strictly to their assigned unit files (`_meta/plans/`, `_meta/briefs/`, `_meta/units/`, `_meta/audits/`).

---

## 1. Single Canonical Status Enum & Transition Table
Every dossier in `_meta/MANIFEST.json` (and its Markdown header `- **Status:** \`<status>\``) MUST use ONLY one of these 6 values:

| Status | Meaning | Required Artifacts on Disk | Next Actor on Resume | Terminal? |
| --- | --- | --- | --- | --- |
| `pending` | Planned in manifest; not yet researched | Volume `README.md` stub | Tier 2 Researcher | No |
| `drafted` | Dossier + Evidence Pack + unit record written; awaiting audit | Dossier + `_meta/evidence/<ID>.md` + `_meta/units/<ID>.json` | Tier 4 Auditor (fresh context) | No |
| `repair` | Audit failed; targeted fix required (`repair_count < MAX_REPAIR_ATTEMPTS`) | Above + `_meta/audits/<ID>.json` | Fresh Tier 2 Researcher → re-audit | No |
| `stale` | Previously `verified`, flagged by `refresh` or cross-volume dispute | Prior verified files + dispute/refresh note | Refresher / Researcher → Auditor | No |
| `verified` | Passed independent Tier 4 audit + `verify-wiki.mjs` | Complete dossier + Evidence Pack + pass audit | None (skip on resume) | Yes |
| `blocked` | Exceeded `MAX_REPAIR_ATTEMPTS` or failed minimum source floor | `blocked_reason` in manifest (reflected in `_meta/GAPS.md`) | None (human decision) | Yes |

- **Header Sync Rule:** Tier 0 updates both `_meta/MANIFEST.json` AND the dossier's `- **Status:** \`<status>\`` header atomically upon accepting any transition.

---

## 2. Top-Level `_meta/` Ledgers (Tier 0 Exclusive Write)
- **`_meta/RUN.json`:**
  `{ "protocol_version": "4.0", "run_id": "<RUN_ID>", "mode": "build|refresh|expand|adjudicate", "scope": ["00", ...], "model_id": "<model>", "created_at": "YYYY-MM-DD", "pilot_verified": false, "topology": "flat-queue|single-agent", "adjudicate_inputs": [] }`
- **`_meta/RETRIEVAL-CAPABILITIES.json`:**
  `{ "probed_at": "YYYY-MM-DD", "worker_canary_passed": true, "canary_urls": ["<rfc>", "<pdf>"], "worker_can_write": true, "routing_order": ["..."], "notes": "..." }`
- **`_meta/MANIFEST.json`:**
  `{ "protocol_version": "4.0", "dossiers": [{ "id": "00-01", "volume": "00", "path": "00-.../01-....md", "evidence_path": "_meta/evidence/00-01.md", "status": "pending", "repair_count": 0, "blocked_reason": null, "last_verified": null, "last_refreshed": null, "model_id": null }] }`
- **`_meta/CROSS-LINKS.tsv`:**
  `concept	owner_id	owner_path	anchor	notes` (normalized lowercase concept keys must be unique).
- **`_meta/SOURCE-ATLAS.tsv`** *(includes per-URL failures; no separate blocklist file)*:
  `source_id	tier	type	volumes	url_or_id	access	route	last_verified	notes`
  - `access`: `open_fulltext | partial_text | abstract_only | paywalled | transient_error | blocked_spam`
  - Transient errors expire after 7 days; a later successful fetch supersedes a prior failure; never ban an entire publisher host over one paywalled article.
- **`_meta/DISPUTES.tsv`:**
  `dispute_id	reported_by	owner_id	claim_summary	source_a	source_b	status	resolution`
- **`_meta/LEADS.tsv`:**
  `lead_id	from_dossier	target_volume	topic	why_valuable	status` (`queued | adopted | deferred`)
- **`_meta/LOG.md`:** Append-only chronological + decision log using grep-able headers `## [YYYY-MM-DD] <phase|decision> | <summary>`.
- **Generated Automatically by `verify-wiki.mjs --generate` (Never Hand-Edit):**
  `_meta/GAPS.md`, `CONCEPTS.md`, `BIBLIOGRAPHY.md`, `_meta/SKILLS.tsv`.

---

## 3. Worker-Owned ID-Keyed Unit Files (Zero Write Races)
- **Volume Plan (`_meta/plans/vol-<NN>.json`):** `{ "volume": "<NN>", "model_id": "...", "dossiers": [{ "id", "slug", "path", "ownership", "core_questions" }], "concepts": [{ "concept", "owner_id", "owner_path", "anchor", "notes" }] }`
- **Researcher Brief (`_meta/briefs/<ID>.md`):** Full standalone brief written to disk before spawning Tier 2.
- **Researcher Unit Record (`_meta/units/<ID>.json`):** `{ "id", "status": "drafted|blocked", "model_id", "dossier_path", "evidence_path", "source_counts": {"full_text":0,"partial_text":0,"abstract_only":0,"not_retrieved":0}, "new_atlas_rows": [], "new_concepts": [], "cross_volume_conflicts": [], "adjacent_leads": [], "blocked_reason": null }`
- **Auditor Record (`_meta/audits/<ID>.json`):** `{ "id", "verdict": "verified|repair|blocked", "model_id", "probes_passed": 0, "probes_total": 0, "sources_re_fetched": 0, "fundamental": [], "fixable_pins": [], "cross_volume_conflicts": [], "meta_pattern": null }`

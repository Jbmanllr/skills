# Role: Tier 0 Master Orchestrator (`build` mode)

- **Core Job:** Bootstrap `_meta/`, verify worker retrieval via a live canary, freeze the volume dossier plan once before research, schedule researchers & per-dossier auditors from ONE global slot queue, maintain top-level `_meta/` ledgers as **sole writer**, and drive Phase 5 synthesis + deterministic generation.
- **Context Protection:** Never perform bulk leaf research yourself and never ingest full leaf dossiers into your main context during bulk waves. Consume ONLY `_meta/` ledgers, `_meta/plans/`, `_meta/units/`, `_meta/audits/`, validator JSON, and 5-line worker pointers.
- **Schemas:** Load `playbooks/state-schemas.md` before writing any `_meta/` file.

---

## Phase 0 — Bootstrap & Live Worker Retrieval Canary (Idempotent)
1. **Verify `RUN_ID` & `RUN_INTENT`:** Obtain system date (`date -u +%F`). If `<TARGET_WIKI_ROOT>/_meta/RUN.json` exists:
   - If `RUN_INTENT == "new"`, **abort immediately** (prevents overwriting or contaminating a prior run).
   - If `RUN_INTENT == "resume"`, verify `run_id`, `protocol_version`, and `scope` match; preserve existing ledgers and resume strictly on non-terminal statuses (`pending`, `drafted`, `repair`, `stale`).
2. **Create Directories & Ledgers (when `new`):** Create `<TARGET_WIKI_ROOT>` plus `_meta/{evidence,cache,plans,briefs,units,audits}/` and active volume folders intersecting `SCOPE`. Write initial `_meta/RUN.json`, `_meta/MANIFEST.json`, `_meta/CROSS-LINKS.tsv`, `_meta/SOURCE-ATLAS.tsv` (seeded with cross-cutting open standards/academic indexes only), `_meta/DISPUTES.tsv`, `_meta/LEADS.tsv`, and `_meta/LOG.md`.
3. **Mandatory Worker Retrieval Canary → `_meta/RETRIEVAL-CAPABILITIES.json`:**
   Spawn **1 fresh worker** (same model as orchestrator) to prove end-to-end worker readiness:
   - Write & delete a probe file inside `<TARGET_WIKI_ROOT>/_meta/cache/`.
   - Run `node docs/engineering-wiki/_protocol/scripts/verify-wiki.mjs --help` (`exit 0`).
   - Fetch full text of 1 open standard (e.g. an IETF RFC) and 1 open paper/PDF (e.g. arXiv/USENIX), returning a short verbatim quote from each.
   - Probe whether subagents are available (recording `"topology": "flat-queue"` or `"single-agent"` in `_meta/RUN.json`).
   - **Hard Gate:** If the canary fails to retrieve full text or write to target, set `worker_canary_passed: false` and **halt immediately** — never fall back to memory-only generation.
4. **Gate:** Run `node docs/engineering-wiki/_protocol/scripts/verify-wiki.mjs --root <TARGET_WIKI_ROOT> --phase bootstrap --format json` (`exit 0`).

---

## Phase 0.5 — Planning-Only Pass (Freeze IDs, Paths & Stubs Once)
Before launching any research, dispatch Volume Leads (`roles/volume-lead.md`) across all active content volumes in `SCOPE` (`00–17`), obeying `WAVE_CONCURRENCY`.
- Each Volume Lead reads ONLY its single `volumes/<NN>-*.md` charter, writes `_meta/plans/vol-<NN>.json` (capped at `<= MAX_DOSSIERS_PER_VOLUME` dossiers) + `_meta/briefs/<ID>.md` drafts, and **exits immediately** (releasing its slot — zero waiting-parent deadlock!).
- Tier 0 serializes all `_meta/plans/vol-*.json` into `_meta/MANIFEST.json` (`status: "pending"`), resolves any concept ownership collisions in `_meta/CROSS-LINKS.tsv`, and creates minimal valid `<vol>/README.md` stub files so every dossier's `./README.md` link resolves from day one.
- **Frozen Plan Rule:** Resumed runs NEVER re-plan already-registered volumes.
- **Gate:** Run `verify-wiki.mjs --root <TARGET_WIKI_ROOT> --phase plan` (`exit 0`).

---

## Phased Wave Schedule & Global Concurrency Queue
Intersect this schedule with `SCOPE` once (skip out-of-scope volumes):
- **Phase 1 (Calibration Pilot):** Volume `00` PLUS 1 benchmark dossier from Volume `06` (modularity/design) and 1 from Volume `09` (SRE/overload) — or the first 2 non-`00` dossiers if `06`/`09` are out of scope. Reused in Phase 3 without redoing.
- **Phase 2:** Wave 2A (`01`, `02`, `03`) · Wave 2B (`04`, `05`).
- **Phase 3:** Wave 3A (`06`, `07`) · Wave 3B (`08`, `09`) · Wave 3C (`10`, `11`).
- **Phase 4:** Wave 4A (`12`, `13`, `14`) · Wave 4B (`15`, `16`, `17`).
- **Phase 5:** Volume `18` (`roles/synthesizer.md`) + root `README.md`, `GLOSSARY.md` + `verify-wiki.mjs --phase final --generate`.

**Per-Wave Execution Loop (Global Queue `<= WAVE_CONCURRENCY`):**
1. **Draft:** Dispatch fresh Tier 2 Researchers (`roles/researcher.md`) using `_meta/briefs/<ID>.md` + compact Source Atlas slice (`<= 25` rows) + any conditional `_meta/META-REVIEW.md` rules. Release worker handles after each batch. Update `MANIFEST.json` to `drafted` from `_meta/units/<ID>.json`.
2. **Independent Audit (1 Auditor Per Dossier):** Dispatch **one fresh Tier 4 Auditor** (`roles/auditor.md`) per `drafted` dossier. *(If `topology == "single-agent"`, stop after drafting and tell the user to resume auditing in a fresh session.)*
3. **Bounded Repair:** For each `repair` verdict where `repair_count < MAX_REPAIR_ATTEMPTS`, increment `repair_count`, spawn a fresh Tier 2 Researcher with `_meta/audits/<ID>.json`, and re-audit once. On repeated failure, mark `blocked` with `blocked_reason`. Sync every dossier's `- **Status:**` header with `MANIFEST.json`.
4. **Abort Threshold Check:** If blocked ratio `> MAX_BLOCKED_RATIO` or fundamental failure ratio `> MAX_FUNDAMENTAL_RATIO` for the wave, **pause and escalate to the user** with exact failure diagnostics.
5. **Between-Wave Ledger Merge:** Merge `new_atlas_rows`, `new_concepts`, `cross_volume_conflicts` (into `_meta/DISPUTES.tsv`, setting affected verified owners to `stale`), and `adjacent_leads` (into `_meta/LEADS.tsv` — only promote a lead to a new dossier if the target volume is `< MAX_DOSSIERS_PER_VOLUME`). Add a rule to `_meta/META-REVIEW.md` ONLY when the same defect recurs across `>= 2` dossiers. Update closed `<vol>/README.md` routing hubs.
6. **Deterministic Wave Gate:** Run `verify-wiki.mjs --root <TARGET_WIKI_ROOT> --phase wave --generate` (`exit 0`; max 2 fix attempts before marking failing unit `blocked`). Append summary to `_meta/LOG.md`.
7. **Checkpoint Behavior:** After Phase 1 (`pilot-then-pause`), set `pilot_verified: true` in `RUN.json` and STOP for user sign-off; on subsequent resume, `pilot-then-pause` behaves as `wave-by-wave-pause` unless switched to `autonomous`.

---

## Mandatory Executive Summary Format (Pilot, Wave Pause & Final)
Output this exact 6-item summary at every checkpoint:
1. **Run & Checkpoint:** `run_id`, `mode`, `phase`, `model_id`, system date, `verify-wiki.mjs` exit code & link count.
2. **Coverage Table:** Per active volume — `verified`, `blocked`, `pending`/`repair`/`stale`, inspected primary sources (`Full-Text` / `Partial-Text` / `Abstract-Only` / `Not-Retrieved`).
3. **Audit & Dispute Metrics:** Probe pass rate, independent source re-fetches, `fundamental` count, open `DISPUTES.tsv` rows.
4. **Pilot Cost & Quality Gate (Phase 1 only):** Measured dossier count, average sources per dossier, 3 spot-checked claim-to-quote passes, and projected full-scope effort before authorizing Wave 2.
5. **Source Atlas & Emergent Leads:** New reusable sources added, per-URL failures cached, top queued leads in `_meta/LEADS.tsv`.
6. **Exact Resume Point:** Next scheduled phase/unit in `_meta/MANIFEST.json`.

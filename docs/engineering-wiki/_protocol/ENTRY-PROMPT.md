# Engineering & Applied Software Engineering Research Wiki — Entry Prompt (v4.0)

<hard_invariants>
These invariants apply across every mode, tier, and worker:

1. **Workspace Scope & Blind Isolation:**
   - Read ONLY: (a) `docs/engineering-wiki/_protocol/`, (b) your own `TARGET_WIKI_ROOT`, and (c) external primary sources via live retrieval tools. In `adjudicate` mode only, also read `ADJUDICATE_SOURCES` (strictly read-only).
   - Write ONLY inside `TARGET_WIKI_ROOT`. Never edit `_protocol/` (especially `scripts/verify-wiki.mjs`), global skills (`~/.agents/skills/`, `~/.claude/skills/`, `~/.gemini/config/skills/`), or input arms.
   - Never list `docs/engineering-wiki/` or sibling `engineering-wiki-*` folders, run `git status`/`git diff`/`git log` or repo-wide search, or cite local repo files as sources. *(Isolation note: a shared checkout may inject repo docs or git status at startup; for hard blind isolation, run each arm in a separate clone containing only `_protocol/`.)*
2. **Primary-Source Precedence & Mechanical Grounding:**
   - Live primary sources override pretraining memory and stale notes. Never fabricate URLs, DOIs, arXiv IDs, clauses, `n`, or metrics.
   - Every substantive factual claim requires inline `[S#]` matching an Evidence Card (or `[Heuristic/Consensus]` / `[Unverified]`). Every `[Full-Text]`/`[Partial-Text]` card requires a verbatim quote and exact locator.
3. **Fresh Contexts, Role Isolation & Model Parity:**
   - Spawn workers in fresh contexts with zero inherited parent turns (`fork_turns: none` where supported) on the orchestrator's model; record `model_id` in `_meta/RUN.json` and unit records.
   - Load ONLY your single role file, assigned charter, and triggered playbooks. Tier 0 is sole writer of top-level `_meta/` ledgers.
4. **Canonical State Machine & Read-Only Judge:**
   - Use ONLY `pending | drafted | repair | verified | blocked | stale` in `_meta/MANIFEST.json`; never delete entries.
   - Validate strictly via `node docs/engineering-wiki/_protocol/scripts/verify-wiki.mjs` — never copy or edit it. Never add AI attribution trailers.
</hard_invariants>

<autonomy_and_creativity>
Keep epistemic proof, isolation, and deterministic gates strict; keep inquiry, framing, and emergent discovery open. Charter Core Questions and anchor classes guide scope (named items are examples, not closed checklists): follow surprising primary evidence, probe counter-consensus leads, stream Evidence Cards as you read, and load `playbooks/dossier-contract.md` only when drafting. Never author `SKILL.md`; capture grounded blueprints in Section 8.
</autonomy_and_creativity>

<config>
MODE: "build"                       # "build" | "refresh" | "expand" | "adjudicate"
RUN_ID: "replace-me"                # REQUIRED explicit unique ID, e.g. "codex-1", "antigravity-1"
RUN_INTENT: "new"                   # "new" | "resume" (mismatches with _meta/RUN.json abort)
TARGET_WIKI_ROOT: "docs/engineering-wiki/engineering-wiki-<RUN_ID>"  # Use CANONICAL_ROOT for refresh/expand/adjudicate
CANONICAL_ROOT: "docs/engineering-wiki/engineering-wiki-canonical"   # Disjoint sibling (NEVER "docs/engineering-wiki")
SCOPE: "ALL"                        # "build": "ALL" (00–18) or subset e.g. ["00", "06", "09", "18"]
TARGET: ""                          # "refresh" (dossier ID e.g. "14-03") or "expand" (new topic)
ADJUDICATE_SOURCES: []              # "adjudicate": list of read-only arm directories
EXECUTION_MODE: "pilot-then-pause"  # "pilot-then-pause" (then wave-by-wave-pause) | "wave-by-wave-pause" | "autonomous"
WAVE_CONCURRENCY: 5                 # Global max live workers across all tiers
MAX_DOSSIERS_PER_VOLUME: 10
MAX_REPAIR_ATTEMPTS: 2
MAX_BLOCKED_RATIO: 0.15
MAX_FUNDAMENTAL_RATIO: 0.30
LANGUAGE: "English"
</config>

<mandatory_first_action>
1. Verify `RUN_ID != "replace-me"` (for `build`) and read system date (`date -u +%F`); never infer dates.
2. Read `docs/engineering-wiki/_protocol/INDEX.md` and ONLY the role file for `MODE` (`build` → `roles/orchestrator.md` · `refresh`/`expand` → `roles/refresher.md` · `adjudicate` → `roles/adjudicator.md`). Load `playbooks/state-schemas.md` before writing any `_meta/` file.
</mandatory_first_action>

<done_when>
Stop (or pause at checkpoint) only when all scheduled checkpoint units in `_meta/MANIFEST.json` are `verified` or `blocked`, `node docs/engineering-wiki/_protocol/scripts/verify-wiki.mjs --root <TARGET_WIKI_ROOT> --phase <phase>` exits `0`, and you output your role's executive summary.
</done_when>

# Calibrated Premise Verification, Minimal Diffs, and Stage-by-Stage `V0` Gate

Load this reference before editing existing code when acting on issue comments, design docs, or user hypotheses, and before concluding an implementation turn (`<= 5` core invariants).

## Five Falsifiable Invariants

### Invariant 1 — Calibrated `TPR-Bench` Premise Check (Yi Sun, 2026)
Premise verification catches false claims about existing code, but over-skepticism imposes a real false-refusal cost on true premises (in **Yi Sun's** single-author `2026` preprint `TPR-Bench`, `arXiv:2612.01056`, across `125` paired scenarios in `64` Python repositories, explicit premise-check prompts raised false-claim repair while reducing action on true claims by `5–12` percentage points — scoped to the evaluated agents/scenarios). Calibrate deliberately:
1. **Verify with the minimal sufficient evidence set:** Check cited claims about existing code ("function `X` validates tenant scope", "table `Y` has a unique index", "provider `Z` is active") using the smallest evidence chain that proves or disproves the claim — a file span, config + call-site pair, command output, or scoped search showing absence.
2. **Distinguish current facts from intended target requirements:** Never refuse an authorized bug fix or contract change merely because current buggy code disagrees with desired behavior.
3. **NEVER edit production code to make a disproved user premise hold:** When tool output contradicts a user's claim about existing code, **never mutate the repository to satisfy the false premise** (proceeding after seeing refuting evidence is the primary `TPR-Bench` failure mode).
4. **Separate secondary wrong premises from invalid goals or authorization:**
   - **Confirmed premise:** Proceed immediately without hedging.
   - **Secondary factual mistake (e.g., wrong helper/file name) where real symbol, acceptance criteria, risk, and authorization remain unchanged:** Locate the genuine symbol via repo search, **report the factual correction visibly**, and continue implementing the authorized fix.
   - **Disproved load-bearing premise (alters desired outcome, exposes a contract conflict, or invalidates authorization):** **Stop BEFORE editing** and report the exact evidence chain plus the smallest corrected option.

### Invariant 2 — Live-Code Precedence, `policy_source` & Fail-Closed ADR Gate
- **Trusted `policy_source`:** Pin `release_status` and repo policy strictly to **`origin/<base>` tip** on PRs (or explicit local base ref when no remote exists — NEVER `merge-base` for policy and NEVER untrusted PR `HEAD`).
- **Live code for current behavior:** For *what the system currently does*, live code, compiler types, schemas, runtime config, and executed test output outrank stale READMEs, comments, or issue threads.
- **Fail-closed upstream ADR / spec gate for target behavior:**
  - When an upstream `system-architect` ADR/RFC governs the work, check **`artifact_revision`**, **`evaluated_repo_sha`**, **`target_scenario_ids`**, **`open_h1_owners`**, and canonical **`approval_status`**: **ONLY `APPROVED` or `APPROVED_LOCAL_TWO_WAY`** (bound to the current `artifact_revision`, fresh `evaluated_repo_sha` with no drift on touched contracts, and an empty `open_h1_owners` list) permits L4 implementation! **Fail closed** on `DRAFT`, `PENDING_INDEPENDENT_EVALUATION`, `PENDING_H1_APPROVAL`, `REVISIONS_REQUIRED`, `BLOCKED_UNGROUNDED`, non-empty `open_h1_owners`, or stale revision/SHA (any revision bump invalidates prior `APPROVED`/`APPROVED_LOCAL_TWO_WAY`).
  - **Small local bugfixes/features without an ADR:** Record explicit **`ADR: N/A (<issue / acceptance-criteria ref>)`** and verify authorization against the issue, acceptance criteria, and repo policy.
- When live code and a controlling contract disagree in a way that changes the outcome, resolve the conflict explicitly with both sources.

### Invariant 3 — Minimal-Diff & Anti-Symptom-Patching Discipline
Keep every patch tightly bounded to the requested behavior or bug fix:
- Modify only the files, functions, and tests necessary to satisfy the agreed acceptance criteria; preserve unrelated formatting, comments, imports, and adjacent user work.
- **Fix the broken invariant at its owning upstream boundary:** Never mask an upstream bug with a downstream crash-site bandage (`try/catch`, null-coalesce, or silent default) just to shrink the diff!
- If a fix exposes broad structural coupling or multi-file legacy entropy outside a minimal diff, finish the narrow fix cleanly (or stop) and hand structural refactoring to `untangle-evolve`'s `references/diagnostic-lens-and-hotspots.md` if installed; else file a separate follow-up refactoring issue.

### Invariant 4 — Stop-and-Report-Conflict Protocol
Never invent silent workarounds to force a patch through a real obstacle. Stop immediately and report the exact blocker (evidence chain + command output) whenever you hit:
- Any non-approved upstream ADR status (`DRAFT`, `PENDING_INDEPENDENT_EVALUATION`, `PENDING_H1_APPROVAL`, `REVISIONS_REQUIRED`, `BLOCKED_UNGROUNDED`), non-empty `open_h1_owners`, or stale `artifact_revision` / `evaluated_repo_sha`,
- A contradiction between the requested behavior and an existing public contract, security boundary, or approved ADR,
- A pre-existing baseline failure **observed and reproduced on `merge-base`** that blocks verifying the target change (never claim a failure is pre-existing without running it on `merge-base`!),
- A missing required secret, external dependency, or `H1` owner-authority decision (`release_status` change, loosened coverage/lint floor, breaking public API change in a `released` repo).

Never mute compiler/lint rules, weaken existing assertions, or bypass git/CI hooks to turn a red check green.

### Invariant 5 — Stage-by-Stage Native `V0` Gate & Canonical Handoff Packet
Keep the inner edit loop tight, then execute the repository's deterministic `V0` gate at turn end without masking failures or crediting unrelated tests:
1. **Run each required stage separately capturing its own exit status:** Invoke registered repo scripts (codegen/typecheck, linter, boundary check, targeted tests). Never chain a required check inside an `&&` list where shell `errexit` exempts non-final failures (`false && echo ok; true` exits `0` under `bash -euo pipefail`!). On non-Bash systems, use native argument-vector process execution with explicit status checks.
2. **Verify exact executed test identity (or approved static gate):** Confirm the **exact test ID(s) / covering target** for the changed behavior executed and passed (`0` silent skips/filters — an unrelated green test satisfies `count >= 1` without proving the change!). For strictly static/type-only changes where no runtime test applies, run and record the repository's approved non-test static gate.
3. **Tooling & exact `harness-gate.mjs` invocation (in a separate `V0` verification slice):** Load the active stack pack's `references/v0-toolchain.md` (Slot 1) and use `harness-gating`'s `scripts/harness-gate.mjs` if installed:
   - Test stages: pass `--parser <kind> --min-tests 1` (and still verify exact executed test IDs!).
   - **Non-test static `V0` stages (typecheck, lint, boundary checks):** pass **`--parser none --min-tests 0`** (omitting these hits the default `--min-tests 1` exit-7 failure!).
   - **Shell pipelines:** pass **`--shell`** to preserve `pipefail` semantics.
   - *Standalone fallback:* inspect `package.json`, `Makefile`, `justfile`, or CI workflows and run each stage directly.
4. **Canonical Handoff Packet (single schema for `SKILL.md`, `software-design`, and `evidence-review`):**
   - `base_sha`, `policy_source` (`origin/<base>` tip SHA or explicit local base ref), `release_status`,
   - `candidate_sha` **and** `head_tree_oid` when committed — OR **`UNCOMMITTED` + exact patch/snapshot digest covering modified and affected untracked files** (never report stale `HEAD` as the candidate for uncommitted edits!),
   - `artifact_revision` (or `ADR: N/A (<issue/criteria ref>)`) + `target_scenario_ids` (when present),
   - `changed_risks`, optional `affected_consumers[]` (on contract/migration edits),
   - `v0_stages[]`: exact `cmd`, `exit_code`, `executed_test_ids[]` (or `static_gate_approved`), and `skipped_scope` / unverified boundaries,
   - `pending_role`: hand the diff and packet to `evidence-review`'s `references/risk-routing-t0-t4.md` in a fresh read-only context if installed; else mark **`PENDING_INDEPENDENT_REVIEW`** rather than self-approving.

**Done when (conditional on applicable triggers):** Upstream ADR (`APPROVED`/`APPROVED_LOCAL_TWO_WAY`, fresh `evaluated_repo_sha`) or `ADR: N/A` and premises are verified (never mutating code to fit a false premise), broken invariants are fixed at their owning boundary within a minimal diff, every required `V0` stage exited `0` independently with exact executed test IDs (or approved static gate for type-only edits), and the canonical Handoff Packet is emitted for independent review.

# Behavioral Evaluation Handoff (`Jbmanllr/llm-eval`)

Use this reference when a user requests formal behavioral evaluation, multi-arm *Skill Lift* measurement, offline `--network=none` Docker Gate 1 security scanning, or Gate 3 (`isolated_sink`) dynamic sandboxing for a skill authored in a skills repository.

## 0. Four-Rung Evaluation Escalation Ladder

Match evaluation weight to risk — small-`n` suites (`< 30` tasks) cannot statistically certify lift against agent run-to-run variance (`arXiv:2611.40028v1`, `arXiv:2609.12742v1`):

- **Rung 0 — Static Gate 0 (`skill-doctor`, `< 1 s`, `0 USD`):** Deterministic spec, portability, structure, catalog, script, and Gate 0 security checks on every edit.
- **Rung 1 — Daily Spot-Check & Forward-Test (4-gesture workflow):** 3–5 realistic prompts (including a near-miss negative prompt), transcript verification that `SKILL.md` actually loaded and the end-to-end outcome passed, plus clean-room fresh-context forward-testing (and `k >= 5` micro-tests for contested wording).
- **Rung 2 — Interim Behavioral Runners (external, lightweight CI):** Fast cross-harness routing and regression checks via `promptfoo` (native `skill-used` / `not-skill-used`), `alibaba/skill-up` (Docker + multi-engine), or `microsoft/waza` (Copilot SDK / Harbor graders).
- **Rung 3 — Confirmatory Evaluation (`Jbmanllr/llm-eval`, private `pre-release`):** Multi-arm `Absent` / `Available` / `Forced` (or `v1 vs v2`) campaigns, paired statistical inference, sealed holdouts, digest verification, and offline Docker Gate 1 + Gate 3 (`isolated_sink`) security scanning.

## 1. Strict Repository Boundary

- **Skills repository (authoring & Gate 0):** Owns `SKILL.md`, bundled `references/` / `scripts/` / `assets/`, and deterministic static linting (`skill-doctor`). Never add an LLM evaluation harness, provider SDK, or statistical runner to a skills repository.
- **Evaluation repository (`Jbmanllr/llm-eval`):** Owns behavioral multi-arm experiments (`Absent` / `Available` / `Forced` and `v1 vs v2`), paired statistical inference, sealed holdouts, digest verification, offline `--network=none` Docker Gate 1 scanners, and the Gate 3 (`isolated_sink`) dynamic sandbox.
- **Bundle cleanliness rule:** Never place evaluation manifests, test suites, grading scripts, or sealed holdout data inside `skills/<skill-name>/`. Unlike `claude plugin eval` (`v2.1.269+`), which stores evaluation cases inside the plugin bundle, harness-agnostic skills keep evaluation suites strictly external and pass the skill directory path mapped to its canonical `skill_tree_sha256` content digest to `llm-eval` as a **read-only input** (recording `git rev-parse HEAD` separately for source provenance).

## 2. Pre-Flight Checklist (Before Leaving the Skills Repo)

1. Confirm the target skill passes static Gate 0 and portability checks with **0 errors**:
   ```bash
   npx --yes @jbmanllr/skill-doctor --scope full --verbose
   ```
2. Ensure `<skill-dir>` passed to `llm-eval` is **symlink-free** (a clean Git checkout, canonical directory, or `npx skills add --copy` copy) so it never trips unwaivable `G0_SYMLINK_OR_SPECIAL`.
3. Record the exact target skill path (`skills/<skill-name>`) and current source commit SHA (`git rev-parse HEAD`), and leave the skill directory unmodified while a campaign runs so canonical `skill_tree_sha256` content digests and lockfile fingerprints remain reproducible.

## 3. Verify `llm-eval` Availability

The `llm-eval` CLI (including Gate 0, Gate 1, and Gate 3 `isolated_sink` scanning) is implemented on `Jbmanllr/llm-eval` `main`. Check whether `llm-eval` is available on `PATH` or runnable from a sibling `llm-eval` checkout:

```bash
command -v llm-eval \
  || uv run --project ../llm-eval llm-eval --help >/dev/null \
  || ../llm-eval/.venv/bin/llm-eval --help >/dev/null
```

- **If `llm-eval` is not installed or accessible in the current environment:** Stop here and report the prerequisite clearly to the user (state that static Gate 0 passed and that formal behavioral evaluation requires a working `llm-eval` CLI installation from `Jbmanllr/llm-eval`). Never improvise a substitute LLM eval harness inside the skills repository.
- **If `llm-eval` is available:** Proceed with the canonical Spec 05 pipeline below from the evaluation workspace (never inside `skills/<skill-name>/`). If running from a sibling checkout rather than a global install, substitute `uv run --project <path-to-llm-eval> llm-eval` (preserves caller working directory, unlike `uv --directory`) or `<path-to-llm-eval>/.venv/bin/llm-eval` for `llm-eval` in each command.

## 4. Canonical `llm-eval` CLI Handoff Sequence

All five stages must share one `CampaignStore` directory so security and oracle attestations recorded in Steps 1 and 3 are verified before execution in Step 4. Export `LLM_EVAL_STORE` once (or pass `--store <dir>` before each subcommand):

```bash
export LLM_EVAL_STORE=/tmp/skills-eval-store
```

Run these commands in order from the external evaluation workspace against the read-only skill paths and an experiment manifest `<manifest.toml>`:

1. **Offline Security Gate 0 + Docker Gate 1 (`--network=none`, plus optional Gate 3 `isolated_sink`) with persisted attestation:**
   ```bash
   llm-eval security <target-and-distractor-dirs> --gate 0,1 --record-attestation --format json
   ```
   *(Prints each bundle's full 64-hex `skill_tree_sha256` content digest without table truncation — use `--format markdown` for a readable full-digest summary — and persists raw, non-waived attestations into the shared store. `--gate` accepts `0`, `1`, `3`, `0,1`, or `0,1,3` — pass `--gate 0,1,3` to include the Gate 3 `isolated_sink` dynamic sandbox. Gate 1 ships a bundled 4-record OSV seed unless the Gate 1 image is built with an external digest-pinned snapshot via `OSV_SNAPSHOT_URL` + `OSV_SNAPSHOT_SHA256`.)*
2. **Compile & verify immutable lockfile (0 USD, zero network):**
   ```bash
   llm-eval lock <manifest.toml> -o manifest.lock.json
   ```
   *(Pins the canonical `skill_tree_sha256` content digests declared in `<manifest.toml>` into `manifest.lock.json`; no CLI subcommand takes a Git commit SHA directly.)*
3. **Verify red/green task oracles (`Absent` sandbox, 0 USD) with persisted attestation:**
   ```bash
   llm-eval oracle-check manifest.lock.json \
     --skill-dir <skill_tree_sha256>=<path> \
     --record-attestation \
     --format table
   ```
   *(Repeat `--skill-dir <skill_tree_sha256>=<path>` for each external target and distractor skill directory referenced by `manifest.lock.json`.)*
4. **Execute paired multi-arm campaign (requires explicit user authorization for live API spend):**
   ```bash
   llm-eval run manifest.lock.json \
     --skill-dir <skill_tree_sha256>=<path> \
     --max-budget-usd <cap>
   ```
   *(Repeat `--skill-dir <skill_tree_sha256>=<path>` for every external target and distractor skill directory. `--max-budget-usd` is an optional lower-only USD cap (`<= ceiling_usd` locked in `manifest.lock.json`; passing a higher value exits `2`).)*
5. **Generate statistical report & tri-state non-inferiority gate verdict (0 USD, zero `.eval` archive opens):**
   ```bash
   llm-eval report <campaign-id> --format markdown
   llm-eval gate <campaign-id> --format table
   ```

Report the exact `gate` verdict (`pass` / `fail` / `invalid`), exit code, and campaign ID back to the user before editing the skill again.

**`llm-eval` exit codes:** `0` OK/pass · `1` check/gate fail · `2` usage/config/`HoldoutIsolationError` · `3` gate `invalid`
`4` partial stop · `5` determinism failed · `6` infra/runtime error · `130` interrupted (`SIGINT`)

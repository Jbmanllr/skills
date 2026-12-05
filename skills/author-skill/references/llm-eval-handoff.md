# Behavioral Evaluation Handoff (`Jbmanllr/llm-eval`)

Use this reference when a user requests formal behavioral evaluation, multi-arm *Skill Lift* measurement, or isolated Docker Gate 1 / Gate 3 security scanning for a skill authored in a skills repository.

## 1. Strict Repository Boundary

- **Skills repository (authoring & Gate 0):** Owns `SKILL.md`, bundled `references/` / `scripts/` / `assets/`, and deterministic static linting (`skill-doctor`). Never add an LLM evaluation harness, provider SDK, or statistical runner to a skills repository.
- **Evaluation repository (`Jbmanllr/llm-eval`):** Owns behavioral multi-arm experiments (`Absent` / `Available` / `Forced` and `v1 vs v2`), paired statistical inference, sealed holdouts, digest verification, offline `--network=none` Docker Gate 1 scanners, and the planned `v0.2` Gate 3 dynamic sandbox (internal network with a controlled sink).
- **Bundle cleanliness rule:** Never place evaluation manifests, test suites, grading scripts, or sealed holdout data inside `skills/<skill-name>/`. Pass the skill directory path (or immutable Git commit SHA) to `llm-eval` as a **read-only input**.

## 2. Pre-Flight Checklist (Before Leaving the Skills Repo)

1. Confirm the target skill passes static Gate 0 and portability checks with **0 errors**:
   ```bash
   npx --yes @jbmanllr/skill-doctor --scope full --verbose
   ```
2. Record the exact target skill path (`skills/<skill-name>`) and current commit SHA (`git rev-parse HEAD`).
3. Leave the skill directory unmodified while an evaluation campaign runs so fingerprints and digests remain reproducible.

## 3. Verify `llm-eval` Availability

Check whether the `llm-eval` CLI is installed in the current environment (or available in a sibling `llm-eval` checkout):

```bash
command -v llm-eval
```

- **If `llm-eval` is not yet installed or its CLI milestone is still in progress:** Stop here and report the prerequisite clearly to the user (state that static Gate 0 passed and that formal behavioral evaluation awaits the `llm-eval` CLI in `Jbmanllr/llm-eval`). Never improvise a substitute LLM eval harness inside the skills repository.
- **If `llm-eval` is installed:** Proceed with the canonical Spec 05 pipeline below from the evaluation workspace (never inside `skills/<skill-name>/`).

## 4. Canonical `llm-eval` CLI Handoff Sequence

Run these commands in order against the read-only skill path `<skill-dir>` and an experiment manifest `<manifest.toml>` stored in the evaluation workspace:

1. **Offline Security Gate 0 + Docker Gate 1 (`--network=none`):**
   ```bash
   llm-eval security <skill-dir> --gate 0,1 --format table
   ```
2. **Compile & verify immutable lockfile (0 USD, zero network):**
   ```bash
   llm-eval lock <manifest.toml> -o manifest.lock.json
   ```
3. **Verify red/green task oracles (`Absent` sandbox, 0 USD):**
   ```bash
   llm-eval oracle-check manifest.lock.json
   ```
4. **Execute paired multi-arm campaign (requires explicit user authorization for live spend & `--max-budget-usd` cap):**
   ```bash
   llm-eval run manifest.lock.json --max-budget-usd <cap>
   ```
5. **Generate statistical report & tri-state non-inferiority gate verdict:**
   ```bash
   llm-eval report <campaign-id> --format markdown
   llm-eval gate <campaign-id> --format table
   ```

Report the exact `gate` verdict (`pass` / `fail` / `invalid`), exit code, and campaign ID back to the user before editing the skill again.

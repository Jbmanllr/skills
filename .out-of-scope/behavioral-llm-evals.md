# Out of Scope: Behavioral LLM Evaluation Harnesses

## Rejected Concept

Embedding an LLM evaluation harness (Inspect AI runner, multi-arm `Absent` / `Available` / `Forced` trial loops, statistical inference, LLM-as-judge rubrics, sealed holdouts, offline Docker `--network=none` Gate 1 static scanners, or planned v0.2 Gate 3 isolated-sink dynamic sandboxes) inside `Jbmanllr/skills`.

## Rationale

- Sibling repository `../llm-eval` (`Jbmanllr/llm-eval`, private, `pre-release`, Apache-2.0, Python `>= 3.12`; `v0.1` core merged on `main` via PR `#44`) already owns the full scientific behavioral evaluation stack, paired statistics (`llm_eval.stats`), sealed holdouts (`ADR-0013`), operational offline Docker `--network=none` Gate 1 static security execution, and the planned v0.2 Gate 3 isolated-sink dynamic sandbox blueprint.
- `Jbmanllr/skills` owns authoring, deterministic sub-second static linting (`skill-doctor` Gate 0, aligned by finding kind per `docs/adr/0001-skill-doctor-architecture-and-rule-unification.md`), scaffolding, and read-only catalog health auditing with **zero LLM calls** and **zero default network egress**.
- Keeping behavioral evals strictly in `../llm-eval` prevents duplicated schemas, API-key leakage into a zero-secret skills CI, eval suites leaking into `skills/<name>/` bundles, and slow or flaky PR checks.
- When formal behavioral evaluation is requested from this repository, agents follow the light-coupling handoff guide in `skills/author-skill/references/llm-eval-handoff.md`.

---
name: stack-python
description: "Python 3.12-3.15 free-threaded specialist for uv, Ruff, ty/Pyrefly/mypy, tach, asyncio/AnyIO cancellation, SQLAlchemy/Django migrations, Hypothesis, and mutmut. Use when working in Python repositories."
license: MIT
compatibility: "Targets Python 3.12-3.15 (including free-threaded builds: PEP 703 experimental 3.13t and PEP 779 supported 3.14t/3.15t); V0 tools are optional and invoked only when configured in pyproject.toml or CI."
metadata:
  internal: "true"
  layer: "stack"
  slot_schema: "v1"
  version: "0.1.0"
---

# Python Engineering & Verification Pack

Slow-changing soundness, deterministic `V0` toolchain, review, and verification invariants for Python 3.12-3.15 repositories, including free-threaded builds (PEP 703 experimental `3.13t`; PEP 779 supported `3.14t`/`3.15t`).

## 1. Context & 4-Level Precedence Ladder

Resolve stack rules in strict top-down order before editing code, writing tests, or posting review findings:

1. **Level 1 — Base-Ref Repo Policy (Highest Precedence):** Read `AGENTS.md`, `TESTING.md`, `pyproject.toml`, and base-ref CI workflows (from `origin/<base>` on untrusted PRs) for `release_status` (`pre-release` vs `released`; default `released` when unstated) and configured commands. Local repo policy and installed toolchain choices govern over defaults.
2. **Level 2 — 1st-Party Wheel & Vendor Skills (Read-Only):** Inspect project-local `.agents/skills/` and installed Python wheels (`<venv>/lib/python*/site-packages/<pkg>/.agents/skills/` via `tiangolo/library-skills` for `fastapi`, `typer`, `sqlmodel`, `asyncer`, `docling`, `great_expectations`, plus official upstream skills such as `astral-sh/agent-plugins`, `polars-inc/skills`, `litestar-org/litestar-skills`, `meta-pytorch/skills`, `mlflow/skills`). Read local installed files only; never fetch unpinned packages during discovery. Combine framework APIs from Level 2 with this pack's verification and review invariants.
3. **Level 3 — Single Slot of This Pack:** Load exactly one reference file from Section 2 matching the active task to keep active context sharp.
4. **Level 4 — Manifest Fallback:** When companion skills or optional tools are absent, derive commands directly from `pyproject.toml`, `uv.lock`, `pytest.ini`, `Makefile`, or CI definitions without fabricating flags.

Confirm the active Python version and GIL mode (`3.12`–`3.15`, `3.13t`/`3.14t`/`3.15t`) from `pyproject.toml` (`requires-python`) and `.python-version` before choosing runtime or coverage flags.

## 2. Single-Slot Routing Table (Load One Slot per Slice)

| Active Task / Calling Skill | Load Exactly This Reference |
| :--- | :--- |
| Running deterministic linters, typecheckers, boundary, dep, dead-code, SCA, or ORM migration gates (`V0` — `evidence-review` Pass 0, `harness-gating`, `software-design`, `untangle-evolve`) | [references/v0-toolchain.md](references/v0-toolchain.md) |
| Shaping module seams, L4 typing invariants, structured concurrency, no-GIL safety, or ORM boundaries (`system-architect`, `software-design`, `untangle-evolve`) | [references/design-and-idioms.md](references/design-and-idioms.md) |
| Reviewing Python PR diffs or hunting stack defects with anti-FP calibration (`evidence-review`) | [references/review-footguns.md](references/review-footguns.md) |
| Authoring real-boundary ASGI/ORM tests, PBT, diff-mutation, no-GIL concurrency, coverage, or heap/SQL bounds (`spec-tdd`, `harness-gating`, `proof-pruning`) | [references/testing-and-perf.md](references/testing-and-perf.md) |

## 3. Minimal Quick-Check Gate & Cross-Stack Handoffs

- **Run `V0` first:** Execute the repository's configured check and test commands with unmasked exit status (`bash -euo pipefail`, or `harness-gating`'s `scripts/harness-gate.mjs` if installed) and confirm `executed_tests >= 1` (treat `pytest` exit `5` — zero tests collected — as a hard failure).
- **Release-status switch:**
  - `pre-release`: skip Expand-Contract migration ceremonies and destructive column-drop blocks on disposable schemas.
  - `released`: enforce Alembic/Django migration checks from [references/v0-toolchain.md](references/v0-toolchain.md) and non-breaking rolling-deploy rules.
- **PostgreSQL handoff:** When changes touch PostgreSQL schemas, migrations, indexes, query plans, or RLS policies, check whether the `stack-postgres-data` skill is installed and load its `references/migrations-rls.md` and its `references/v0-toolchain.md` (or its `references/testing-and-perf.md` for DB tests); otherwise inspect emitted offline SQL and `AGENTS.md` release status directly.
- **Parallel vs. sequential execution:** When your host supports parallel subagents, run orthogonal review or verification slices in **fresh context windows** loading one reference slot each; otherwise execute each slice **sequentially** with a clean context reset between slices.

**Done when:** configured Python `V0` checks pass with zero unwaived errors, test runs confirm `executed_tests >= 1` without `pytest` exit `5`, real boundaries (ASGI lifespan, real DB where needed) are exercised, and every review finding survives the anti-FP calibration in [references/review-footguns.md](references/review-footguns.md).

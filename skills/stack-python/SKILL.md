---
name: stack-python
description: "Python 3.12-3.15 free-threaded specialist for uv, Ruff, ty/Pyrefly/mypy, tach, asyncio/AnyIO cancellation, SQLAlchemy/Django migrations, Hypothesis, and mutmut. Use when working in Python repositories."
license: MIT
compatibility: "Targets Python 3.12-3.15 (including free-threaded builds: PEP 703 experimental 3.13t and PEP 779 supported 3.14t/3.15t); optional V0 tools are invoked only when configured in pyproject.toml or CI."
metadata:
  internal: "true"
  layer: "stack"
  slot_schema: "v1"
  suite: "stack-packs"
  version: "0.1.0"
---

# Python Engineering & Verification Pack

Slow-changing soundness, deterministic `V0` toolchain, environment-/runtime-sensitive `V1` profiling, review, and verification invariants for Python 3.12-3.15 repos, including free-threaded builds (PEP 703 `3.13t`; PEP 779 `3.14t`/`3.15t`).

## 1. Context & 4-Level Precedence Ladder

Resolve stack rules in strict top-down order before editing code, writing tests, or posting review findings:

1. **Level 1 — Base-Ref Policy (Highest):** Read `AGENTS.md`, `TESTING.md`, `pyproject.toml`, and CI workflows from the **authoritative target repo's base branch tip** (e.g., `upstream/<base>` or verified target `origin/<base>` + base OID — on fork clones `origin` may point to the contributor's fork; use `merge-base` for diffs only; cite local base ref on trusted remote-free branches; mark policy unverified on untrusted PRs if unavailable). Extract `release_status` (`pre-release` vs `released`; default `released`) and configured commands.
2. **Level 2 — 1st-Party Wheel & Vendor Skills (Read-Only):** Inspect `.agents/skills/` from the authoritative base tip on untrusted PRs. Verify **trusted provenance for the interpreter, startup env (`site.py`/`.pth`/`3.15` `.start`), and scanner** before running `importlib.metadata` or `<venv-bin>/library-skills` — on untrusted envs, NEVER launch the candidate Python (`.pth`/`.start` hooks execute on startup!); read wheel ZIP/`*.dist-info/RECORD` as plain data with a trusted reader (never `uvx`/downloads).
3. **Level 3 — Single Slot of This Pack:** Load **exactly one** slot from Section 2 matching the active question.
4. **Level 4 — Manifest Fallback:** Derive commands directly from trusted `pyproject.toml`, `uv.lock`, `pytest.ini`, `Makefile`, or CI without fabricating flags.

`requires-python` states version range only (not `t` ABI or GIL state). Pin build flavor via interpreter/CI matrix, record forced GIL flags (`-X gil=0`/`PYTHON_GIL=0`), and in no-GIL jobs verify `sys.version_info`, `Py_GIL_DISABLED == 1`, and (on `>= 3.13` after **eagerly touching representative C-extension symbols**, defeating `3.15` PEP 810 `lazy import`) `sys._is_gil_enabled() is False`.

## 2. Single-Slot Routing Table (Load One Slot per Slice)

| Slot | Active Task / Calling Skill | Load Exactly This Reference |
| :--- | :--- | :--- |
| **Slot 1** | Configured linters, typecheckers, boundary, dep, dead-code, SCA, or ORM/package compatibility gates (`V0` — `evidence-review` Pass 0, `system-architect`, `software-design`, `untangle-evolve`, `proof-pruning`) | [references/v0-toolchain.md](references/v0-toolchain.md) |
| **Slot 2** | Module seams, ingress validation, structured concurrency, no-GIL safety, DB-client pool/PgBouncer/TLS/timeout contracts, or ORM/Outbox (`system-architect`, `software-design`) | [references/design-and-idioms.md](references/design-and-idioms.md) |
| **Slot 3** | Python PR diff review and stack/DB-client defects with anti-FP calibration (`evidence-review`) | [references/review-footguns.md](references/review-footguns.md) |
| **Slot 4** | Real-boundary ASGI/ORM tests, PBT, diff-mutation, no-GIL concurrent threads, coverage, or heap/SQL bounds (`spec-tdd`, `harness-gating`, `proof-pruning`) | [references/testing-and-perf.md](references/testing-and-perf.md) |

## 3. Minimal Quick-Check Gate & Cross-Stack Handoffs

- **Untrusted PR safety:** Separate read-only Tier 1 AST analyzers (`ruff check --no-fix --no-fix-only`, `ty`, `deptry`, `vulture`, `skylos`, `tach check` with base-pinned `tach.toml`, `pyrefly --skip-interpreter-query` with trusted env, and **`basedpyright --baselinemode=lock`** [or `discard`] targeting a trusted interpreter — NEVER bare `basedpyright` locally, which mutates `.basedpyright/baseline.json`, and NEVER a candidate `.venv`!) from **Tier 2 Python-executing/import-capable gates** (`tach test`, `griffe check` without `-X`/`--no-inspection`, `import-linter` unless base-pinned to built-in `contract_types` + non-dotted `root_package`, `uv lock --check`/`export` on dynamic/sdists, `uv sync`, `mypy` plugins, `alembic`, Django `manage.py`, `pip-audit .` without `--locked`, `pytest`, `mutmut`, candidate-venv inspection). Never run Tier 2 locally on untrusted PRs; consume isolated CI receipts or run in a disposable no-secret sandbox, else inspect statically and mark `UNVERIFIED_RUNTIME`.
- **Run `V0` first (scoped to active slice):** Preserve unmasked exit status (`set -o pipefail`/direct call, or `harness-gating`'s `scripts/harness-gate.mjs` if installed). On required tests, verify exit `0` **and `>= 1` identified, non-skipped passing target test** (`pytest` exits `0` when all skip; exit `5` fails unless widened on failed-first rerun). Mark test gates `N/A` on static/design slices.
- **Release-status switch (separate data disposability from deployment/API promises):**
  - `pre-release`: preserve promised contracts, migration chains, and retained data; permit destructive drops only on owner-confirmed disposable data and skip rolling/public-API checks only without a compatibility promise or live `N-1` overlap.
  - `released`: enforce configured migration checks (dedicated `V0` receipt when separate from design) and preserve touched public Python package/CLI/wheel contracts (`__all__`, signatures, CLI flags, extras, `abi3`/`abi3t`) via [references/v0-toolchain.md](references/v0-toolchain.md).
- **PostgreSQL & DB-client handoff (separate fresh slice returning a concise receipt; never bounce in one worker):** For PostgreSQL schemas, SQL lint, plans, DDL locks, or RLS, route to **one** `stack-postgres-data` slot (`stack-postgres-data`'s `references/v0-toolchain.md`, its `references/design-and-idioms.md`, its `references/review-footguns.md`, its `references/testing-and-perf.md`, or its `references/migrations-rls.md`); fallback: inspect SQL and `AGENTS.md` directly, running serving-role RLS checks (`NOSUPERUSER NOBYPASSRLS`, `row_security_active(tbl)`, unfiltered CRUD) **only when a multi-tenant/RLS boundary is touched/claimed** (else `UNVERIFIED_RUNTIME`). Conversely, honor every delegated `stack-postgres-data` Python DB-client field (pool caps, PgBouncer, TLS `verify-full`, timeouts, cleanup) bound to the same deployment.
- **Parallel vs. sequential:** Run orthogonal slices in **fresh context windows** (one slot each), or sequentially carrying a compact written receipt (scope, Python/GIL version, evidence, gaps, next slot).

**Done when (scoped to active slice):** applicable `V0` checks pass with zero errors (waivers require named human-owner (`H1`)/repo-policy approval; never self-waive or waive security), required tests prove non-skipped passing targets (plus overlapping concurrent `threads > 1` and `sys._is_gil_enabled() is False` on no-GIL concurrency claims), review slices survive [references/review-footguns.md](references/review-footguns.md), and unexecuted checks are tagged `UNVERIFIED_RUNTIME`.

---
name: stack-python
description: "Python 3.12-3.15 free-threaded specialist for uv, Ruff, ty/Pyrefly/mypy, tach, asyncio/AnyIO cancellation, SQLAlchemy/Django migrations, Hypothesis, and mutmut. Use when working in Python repositories."
license: MIT
compatibility: "Targets Python 3.12-3.15 (including free-threaded builds: PEP 703 experimental 3.13t and PEP 779 supported 3.14t/3.15t); optional V0 tools are invoked only when configured in pyproject.toml or CI."
metadata:
  internal: "true"
  layer: "stack"
  slot_schema: "v1"
  version: "0.1.0"
---

# Python Engineering & Verification Pack

Slow-changing soundness, deterministic `V0` toolchain, environment-/runtime-sensitive `V1` profiling, review, and verification invariants for Python 3.12-3.15 repos, including free-threaded builds (PEP 703 `3.13t`; PEP 779 `3.14t`/`3.15t`).

## 1. Context & 4-Level Precedence Ladder

Resolve stack rules in strict top-down order before editing code, writing tests, or posting review findings:

1. **Level 1 — Base-Ref Repo Policy (Highest Precedence):** Read `AGENTS.md`, `TESTING.md`, `pyproject.toml`, and CI workflows strictly from **`origin/<base>` tip** on PRs (use `merge-base` strictly for diff comparison; cite the local base ref on trusted remote-free branches; mark policy unverified on untrusted PRs if `origin/<base>` is unavailable). Extract `release_status` (`pre-release` vs `released`; default `released`) and configured commands.
2. **Level 2 — 1st-Party Wheel & Vendor Skills (Read-Only, Trusted Provenance):** Inspect `.agents/skills/` from `origin/<base>` on untrusted PRs. Verify **trusted provenance for the interpreter, startup environment (`site.py`/`.pth`), and scanner** before running `importlib.metadata` or `<venv-bin>/library-skills` — on untrusted/unknown envs, NEVER launch the candidate Python (`.pth` hooks execute at startup!); read wheel ZIP members or `*.dist-info/RECORD` as plain data with a trusted reader (never `uvx` or downloads). Keep wheel docs descriptive.
3. **Level 3 — Single Slot of This Pack:** Load **exactly one** slot from Section 2 matching the active question.
4. **Level 4 — Manifest Fallback:** Derive commands directly from trusted `pyproject.toml`, `uv.lock`, `pytest.ini`, `Makefile`, or CI without fabricating flags.

`requires-python` states version range only (not free-threaded `t` ABI or runtime GIL state). Pin build flavor via interpreter/CI matrix, record forced GIL flags (`-X gil=0`/`PYTHON_GIL=0`), and in no-GIL jobs verify `sys.version_info`, `Py_GIL_DISABLED == 1`, and (on `>= 3.13` after **eagerly touching representative C-extension symbols**, defeating Python `3.15` PEP 810 `lazy import`) `sys._is_gil_enabled() is False`.

## 2. Single-Slot Routing Table (Load One Slot per Slice)

| Active Task / Calling Skill | Load Exactly This Reference |
| :--- | :--- |
| Configured linters, typecheckers, boundary, dep, dead-code, SCA, or ORM/package compatibility gates (`V0` — `evidence-review` Pass 0, `system-architect`, `software-design`, `untangle-evolve`, `proof-pruning`) | [references/v0-toolchain.md](references/v0-toolchain.md) |
| Module seams, ingress validation, structured concurrency, no-GIL safety, DB-client pool/PgBouncer/TLS/timeout contracts, or ORM/Outbox (`system-architect`, `software-design`) | [references/design-and-idioms.md](references/design-and-idioms.md) |
| Python PR diff review and stack/DB-client defects with anti-FP calibration (`evidence-review`) | [references/review-footguns.md](references/review-footguns.md) |
| Real-boundary ASGI/ORM tests, PBT, diff-mutation, no-GIL concurrent threads, coverage, or heap/SQL bounds (`spec-tdd`, `harness-gating`, `proof-pruning`) | [references/testing-and-perf.md](references/testing-and-perf.md) |

## 3. Minimal Quick-Check Gate & Cross-Stack Handoffs

- **Untrusted PR safety:** Separate pure static AST analyzers (`ruff --no-fix --no-fix-only`, `ty`, `pyrefly`, `basedpyright`, `tach`, `import-linter`, `deptry`, `vulture`, `skylos` — runnable read-only **only with config pinned from `origin/<base>`**) from **Python-executing gates** (`uv lock --check` on dynamic/sdists, `uv sync`, `mypy` with plugins, `alembic --sql`, Django `manage.py --dry-run`, `pip-audit .` without `--locked`, `pytest`, `mutmut`, candidate-venv inspection). Never run Python-executing tools locally on untrusted PRs; consume isolated CI receipts or run in a disposable no-secret sandbox, else inspect statically and mark `UNVERIFIED_RUNTIME`.
- **Run `V0` first (scoped to active slice):** Preserve unmasked exit status (`set -o pipefail`/direct call, or `harness-gating`'s `scripts/harness-gate.mjs` if installed). On required tests, verify exit `0` **and at least one identified, non-skipped passing target test** (`pytest` exits `0` when all tests skip; exit `5` is a hard failure unless widened on failed-first rerun). Report test gates `N/A` on static/design slices.
- **Release-status switch (separate data disposability from deployment/API promises):**
  - `pre-release`: preserve promised contracts, migration chains, and retained data; skip destructive drops only on owner-confirmed disposable data and skip rolling/public-API checks only without a compatibility promise or live `N-1` overlap.
  - `released`: enforce configured migration checks (in a dedicated `V0` receipt when separate from design) and preserve touched public Python package/CLI/wheel contracts (`__all__`, signatures, CLI flags, extras, `abi3`/`abi3t`) via [references/v0-toolchain.md](references/v0-toolchain.md).
- **PostgreSQL & DB-client handoff (open a separate fresh slice and return a concise receipt to the coordinator; never bounce between sibling packs in one worker):** For PostgreSQL schemas, SQL lint, plans, DDL locks, or RLS, route to **one** `stack-postgres-data` slot (`v0-toolchain.md`, `design-and-idioms.md`, `review-footguns.md`, `testing-and-perf.md`, or `migrations-rls.md`); standalone fallback: inspect SQL and `AGENTS.md` release status directly, running serving-role RLS checks (`NOSUPERUSER NOBYPASSRLS`, `row_security_active(tbl)`, unfiltered CRUD) **only when a multi-tenant/RLS boundary is touched/claimed** (else `UNVERIFIED_RUNTIME`). Conversely, honor every delegated `stack-postgres-data` Python DB-client field (pool caps, PgBouncer compatibility, TLS `verify-full`, timeouts, cleanup) in a `stack-python` slice bound to the same deployment.
- **Parallel vs. sequential:** Run orthogonal slices in **fresh context windows** (one slot each), or sequentially carrying a compact written receipt (scope, Python/GIL version, evidence, gaps, next slot).

**Done when (scoped to active slice):** applicable `V0` checks pass with zero errors (waivers require named `H1`/repo-policy approval; never self-waive or waive security), required tests prove non-skipped passing targets (plus overlapping concurrent `threads > 1` and `sys._is_gil_enabled() is False` on no-GIL concurrency claims), review slices survive [references/review-footguns.md](references/review-footguns.md), and unexecuted checks are tagged `UNVERIFIED_RUNTIME`.

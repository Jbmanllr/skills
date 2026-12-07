# Python `V0` Deterministic Toolchain & Gate Contracts

Invoke only tools configured in the repository's base-ref `pyproject.toml`, lockfiles, or CI workflows. Local repo policy takes precedence over any default below.

## 1. Environment, Lockfile & Supply-Chain Gates

| Gate | Command Pattern | Verified Contract & Critical Traps |
| :--- | :--- | :--- |
| **Lockfile hermeticity (`uv`)** | `uv lock --check` and `uv sync --locked` | Fails loudly whenever `uv.lock` drifts from `pyproject.toml`. Use `--frozen` only in offline environments where lockfile freshness was checked earlier; pin Python minor/free-threaded version in `.python-version` and `requires-python`. |
| **Vulnerability audit (`pip-audit`)** | `pip-audit --locked .` (PEP 751 `pylock.*.toml`) **or** `pip-audit -r requirements.lock --disable-pip --require-hashes` | Never combine `--locked` with `-r`/`--disable-pip` (they are mutually exclusive in `pip-audit`: `--locked` audits PEP 751 `pylock.toml`/`pylock.*.toml` under a project path, whereas `--disable-pip` requires `-r` plus `--require-hashes` or `--no-deps`). **On untrusted repos, use `--locked .` or `-r requirements.lock --disable-pip --require-hashes`** to prevent executing arbitrary `setup.py` build code during dependency resolution. Note `V1` blind spot: OSV/PyPI feeds miss 0-day malicious `.pth` wheels until published — pair with lockfile hashes and release-age cooldowns. |

## 2. Lint & Format (`Ruff`)

- Run `ruff check .` (or scoped paths on large repos) with a curated low-FP rule set:
  - `F` (Pyflakes correctness), `B` (flake8-bugbear), `I` (import sorting), `ASYNC` (async pitfalls; allow targeted excludes such as `ASYNC109` where explicit timeout parameters are intentional), `PT` (pytest style), `TID` (tidy imports — enabling `TID` alone defines zero banned APIs by default; `TID251` enforces bans only when `[tool.ruff.lint.flake8-tidy-imports.banned-api]` is explicitly configured, e.g., banning `unittest.mock` / monkeypatching in favor of real boundaries and `Protocol`/DI fakes), `S` (Bandit security subset — exempt `S101` under `tests/` via `per-file-ignores`), and **`RUF100`** (`unused-noqa`).
- **`RUF100` anti-suppression rule:** Keep `RUF100` enabled so stale `# noqa` comments fail CI instead of masking future bugs.
- **Never run `--unsafe-fixes` blindly:** Unsafe fixes can alter runtime semantics (e.g., removing seemingly unused side-effecting expressions or changing exception tuples). Inspect diffs explicitly before accepting any unsafe fix.
- **Format scoping:** Run `ruff format --check <touched-files>` in PR review or follow the repo's exact format target to avoid unrelated diff churn.

## 3. Static Type Checkers (2026 Rust GA & Plugin Split)

Match the type checker already declared in `pyproject.toml` / CI:

| Checker | When to Use | Non-Negotiable Flags & Traps |
| :--- | :--- | :--- |
| **`ty`** (`1.2+` GA, `ty check`) | Modern Python repos pairing with `uv` + `Ruff` without legacy mypy plugins. | Verify `[tool.ty.environment]` and `[tool.ty.rules]` directly against the installed `ty` binary (`ty --help` / official docs). Never copy unverified migration blog keys into `[tool.ty]` — verify every key against the installed version. |
| **`Pyrefly`** (`pyrefly check`) | Fast full-program inference, including partially annotated legacy repos. | Check stub/plugin compatibility for Django/SQLAlchemy/Pydantic before replacing `mypy` or `basedpyright`. |
| **`basedpyright`** | Strict Pyright semantics (`reportAny`, `reportUnreachable`, `reportUnusedCallResult`). | Default `recommended`/`all` mode is noisy on untyped legacy trees — adopt via `--writebaseline` or start at `typeCheckingMode = "standard"` rather than adding blanket `# pyright: ignore`. |
| **`mypy`** (`2.4+`) | Repos relying on Django (`django-stubs`), SQLAlchemy 2.0, or Pydantic mypy plugins. | **Bare `mypy` skips untyped function bodies!** Enforce `--strict` (or explicit `disallow_untyped_defs = true`) AND **`--warn-unused-ignores`** (`warn_unused_ignores = true`) to defeat stale `# type: ignore` rot. |

## 4. Module Boundaries, Dependencies & Dead Code

- **`tach` (module graph & public interface enforcement):**
  - Run `tach check` (and `tach test` for impacted test selection) only *after* declaring modules and allowed `depends_on` edges in `tach.toml`.
  - **CRITICAL TRAP — Never run blind `tach sync`:** `tach sync` rewrites `tach.toml` to record every existing illegal import as an approved edge, silently legitimizing architectural decay.
- **`import-linter` (`lint-imports`):**
  - Prefer `import-linter` when you need declarative `layers`, `independence`, `forbidden`, or `acyclic_siblings` contracts that catch **transitive indirect leaks** (e.g., `domain -> adapters -> infra`). Note static AST graphs miss dynamic `importlib` calls and Django string-referenced `ForeignKey("app.Model")`.
- **`deptry`:**
  - Enforces `DEP001` (missing/undeclared imports), `DEP002` (unused dependencies), `DEP003` (transitive imports), and `DEP004` (misplaced dev dependencies). Map mismatched import-vs-package names (e.g., `PIL` vs `Pillow`) and namespace packages explicitly in `[tool.deptry]`.
- **Dead code (`skylos` / `vulture`):**
  - Use **`skylos`** for FastAPI/Django/Flask route-aware dead-code detection (disable overlapping SAST/secret passes in `skylos` if a dedicated security scanner already runs).
  - Use **`vulture --min-confidence 80`** paired with a committed `--make-whitelist` file so dynamic callbacks, Pydantic validators, and pytest fixtures are not false-flagged; never auto-delete dynamic reflection entrypoints without caller proof.

## 5. ORM Migration Gates (`released` vs. `pre-release`)

- **`pre-release` repos:** Skip zero-downtime migration blocks and destructive-drop warnings on disposable schemas; still keep migration heads clean if migrations exist.
- **`released` repos (mandatory checks):**
  1. **Alembic / SQLAlchemy:**
     - `alembic check` — fails on model-vs-migration drift.
     - `alembic heads` — assert exact count `== 1` (reject unmerged branch heads).
     - `alembic upgrade base:head --sql` — emit offline DDL SQL for lock linting. Remember `alembic revision --autogenerate` turns column renames into destructive `DROP` + `ADD`, and `op.execute()` importing live ORM models fails offline `--sql` rendering.
  2. **Django:**
     - `python manage.py lintmigrations --exclude-apps <third_party>` (`django-migration-linter`) — blocks `DROP`, `RENAME`, and `NOT NULL` without default across rolling `N-1`/`N` deployments. Audit custom `RunPython` / `RunSQL` manually.
  3. **PostgreSQL lock & RLS handoff:** When emitted SQL targets PostgreSQL, check whether the `stack-postgres-data` skill is installed and load its `references/v0-toolchain.md` and its `references/migrations-rls.md` for `squawk`/`eugene` lock gates; otherwise inspect emitted SQL for `ACCESS EXCLUSIVE` rewrites, non-concurrent index builds, and missing `lock_timeout`.

## 6. Level 2 Bridge: Wheel-Embedded & Official Vendor Skills

Before writing framework-specific code (FastAPI, Typer, SQLModel, Litestar, Polars, PyTorch, MLflow, or Astral CLI flags), check local installed docs in read-only mode:

- **Installed Python wheels (`tiangolo/library-skills`):** Inspect `<venv>/lib/python*/site-packages/<pkg>/.agents/skills/` (or run `uvx library-skills scan --json` when `library-skills` is already present in the project environment). Keep generated symlinks strictly inside project-local `.agents/skills/` during development — never commit symlinks inside a published skill directory.
- **Official upstream skills:** Defer `uv`/`ruff`/`ty` CLI flag details to `astral-sh/agent-plugins` when installed, and defer framework APIs to their respective 1st-party skills while applying this pack's `V0` and soundness gates.

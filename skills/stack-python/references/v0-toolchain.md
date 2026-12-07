# Python `V0` Deterministic Toolchain & Gate Contracts

Invoke only tools configured in the repository's base-ref `pyproject.toml`, lockfiles, or CI workflows. Local repo policy takes precedence over any default below. On untrusted PRs, run candidate builds, installs, or tool executions only via isolated CI receipts or a disposable no-secret sandbox.

## 1. Environment, Lockfile & Supply-Chain Gates

| Gate | Command Pattern | Verified Contract & Critical Traps |
| :--- | :--- | :--- |
| **Lockfile hermeticity (`uv`)** | `uv lock --check` and `uv sync --locked` | `--locked` enforces lockfile freshness (note a compatible constraint edit in `pyproject.toml` may legitimately leave `uv.lock` unchanged). **`--frozen` vs `--offline` trap:** `--frozen` skips lock freshness checks and does **not** block network downloads — for offline sync, pair with explicit `--offline` against a pre-populated cache! Use `requires-python` for the supported version range only, pin free-threaded build flavor via the project's interpreter selector/CI matrix, and verify runtime GIL state separately. |
| **Vulnerability audit (`pip-audit`)** | `pip-audit --strict --locked .` (PEP 751 `pylock.*.toml`) **or** `pip-audit --strict -r requirements.lock --disable-pip --require-hashes` | Never combine `--locked` with `-r`/`--disable-pip` (they are mutually exclusive in `pip-audit`: `--locked` audits PEP 751 `pylock.toml`/`pylock.*.toml` under a project path, whereas `--disable-pip` requires `-r` plus `--require-hashes` or `--no-deps`). On untrusted repos, use `--locked .` or `-r requirements.lock --disable-pip --require-hashes` to prevent executing arbitrary `setup.py` build code. **Unaudited-package & feed-drift traps:** A valid PEP 751 local-source package without a version can be skipped and still exit `0` unless `--strict` is passed (or skipped counts are parsed and explicitly dispositioned). Record advisory source/feed, timestamp, lock digest, and audited/skipped counts — online lookups are live (non-deterministic over time) unless pinned to an advisory snapshot, and OSV/PyPI feeds miss unpublished 0-day malicious `.pth` wheels. |

## 2. Lint & Format (`Ruff`)

- Run `ruff check .` (or scoped paths on large repos) with a curated low-FP rule set:
  - `F` (Pyflakes correctness), `B` (flake8-bugbear), `I` (import sorting), `ASYNC` (async pitfalls; allow targeted excludes such as `ASYNC109` where explicit timeout parameters are intentional), `PT` (pytest style), `TID` (tidy imports — enabling `TID` alone defines zero banned APIs by default; `TID251` enforces configured `[tool.ruff.lint.flake8-tidy-imports.banned-api]` imports, checking inherited/extended configs; note banning `unittest.mock` via `TID251` does **not** automatically ban pytest's `monkeypatch` fixture or attribute assignment), `S` (Bandit security subset — exempt `S101` under `tests/` via `per-file-ignores`), and **`RUF100`** (`unused-noqa`).
- **`RUF100` anti-suppression rule:** Keep `RUF100` enabled so stale `# noqa` comments fail CI instead of masking future bugs.
- **Never run `--unsafe-fixes` blindly:** Unsafe fixes can alter runtime semantics (e.g., removing side-effecting expressions or changing exception tuples). Inspect diffs explicitly before accepting any unsafe fix.
- **Format scoping:** Run `ruff format --check <touched-files>` in PR review or follow the repo's exact format target to avoid unrelated diff churn.

## 3. Static Type Checkers (2026 Rust GA & Plugin Split)

Match the type checker already declared in `pyproject.toml` / CI:

| Checker | When to Use | Non-Negotiable Flags & Traps |
| :--- | :--- | :--- |
| **`ty`** (`1.2+` GA, `ty check`) | Modern Python repos pairing with `uv` + `Ruff` without legacy mypy plugins. | Verify `[tool.ty.environment]` and `[tool.ty.rules]` directly against the installed `ty` binary (`ty --help` / official docs). Never copy unverified migration blog keys into `[tool.ty]`. |
| **`Pyrefly`** (`pyrefly check`) | Fast full-program inference, including partially annotated legacy repos. | Check stub/plugin compatibility for Django/SQLAlchemy/Pydantic before replacing `mypy` or `basedpyright`. |
| **`basedpyright`** | Strict Pyright semantics (`reportAny`, `reportUnreachable`, `reportUnusedCallResult`). | Default `recommended`/`all` mode is noisy on untyped legacy trees — adopt via `--writebaseline` or start at `typeCheckingMode = "standard"` rather than adding blanket `# pyright: ignore`. |
| **`mypy`** (`2.4+`, or pinned compatible version) | Repos relying on Django (`django-stubs`), Pydantic mypy plugins, or SQLAlchemy typing. | **SQLAlchemy plugin compatibility trap:** SQLAlchemy 2.0's legacy mypy plugin officially supports only through **`mypy 1.10.1`**! Separate native SQLAlchemy 2.x `Mapped[T]` / `mapped_column()` (works with modern `mypy` without the legacy plugin) from legacy plugin repos (preserve the project's tested compatible pin or migrate to `Mapped[T]` first, verifying with a positive check on the declared Python version!). Bare `mypy` skips untyped function bodies — use `--check-untyped-defs` on partially typed repos or `--strict` / `disallow_untyped_defs = true` where strict typing is required, paired with `--warn-unused-ignores`. |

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
  - Use **`vulture --min-confidence 80`** (selectable confidence threshold, not a universal FP guarantee) paired with a committed `--make-whitelist` file so dynamic callbacks, Pydantic validators, and pytest fixtures are not false-flagged; never auto-delete dynamic reflection entrypoints without caller proof.

## 5. ORM Migration Gates (`released` vs. `pre-release`)

- **`pre-release` repos:** Skip zero-downtime migration blocks and destructive-drop warnings **only on owner-confirmed disposable schemas/data** (preserve promised contracts, migration-chain validity, and any retained pilot/staging data).
- **`released` repos (scoped to touched schema surfaces):**
  1. **Alembic / SQLAlchemy:**
     - `alembic heads` — compare against the repository's **expected head set** (projects may intentionally maintain multiple labeled bases/branches rather than a single head).
     - `alembic check` — catches autogenerate-visible drift (within autogenerate's documented limits; pair with upgrading a disposable baseline DB to target when data preservation matters).
     - `alembic upgrade <base>:<target> --sql` — use branch-qualified targets to emit offline DDL SQL for lock linting. Watch for `autogenerate` turning column renames into destructive `DROP` + `ADD`. Distinguish historical coupling (importing evolving live ORM models in migrations) from offline SQL rendering failures (operations relying on live DB query results or unrendered bound values; literal text `op.execute()` renders offline).
  2. **Django:**
     - Run **`python manage.py makemigrations --check --dry-run`** first (catches changed models missing a migration file altogether, which `lintmigrations` misses!), then `python manage.py lintmigrations --exclude-apps <third_party>` (`django-migration-linter`), and audit custom `RunPython` / `RunSQL` manually.
  3. **PostgreSQL lock & RLS handoff (one slot per question):** When emitted SQL targets PostgreSQL, check whether the `stack-postgres-data` skill is installed and route each question to **one** slot in a separate slice (its `references/v0-toolchain.md` for `squawk`/`eugene` linter setup or its `references/migrations-rls.md` for DDL locks/RLS); otherwise inspect emitted SQL for `ACCESS EXCLUSIVE` rewrites, non-concurrent index builds, and missing `lock_timeout` directly (marking live lock/RLS checks `UNVERIFIED_RUNTIME` when only SQL is inspected).

## 6. Level 2 Bridge: Wheel-Embedded & Official Vendor Skills (Zero Implicit Downloads)

Before writing framework-specific code (FastAPI, Typer, SQLModel, Litestar, Polars, PyTorch, MLflow, or Astral CLI flags), inspect **already-installed** local docs in read-only mode without triggering network fetches:

- **Installed Python wheels (`library-skills` / `importlib.metadata`):** Avoid spawning isolated `uvx` tool runs during local inspection because `uvx` creates an isolated environment and can implicitly resolve/download packages even when the project already holds a pinned copy. Instead, invoke the already-resolved executable inside the project environment (e.g., `<venv-bin>/library-skills scan --json` if present) or inspect installed distribution RECORD metadata cross-platform via the target interpreter's `importlib.metadata` (do not hardcode Unix-only `site-packages` globs, and never execute untrusted discovered packages). If absent, skip discovery cleanly and use local manifests. Keep generated symlinks strictly inside project-local `.agents/skills/` during development — never commit symlinks inside a published skill directory.
- **Official upstream skills:** Defer `uv`/`ruff`/`ty` CLI flag details to `astral-sh/agent-plugins` when locally installed and provenance-checked, and defer framework APIs to their respective 1st-party skills while applying this pack's `V0` and soundness gates.

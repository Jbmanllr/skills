# Python `V0` Deterministic Toolchain & Gate Contracts

Invoke only tools configured in the repository's **`origin/<base>` tip** `pyproject.toml`, lockfiles, or CI workflows (use `merge-base` strictly for diff comparison; cite the local base ref explicitly on trusted remote-free branches; mark policy unverified on untrusted PRs if `origin/<base>` is unavailable). Local repo policy governs over defaults.

**Untrusted-PR Trust Tiers (CRITICAL — do NOT conflate static flags with safe execution!):**
- **Tier 1 — Pure static AST analyzers** (`ruff --no-fix --no-fix-only`, `ty`, `pyrefly`, `basedpyright`, `tach`, `import-linter`, `deptry`, `vulture`, `skylos`): safe to run read-only on untrusted PR source **ONLY when pointed at config pinned from `origin/<base>`** (never let a candidate `pyproject.toml`/`ruff.toml`/`tach.toml` weaken rules or enable `fix = true`).
- **Tier 2 — Python-executing gates** (`uv lock --check` when `dynamic = [...]` or sdists exist, `uv sync`, `mypy` with repo `plugins = [...]`, `alembic` even with `--sql`, Django `manage.py` even with `--dry-run`, `pip-audit .` without `--locked`, `pytest`, `mutmut`, and candidate-venv `importlib.metadata` / `<venv-bin>/library-skills`): **MUST NEVER run locally on untrusted PRs** — consume isolated CI receipts or run inside a disposable no-secret sandbox with no primary-repo write access, else mark `UNVERIFIED_RUNTIME`.

## 1. Environment, Lockfile & Supply-Chain Gates

| Gate | Command Pattern | Verified Contract & Critical Traps |
| :--- | :--- | :--- |
| **Lockfile hermeticity (`uv`)** | `uv lock --check` and `uv sync --locked` | `--locked` enforces lockfile freshness (compatible edits may leave `uv.lock` unchanged). **Untrusted-PR & supply-chain traps:** `uv lock --check` / `sync` invokes build backends when `dynamic = [...]` or sdists are present — isolate on untrusted PRs and harden supply-chain-sensitive syncs with `exclude-newer` cooldowns and `--no-build` / `--only-binary` (mitigating malicious `.pth` 0-day wheels). **`--frozen` vs `--offline`:** `--frozen` skips lock freshness checks and does **not** block network downloads — pair with explicit `--offline` against a pre-populated cache! Pin free-threaded build flavor via interpreter selector/CI matrix and verify runtime GIL state separately. |
| **Vulnerability audit (`pip-audit`)** | **PEP 751 / `uv.lock` bridge:** `uv export --locked --format pylock.toml --output-file pylock.toml && pip-audit --strict --locked .` **or** `pip-audit --strict -r requirements.lock --disable-pip --require-hashes` | **`uv.lock` trap:** `pip-audit --locked .` reads ONLY PEP 751 `pylock.toml`/`pylock.*.toml` — running it directly on a `uv.lock` repo exits fatally (`no lockfiles found in .`) unless you export `pylock.toml` first! Never combine `--locked` with `-r`/`--disable-pip` (mutually exclusive). **`--service osv` hash trap:** `--require-hashes` validates hash *values* only under default `--service pypi` — under `--service osv` it checks hash *presence* only! Keep `--strict` so local-source packages without versions are not silently skipped with exit `0`, record advisory feed/timestamp/lock digest/audited+skipped counts, and remember feeds lag 0-day `.pth` wheels. |

## 2. Lint & Format (`Ruff`)

- **Check-only command (CRITICAL anti-mutation trap):** Run **`ruff check --no-fix --no-fix-only .`** (with `--config <base-config>` pinned to `origin/<base>` on untrusted PRs; or scoped paths on large repos). **Why BOTH flags matter:** if a repository's `pyproject.toml` sets `fix = true`, bare `ruff check .` silently edits files and exits `0`; if it sets `fix-only = true`, even `--no-fix` alone still rewrites input and exits `0`! Always collect the Pass 0 lint receipt on the unmodified tree before any separate auto-fix workflow.
- Curated low-FP rule set: `F` (Pyflakes), `B` (flake8-bugbear), `I` (import sorting), `ASYNC` (allow targeted excludes like `ASYNC109` where explicit timeout params are intentional), `PT` (pytest style), `TID` (`TID251` enforces configured `[tool.ruff.lint.flake8-tidy-imports.banned-api]`, checking inherited configs; note banning `unittest.mock` via `TID251` does **not** ban pytest's `monkeypatch` fixture), `S` (Bandit subset — exempt `S101` under `tests/` via `per-file-ignores`), and **`RUF100`** (`unused-noqa`).
- **Never run `--unsafe-fixes` blindly:** Unsafe fixes can alter runtime semantics; inspect diffs explicitly before accepting.
- **Format scoping:** Run `ruff format --check <touched-files>` in PR review or follow the repo's exact format target to avoid unrelated churn.

## 3. Static Type Checkers (2026 Rust GA & Plugin Split)

Match the type checker declared in `origin/<base>` `pyproject.toml` / CI:

| Checker | When to Use | Non-Negotiable Flags & Traps |
| :--- | :--- | :--- |
| **`ty`** (`1.2+` GA, `ty check`) | Modern Python repos pairing with `uv` + `Ruff` without custom mypy plugins (`ty 1.3+` adds built-in Django model inference via `django-stubs >= 6.1.3`). | Verify `[tool.ty.environment]` and `[tool.ty.rules]` directly against the installed `ty` binary (`ty --help` / official docs). Never copy unverified keys into `[tool.ty]`. |
| **`Pyrefly`** (`pyrefly check`) | Fast full-program inference, including partially annotated legacy repos. | **Silent `basic` fallback trap:** Running bare `pyrefly check` with no `pyrefly.toml`/`[tool.pyrefly]` (or migratable config) silently degrades to `preset = "basic"`! Require explicit config or `--preset default`/`strict`, and verify stub/plugin coverage for Django/SQLAlchemy/Pydantic before replacing `mypy`/`basedpyright`. |
| **`basedpyright`** | Strict Pyright semantics (`reportAny`, `reportUnreachable`, `reportUnusedCallResult`). | **Baseline trap:** `--writebaseline` unconditionally absorbs every new error into `.basedpyright/baseline.json` and exits `0` — use it **strictly as a one-time onboarding step**; CI MUST run bare `basedpyright` (default `--baselinemode=lock`) or start at `typeCheckingMode = "standard"` rather than blanket `# pyright: ignore`. |
| **`mypy`** (`2.4+`, or pinned compatible version) | Repos relying on custom mypy plugins, Pydantic mypy plugins, or legacy SQLAlchemy plugin setups. | **Untrusted-PR trap:** `plugins = [...]` imports and executes arbitrary Python (isolate on untrusted PRs!). **SQLAlchemy plugin limit:** SQLAlchemy 2.0's legacy mypy plugin supports only through **`mypy 1.10.1`** — prefer native `Mapped[T]` / `mapped_column()` on modern `mypy` or preserve the tested compatible pin. Use `--check-untyped-defs` on partially typed repos or `--strict` / `disallow_untyped_defs = true` where strict typing is required, paired with `--warn-unused-ignores`. |

## 4. Module Boundaries, Dependencies & Dead Code

- **`tach` (module graph & public interfaces):**
  - Run `tach check` (and `tach test` for impacted test selection) only after declaring modules and allowed `depends_on` edges in `tach.toml`.
  - **Trap — Never run blind `tach sync`:** `tach sync` can silently bless existing undeclared **dependency edges** in `tach.toml` (note nonpublic symbol imports are governed separately by interface contracts). Review any diff and prove boundaries with one allowed public import + one disallowed private import.
- **`import-linter` (`lint-imports`):** Prefer when declarative `layers`, `independence`, `forbidden`, or `acyclic_siblings` contracts are needed to catch **transitive indirect leaks** (`domain -> adapters -> infra`). Static AST graphs miss dynamic `importlib` calls and Django string `ForeignKey("app.Model")`.
- **`deptry`:** Enforces `DEP001` (missing), `DEP002` (unused), `DEP003` (transitive), `DEP004` (misplaced dev), and **`DEP005`** (stdlib declared as third-party dependency). Map import-vs-package name mismatches (`PIL`/`Pillow`) and namespace packages in `[tool.deptry]`.
- **Dead code (`skylos` / `vulture`):**
  - **`skylos .`:** Route-aware dead-code detection for FastAPI/Django/Flask. Runs **dead code only by default** — SAST (`--danger`/`--security`) and `--secrets` are opt-in (avoid enabling `-a`/`--danger`/`--secrets` if a dedicated security scanner already runs).
  - **`vulture --min-confidence 60`:** Vulture assigns **`60%`** confidence to ALL unused functions, methods, classes, properties, attributes, and variables (`90%` imports, `100%` unreachable/unused args) — passing `--min-confidence 80` suppresses 100% of dead functions/classes! Run **`vulture --min-confidence 60`** paired with a committed `--make-whitelist` file (to suppress callbacks, Pydantic validators, and pytest fixtures), reserving `90`/`100` strictly for import/unreachable-only scans; never delete reflection entrypoints without caller proof.

## 5. ORM Migration & Public-Surface Gates (`released` vs. `pre-release`)

Decide data disposability independently from active `N-1` deployment or public-API compatibility promises:

- **`pre-release` repos:** Skip destructive-drop blocks only on owner-confirmed disposable schemas/data, and skip rolling/public-API compatibility only when no compatibility promise or live `N-1` overlap exists (preserve retained pilot/staging data, valid migration chains, and promised contracts).
- **`released` repos (scoped to touched surfaces):**
  1. **Public Python package / CLI / wheel contracts:** On touched public imports (`__all__`), function signatures, CLI flags, optional extras, or `abi3`/`abi3t` ABI boundaries, verify compatibility via configured `griffe check` or consumer/installed-wheel contract tests.
  2. **Alembic / SQLAlchemy (Tier 2 — executes `env.py`/migration Python; isolate on untrusted PRs!):**
     - `alembic heads` — compare against the repo's **expected head set** (projects may intentionally maintain multiple branches).
     - `alembic check` — catches autogenerate-visible drift (pair with upgrading a disposable baseline DB when preserving data).
     - `alembic upgrade <branch>@<base>:<branch>@<target> --sql` (or concrete rev IDs `<rev1>:<rev2>` on multi-head repos) — emit offline DDL SQL for lock linting. Watch for `autogenerate` turning renames into `DROP` + `ADD`. Distinguish historical coupling (importing live ORM models) from offline rendering limits (operations reading live DB rows or unrendered bound values; literal `op.execute()` renders offline).
  3. **Django (Tier 2 — executes `settings.py`/`models.py`; isolate on untrusted PRs!):**
     - Run **`python manage.py makemigrations --check --dry-run`** first (catches missing migration files that `lintmigrations` misses), then `python manage.py lintmigrations --exclude-apps <third_party>`, and audit custom `RunPython` / `RunSQL` manually.
  4. **PostgreSQL lock & RLS handoff (anti-bounce):** When emitted SQL targets PostgreSQL, open a separate fresh slice for **one** `stack-postgres-data` slot (its `references/v0-toolchain.md` for `squawk`/`eugene` or `stack-postgres-data`'s `references/migrations-rls.md` for DDL locks/RLS) and return a concise receipt to the coordinator (never bounce between sibling packs in one worker); standalone fallback: inspect emitted SQL for `ACCESS EXCLUSIVE` rewrites, non-concurrent indexes, and missing `lock_timeout` directly (marking live checks `UNVERIFIED_RUNTIME`).

## 6. Level 2 Bridge: Wheel-Embedded & Official Vendor Skills (Zero Untrusted Execution)

Before writing framework-specific code (FastAPI, Typer, SQLModel, Litestar, Polars, PyTorch, MLflow, Astral CLI), inspect local docs read-only without triggering network fetches or executing untrusted Python startup hooks:

- **Installed Python wheels (`library-skills` / `importlib.metadata` — provenance gate!):** Never spawn `uvx` (can fetch packages). Require **trusted provenance for the interpreter, its startup environment (`site.py`/`.pth`), and the scanner** before executing `<venv-bin>/library-skills scan --json` or invoking the target interpreter's `importlib.metadata`! On an untrusted or unknown environment, launching its Python executes attacker `.pth` startup hooks before metadata reads — instead read wheel ZIP members or `*.dist-info/RECORD` as plain data using a trusted reader outside that environment (or run inside isolated CI/sandbox). Keep generated symlinks strictly inside project-local `.agents/skills/` during dev — never commit symlinks in published skill directories.
- **Official upstream skills:** Defer `uv`/`ruff`/`ty` CLI flag details to locally installed, provenance-checked `astral-sh/agent-plugins`, and defer framework APIs to 1st-party skills while applying this pack's `V0` and soundness gates.

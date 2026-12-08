# App-Archetype Testing Tiers and `.gate-plan.json` Blueprints

Use this reference when designing a repository's test-tier architecture from scratch, auditing mismatched test shapes across application types, authoring a declarative `.gate-plan.json` router, or setting the boundary between workspace DAG selectors and coarse CI tier routing.

## 1. Test Size × Test Scope and SMURF (Why Fixed 1D Ratios Fail)

One-dimensional test ratios (such as a blanket 70/20/10 pyramid) conflate two orthogonal axes from Google's testing model and fail across heterogeneous applications:

- **Test Size (resource & isolation footprint — drives flakiness):** `Small` (single-process, in-memory, hermetic), `Medium` (single-machine, loopback sockets, local disposable DB/broker, local headless browser), and `Large` (multi-machine, staging clusters, device farms, live external services). Empirically, flakiness climbs sharply with size: **`0.5%` (`Small`) -> `1.6%` (`Medium`) -> `14%` (`Large`)**, with Android emulators reaching **`25.46%`** *(Listfield, 2017)*.
- **Test Scope (code & boundary coverage — drives fidelity & fault localization):** `Narrow` (single unit/aggregate), `Medium` (component or service + real storage/browser), and `Broad` (end-to-end multi-component journey).
- **SMURF trade-off lens:** Balance **S**peed, **M**aintainability, **U**tilization, **R**eliability, and **F**idelity per risk rather than chasing a fixed ratio — place each risk at the **smallest Test Size** that preserves real-boundary Fidelity (`Law T3`).

| Shape / Model | Best-Fit Archetypes | Concrete Failure Mode When Misapplied |
| --- | --- | --- |
| **Testing Pyramid** | Libraries, SDKs, compilers, parsers, pure engines | Solitary-mock lock-in on CRUD/DB microservices: mocks mirror ORM internals and pass green while real SQL, RLS, and migrations break. |
| **Testing Honeycomb** | Backend APIs & DB-backed microservices | Slow, coarse feedback on pure algorithmic libraries where thousands of narrow unit and property tests could run in milliseconds. |
| **Testing Trophy** | Full-stack web UI & interactive client apps | Misses native ABI/header compatibility, memory/thread sanitizer matrices, and cross-OS binary contracts on systems libraries. |
| **Testing Diamond** | CLIs, data/streaming pipelines, asymmetric native/mobile | Unchecked medium/broad suites cross the `10 min` PR wall, driving gate bypasses unless the pure-core unit base stays thick. |
| **Size × Scope + SMURF** | All 7 archetypes & polyglot/hybrid repositories | Drifts into ad-hoc skip rules unless codified in a fail-open `.gate-plan.json` router guarded by a `< 1 s` self-test. |

## 2. 7-Archetype × 5-Lifecycle-Moment Tier Matrix

Map checks onto the five portable lifecycle moments in [tiered-ci-and-economics.md](tiered-ci-and-economics.md) using a strict **`V0` vs. `V1`** split:

- **`V0` (PR-blocking, deterministic):** Runs across `edit` (`< 15 s`), `pre-push` (`< 2 min`), and `PR` (`<= 10 min`). Zero external network or billed API calls, `retries: 0`, frozen clocks/seeds, and `executedTests >= 1`.
- **`V1` (scheduled / release, environment-, hardware-, or budget-sensitive):** Runs on `post-merge / nightly` and `release`. Device farms, cross-browser visual matrices, full restore/overload drills, and isolated-wallet stochastic LLM evals.

Read `release_status` (`pre-release` vs. `released`, default `released`) from trusted base `AGENTS.md` to activate the compatibility delta below. Under **either** status, preserve every compatibility guarantee the product explicitly promises; on `pre-release`, destructive resets, recreations, or in-place rebuilds are allowed **only on owner-confirmed disposable data** (keeping migration chains valid). Delegate language- and framework-specific runner, linter, sanitizer, ABI, migration, a11y, and bundle-size flags to the matching stack pack (see [SKILL.md](../SKILL.md) Step 3).

| Archetype (Shape & `gate-probe.mjs` Profiles) | `V0` PR-Blocking (`edit` · `pre-push` · `PR <= 10 min`) | `V1` Scheduled / Release (`nightly` · `release`) | Never Block PR CI With | `pre-release` vs. `released` Delta |
| --- | --- | --- | --- | --- |
| **1. Library / SDK / Package** *(Pyramid; `unit`, `ts-build` / `rust-nextest`)* | **`edit`:** types/lint + pure unit · **`pre-push`:** unit + PBT/fuzz seed corpus + `V0` alloc/size checks · **`PR`:** clean-room install/pack smoke, sanitizers/race checks, `floor-guard` | **`nightly`:** long fuzz/PBT budgets, full compiler/runtime matrix, diff mutation · **`release`:** signed package/SBOM + consumer matrix | Unbounded fuzz/soak runs, full historical compiler/OS matrices, noisy wall-clock microbenchmarks | **`pre-release`:** replace exports in place (keeping promised compatibility) · **`released`:** semver public API/ABI compatibility & deprecation checks |
| **2. CLI / DevTool / Local Agent Tool** *(Modified Pyramid / Tight Diamond; `unit`, `rust-nextest` / `ts-build`)* | **`edit`:** flag/parser/planner unit · **`pre-push`:** real binary in isolated `tmpdir` checking exit codes, stdout/stderr, JSON schemas · **`PR`:** PTY/signal (`SIGTERM`/`-pgid`)/`pipefail` contracts, cross-OS matrix | **`nightly`:** packaging/completion/upgrade installs, large-repo fixtures, mutation · **`release`:** signed binaries/checksums & clean-host install smoke | Live remote registry installs, unguarded interactive TTY prompts, unseeded wall-clock perf gates | **`pre-release`:** change flags/config directly (keeping promised compatibility) · **`released`:** preserve CLI flags, exit codes, JSON schemas, env vars, and config files |
| **3. Backend API / Microservice + DB** *(Honeycomb; `unit`, `pg-integration`)* | **`edit`:** domain unit + static/migration checks · **`pre-push`:** real disposable DB/broker integration (RLS, concurrency, transactional outbox) + `1+N` `counted-work` probes · **`PR`:** CDCT/BDCT contracts, full DB/API suite (`--drain-ms >= 2000`), `floor-guard` | **`nightly`:** 6-input plan/restore/backup drills, open-loop overload/metastability load, soak · **`release`:** signed image + rollback/restore receipt | Live shared staging E2E, full-volume load/soak, unseeded chaos drills, solitary ORM mocks replacing real SQL/RLS | **`pre-release`:** owner-confirmed disposable-DB reset/reseed with valid migration chain · **`released`:** Expand–Contract `N-1` schema/API compat & forward-only migrations |
| **4. Full-Stack Web SaaS** *(Trophy + Honeycomb; `unit`, `ts-build`, `browser-unit`, `pg-integration`, `e2e-browser`)* | **`edit`:** types/lint + pure unit · **`pre-push`:** real-browser component tests (fail-closed wire ledger) + real-DB API/RLS + bundle-byte ceiling · **`PR`:** prod-build critical E2E (`retries: 0`, `workers <= 2`/backend), a11y/reflow/CLS, optional paired Lightpanda smoke | **`nightly`:** cross-browser matrix, containerized VRT baselines, INP/memory-leak audits (keep `exploratory-qa` separate; graduate bugs to `V0`) · **`release`:** prod-bundle + rollback smoke | Multi-browser VRT matrices, uncontainerized screenshots, retry-masked E2E (`retries > 0`), live third-party SaaS calls, exploratory charters | **`pre-release`:** update UI/API/sessions in lockstep (preserving promised compatibility) · **`released`:** frontend-to-API version skew tolerance, session/cookie compat, `N-1` DB Expand–Contract |
| **5. Mobile & Desktop Native App** *(Asymmetric Pyramid / Diamond; `unit`, `ios-sim`)* | **`edit`:** fast host-side domain/ViewModel unit (zero simulator boot) · **`pre-push`:** host unit + local-store/migration unit · **`PR`:** 1 pinned simulator/emulator or desktop WebDriver smoke for offline-eviction & ANR-free critical flow | **`nightly`:** real device farm/hardware matrix, frame-time/jank, RSS memory, thermal & energy profiles · **`release`:** signed/notarized build + install/upgrade smoke | Full device-farm matrices, multi-emulator UI suites (`25.46%` Android flake), real-hardware thermal/energy/frame gates | **`pre-release`:** dev local-store reset ONLY on owner-confirmed disposable data (preserve promised data compatibility) · **`released`:** mandatory **`N-1` in-place local-storage/draft upgrade** (store pauses are not rollbacks) |
| **6. Data Pipeline / Streaming / Event-Driven** *(Diamond; `unit`, `pg-integration` / `rust-nextest`)* | **`edit`:** static SQL/transform lint + pure UDF/operator unit · **`pre-push`:** transitive schema-registry compat (`v1 -> v3`) + small sealed-fixture crash/offset/watermark/bitemporal/multiset integration · **`PR`:** full sealed-fixture pipeline & idempotent replay | **`nightly`:** staging data-quality assertions, shadow-backfill parity diffs, skew soak · **`release`:** schema-registry lock, keyed ledger reconciliation, reprocessing drill | Production-volume backfills, live warehouse/cluster scans, wall-clock streaming nondeterminism | **`pre-release`:** recreate topics/tables in place ONLY on owner-confirmed disposable data (preserve promised schema contracts) · **`released`:** `BACKWARD_TRANSITIVE` / `FULL_TRANSITIVE` schemas & keyed ledger reconciliation |
| **7. LLM / RAG / Agentic App** *(Two-layer `V0`/`V1` split; `unit`, `pg-integration`)* | **`edit`:** prompt/schema/tool-router unit · **`pre-push`:** USD-0 offline deterministic cassette/WARC replay, tenant ACL & dual-clock citation checks · **`PR`:** USD-0 offline `O ∧ R ∧ P` (Outcome ∧ Reply/Safety ∧ Prerequisites & Bounds) replay + tool contract tests (`retries: 0`) | **`nightly` / prompt-change:** isolated-wallet live paired `pass^k`/`pass@k` + selector evals, sealed holdout, severe-event upper bound · **`release`:** holdout & cost/safety sign-off | Live billed LLM calls, unseeded stochastic graders, small-`n` anecdotal checks, unisolated wallets | **`pre-release`:** rebuild prompts/tool schemas/indexes in place ONLY on owner-confirmed disposable stores (preserve promised contracts) · **`released`:** preserve tool/JSON contracts, index compat & sealed-holdout non-inferiority |

- **Companion harness mechanics:** Size `--workers-for` profiles, preflight, and teardown via [adaptive-workers-and-teardown.md](adaptive-workers-and-teardown.md), wire 2-stage resume and LPT shards via [adaptive-execution-and-resume.md](adaptive-execution-and-resume.md), isolate disposable DBs via [db-isolation-teardown.md](db-isolation-teardown.md), configure fail-closed wire ledgers and Lightpanda pilots via [real-browser-harnesses.md](real-browser-harnesses.md), wire USD-0 cassettes/DST via [replay-dst-harnesses.md](replay-dst-harnesses.md), bound `1+N` queries and open-loop load via [counted-work-and-load.md](counted-work-and-load.md), and enforce `retries: 0` / ratchets via [flakiness-and-ratchets.md](flakiness-and-ratchets.md).
- **Agent Skills boundary:** Formal behavioral evaluation and offline Docker Gate 1 scanning of Agent Skills (`SKILL.md` bundles) live strictly externally in the dedicated `Jbmanllr/llm-eval` repository — never bundle `evals/` or holdout manifests inside a skill directory (follow `author-skill`'s `references/llm-eval-handoff.md`).

## 3. Declarative `.gate-plan.json` Blueprint, Monorepo DAG Boundary & Router Self-Test

`<skill-dir>/scripts/gate-resume.mjs` (dispatched by `<skill-dir>/scripts/harness-gate.mjs --plan`) enforces a strictly **declarative** `.gate-plan.json` routing contract — **zero shell commands in JSON**, strict schema validation (**`exit 2`** on unknown top-level keys, empty `tiers: {}`, invalid types, or uncompilable regexes), and fail-open escalation on any uncertainty:

- **`baseRef`** *(optional string)*: Default git ref when `--base` is omitted (e.g., `"origin/main"`).
- **`docsPatterns`** *(optional string[])*: Strictly **additive** positive passive-doc regexes (unioned with `isDocsPath()`'s built-in passive-doc defaults, never replacing them), and **always** filtered by the built-in security/executable deny-list (`TESTING.md`, `AGENTS.md`, `CLAUDE.md`, `SKILL.md`, `requirements*.txt`, `constraints*.txt`, `CMakeLists.txt`, code/config extensions, and `test/`/`tests/`/`fixture/`/`fixtures/`/`__fixtures__/`/`testdata/` — custom `docsPatterns` can never override the deny-list).
- **`globalEscalation`** *(optional string[])*: Regexes for global build, lockfile, CI, container, or harness paths that unconditionally select **all** tiers.
- **`tiers`** *(non-empty object: `<tierName>` -> non-empty string[] regexes; empty `tiers: {}` exits `2`)*: Maps changed repo-relative POSIX paths to coarse CI/gate tier names.
- **Mixed-PR and rename invariants:** Passive `isDocsPath()` files are **ignored during `hasUnmatched` checks on mixed PRs** (so code + passive-doc edits run only the matching code tiers rather than escalating to everything), while any unmatched non-doc file still fails open to all tiers. Git diff runs with **`--no-renames`** so moving a file preserves **both** source and destination paths and never drops the source directory's tier.

### Full-Stack Web SaaS `.gate-plan.json` Blueprint

```json
{
  "baseRef": "origin/main",
  "docsPatterns": ["^docs/.*\\.(?:md|rst|adoc)$"],
  "globalEscalation": [
    "^(?:package\\.json|pnpm-lock\\.yaml|package-lock\\.json|tsconfig.*\\.json|turbo\\.json)$",
    "^(?:\\.github/workflows/|docker-compose|Dockerfile|vitest\\.config|playwright\\.config|\\.gate-plan\\.json)"
  ],
  "tiers": {
    "unit": ["^packages/core/", "^apps/web/src/(?:lib|utils)/"],
    "browser-component": ["^packages/core/", "^packages/ui/", "^apps/web/src/components/"],
    "api-db": ["^packages/core/", "^packages/db/", "^apps/api/", "^db/migrations/"],
    "e2e-critical": [
      "^packages/core/",
      "^packages/ui/",
      "^packages/db/",
      "^apps/web/src/(?:app|routes)/",
      "^apps/api/src/routes/",
      "^e2e/"
    ]
  }
}
```

- **Shared-package fan-out invariant:** A shared workspace package (such as `packages/core/`, `packages/ui/`, or `packages/db/`) MUST either appear in every reverse-dependent consumer tier's regex list or be listed in `globalEscalation` (when all tiers consume it). Mapping `packages/core/` only to `"unit"` silently skips downstream `browser-component`, `api-db`, and `e2e-critical` verification whenever a shared helper breaks its consumers.

On untrusted PRs, pin `.gate-plan.json` from the trusted target branch with `--config-ref origin/<base>` so PR `HEAD` cannot weaken routing:

```bash
node <skill-dir>/scripts/harness-gate.mjs --repo <target-repo> --plan --base origin/main --config-ref origin/main --cmd "npm test" --resume --state-file .scratch/gate-state.json --stamp-dir .scratch/stamps --format json
```

### Monorepo Boundary Rule

| Suite / Repo Size | Selection Layer | Rationale |
| --- | --- | --- |
| Total suite `< 5 s` | **`RetestAll`** (no `.gate-plan.json`) | Diff/selection setup costs more than running every test and risks scope escapes. |
| Single-app (`5 s – 10 min`) | **`.gate-plan.json`** (`harness-gate.mjs --plan`) | Coarse fail-open tier routing + positive docs fast-path with zero DAG toolchain overhead. |
| Multi-package monorepo | **Workspace DAG tool** (package graph) + **`.gate-plan.json`** (coarse CI tier startup & `globalEscalation`) | Package DAGs resolve code imports; `.gate-plan.json` catches the **`7.5%`** of CI commits touching non-source files *(Shi et al., ISSRE '19)* and gates expensive DB/browser tier startup. |

### Mandatory `< 1 s` `edit`-Tier Router Self-Test (When Adopting `.gate-plan.json`)

This router self-test applies **only to repositories that adopt `.gate-plan.json`** (a sub-5s `RetestAll` repository has no router config and verifies its single required test command directly). When `.gate-plan.json` is present, add a permanent `< 1 s` unit test in the `edit` tier exercising the config against six invariants:

| Assertion Case | Synthetic Changed Path(s) | Expected `docsOnly` | Expected `selectedTiers` |
| --- | --- | --- | --- |
| **1. Passive doc** | `docs/guide.md` | `true` | `[]` (heavy tiers skipped; docs/link checks only) |
| **2. Denied doc / manifest** | `TESTING.md`, `AGENTS.md`, or `requirements.txt` | `false` | All tiers (never fast-pathed as passive docs) |
| **3. `globalEscalation` hit** | `pnpm-lock.yaml`, `.github/workflows/ci.yml`, or `.gate-plan.json` | `false` | All tiers |
| **4. Scoped code + passive doc** | `apps/web/src/components/Card.tsx` + `docs/guide.md` | `false` | Minimal subset (`["browser-component"]`; passive doc ignored by `hasUnmatched`) |
| **5. Rename out of sensitive dir** | `git mv apps/api/src/helper.ts apps/web/src/lib/helper.ts` (`--no-renames`) | `false` | `["unit", "api-db"]` (both source and destination tiers retained) |
| **6. Shared-package fan-out** | `packages/core/src/pricing.ts` | `false` | `["unit", "browser-component", "api-db", "e2e-critical"]` (every reverse-dependent consumer tier selected) |

- **Pin every historical scope escape:** Whenever a nightly or release backstop catches a defect missed by PR routing, add that exact changed-path scenario as a permanent regression assertion in this self-test before adjusting `.gate-plan.json`.

## 4. Cross-Skill Ownership Pointers

- **`spec-tdd`:** Test oracles, double taxonomy, PBT/fuzz, concurrency/ABI/RLS specs, and LLM app eval metrics (`spec-tdd`'s `references/pack-a-oracles-and-doubles.md`, its `references/contracts-concurrency-abi.md`, and its `references/app-llm-evals.md`).
- **`stack-*` packs:** Language- and framework-specific runner flags, linters, sanitizers, ABI, migration, a11y, and bundle-size tools (see [SKILL.md](../SKILL.md) Step 3).
- **`ops-readiness`:** Production overload/metastability drills, SLO gates, and RTO/RPO restore verification (`ops-readiness`'s `references/overload-and-metastability.md` and its `references/iac-rollback-and-restore.md`).
- **`exploratory-qa`:** Charter-driven discovery outside PR CI, graduating confirmed defects into `V0` regressions (`exploratory-qa`'s `references/agentic-protocol-and-graduation.md`).
- **`proof-pruning`:** Deletion preservation (`Law T4`), diff mutation auditing, and test-only seam removal (`proof-pruning`'s `references/diff-mutation-audit.md`).
- **`author-skill`:** Formal multi-arm behavioral evaluation and offline Docker Gate 1 scanning for Agent Skills (`author-skill`'s `references/llm-eval-handoff.md`).

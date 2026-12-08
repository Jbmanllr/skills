# Two-Stage Resume, Three-Regime Fail-Fast, Cache L1–L4, Stamps, and LPT Sharding

Use this reference when configuring 2-stage post-fix resumption, 3-regime fail-fast, Cache L1–L4 poisoning defenses, composite proof stamps, or LPT duration sharding with suite-qualified JUnit completeness. For adaptive CPU/RAM/cgroup worker sizing (`gate-probe.mjs`), `--preflight`, atomic `--heavy-slot` admission, and POSIX `-pgid`/Windows teardown, see [adaptive-workers-and-teardown.md](adaptive-workers-and-teardown.md).

Mechanics live across two zero-dependency Node 22 sibling CLIs (zero `.sh` wrappers):

- [scripts/gate-resume.mjs](../scripts/gate-resume.mjs) — Stage 1 failed-first resume commands, LPT duration sharding, EWMA duration updates, and regime policy (`--resume-plan`, `--lpt-plan`, `--regime`, `--no-resume`).
- [scripts/harness-gate.mjs](../scripts/harness-gate.mjs) — gated command execution, fail-open `--plan --resume` (and explicit `--no-resume` override), and composite-keyed `--stamp-dir` (also dispatches probe and resume flags).

## 1. Two-Stage Post-Fix Resumption

Bare `HEAD^{tree}` stamps invalidate on every code edit, while blind `--from <step>` risks false greens. Persist `.gate-state.json` under `<git-common-dir>/gate-state/<repo-hash>.json` (or `--state-file`), storing `schemaVersion: 1`, `hostFingerprint`, `lastTreeOid`, `updatedAt`, `ttlSeconds` (`86400`, overridden by `--stamp-ttl-sec`), `failedTests`, and `steps`. Pass `--no-resume` on either `harness-gate.mjs` or `gate-resume.mjs` as the explicit override disabling Stage 1/2 resume and proof-stamp reuse (for example, on full untargeted backstop or release runs).

- **Host-local ownership-checked atomic state locking (not distributed fencing):** Wrap every read-modify-write cycle on `.gate-state.json` in a cross-OS atomic lock (lockdir or `O_EXCL` lockfile). Never reclaim a lock purely by age while `owner.pid` is positively alive on the same host; verify the host-local lock ownership token before flushing (`fsync`) and executing atomic `rename` so concurrent local worktrees or sibling steps do not lose updates. Treat this accurately as **host-local ownership-checked atomic state locking** — it does **not** provide distributed storage-side fencing across shared network filesystems (NFS/SMB).

```bash
node <skill-dir>/scripts/harness-gate.mjs --repo <target-repo> --plan --base main --resume --cmd "npm test" --step-id unit --declared-env NODE_ENV,TZ --state-file .scratch/gate-state.json --stamp-dir .scratch/stamps --format json
node <skill-dir>/scripts/gate-resume.mjs --repo <target-repo> --resume-plan --state-file .scratch/gate-state.json --cmd "npm test" --step-id unit --declared-env NODE_ENV,TZ --min-tests 1 --regime local --format json
```

### Stage 1 — Failed-First Verification (`2–15 s` Local Proof; Never a Merge Proof Alone)

When `failedTests` is non-empty, `node <skill-dir>/scripts/gate-resume.mjs --repo <target-repo> --resume-plan --state-file <path> --regime local` (or `<skill-dir>/scripts/harness-gate.mjs --repo <target-repo> --plan --resume`) targets only failed test IDs under Regime 2 fail-fast. When a subsequent re-run fails without producing a fresh JUnit report (for example, a compile or syntax error), preserve prior `failedTests` for that `stepId` so Stage 1 does not lose failure targeting.

| Runner | Stage 1 Safe Command | Gotcha Prevented |
| --- | --- | --- |
| **Vitest** | `5.1+` + cache: `vitest run --last-failed --bail=1`; `< 5.1` or missing cache: `vitest run <files> -t "<escaped>" --bail=1` | `--last-failed` requires `5.1+`; regex-escape `-t`. |
| **Playwright** | `--last-failed --max-failures=1` ONLY after asserting non-empty `--last-failed-file` AND matching project/run metadata (`--playwright-project <name>`); else `playwright test <files> --grep "<escaped>" -x` | Empty/missing `.last-run.json` silently runs the full suite; shared `outputDir` or mismatched project metadata collides without project-bound `--last-failed-file` and `--playwright-project`. |
| **Jest** | Drive from `.gate-state.json`: `jest <files> -t "<escaped>" --bail=1` | In Jest 30 non-watch CLI, `--onlyFailures` selects **`0` tests** without failure history (or with `--no-cache`), whereas watch mode can fall back to the full test list. |
| **`cargo-nextest`** | Default Stage 1 to JUnit `-E 'binary_id(=<bin>) & test(=<name>)' --fail-fast` (batched under `ARG_MAX`) | `-R latest` also runs cancelled/unrun and new tests and exits **`5` (`RERUN_TESTS_OUTSTANDING`)** when selected rerun tests pass while previously failing/unrun tests remain — never treat exit `5` as "no rerun record" or pass; finish remaining tests or reserve `-R latest` for Stage 2 with explicit exit `5` handling. |
| **`pytest`** | `pytest <nodeid...> -x` or `pytest --lf --lfnf=none -x` (widen on exit `5`) | `--lfnf=none` stops an empty `.pytest_cache` from silently running the full suite; **exit `5` (`NO_TESTS_COLLECTED`) MUST widen** to affected files or Stage 2 scope (never pass green with `0` executed tests). |
| **Go (`go test`)** | Parse `go test -json` terminal `(Package, Test)` failures; run `go test -json -count=1 -failfast ./pkg -run '^<RE2-escapedTop>$/^<RE2-escapedSub>$'` (group with `\|` ONLY for slash-free top-level tests) | Emitting `-json` preserves structured gate parsing; `go test` splits `-run` on `/` and compiles each segment as RE2 (unescaped metacharacters or `^(TestA/sub\|TestB)$` mis-match or fail); `-count=1` bypasses `GOCACHE`. |
| **CTest (`ctest`)** | `ctest --rerun-failed --output-on-failure --stop-on-failure` | Requires a fresh `Testing/Temporary/LastTestsFailed.log` from the prior run; verify `executedTests >= 1` (via `ctest` parser or fresh `--junit-file`) and widen to Stage 2 if zero tests run. |
| **`xcodebuild`** | `test-without-building -only-testing:"Target/Class/Method"` (fall back to enclosing `Target/Suite` for parameterized Swift `@Test` args) | Misspelled filters exit `0` with `0` tests; assert `executed >= len(failedIds)`. |

### Stage 2 — Unified Proof Identity, Working-Tree `inputDigest`, and Stamp Safety

- **Length-prefixed working-tree byte hashing:** Compute `inputDigest` via SHA-256 with length-prefixed relative paths and file byte payloads (`<pathLen>:<relPath>\0<byteLen>:<bytes>`) over actual **working-tree file bytes** (NOT Git `blob_oid`, which misses untracked fixtures, generated code, and gitignored `.env*`). Include gitignored `.env*` files AND all dependency lockfiles (`Cargo.lock`, `yarn.lock`, `uv.lock`, `Gemfile.lock`, `poetry.lock`, `composer.lock`, `package-lock.json`, `pnpm-lock.yaml`, etc.); exclude ONLY gate-owned lock/temp artifacts (`.gate-state.json*`, `harness-gate-slot-*.lock*`, `*.tmp`, `*.lock.reclaim*`). Fold `gateId/tier`, `canonicalArgv`, `hostFingerprint`, step `inputs`, declared env vars, schema/quarantine hashes, and global invalidation files (manifests, runner/build configs, `docker-compose*`, `Dockerfile*`, browser revisions).
- **Declared env & `coveragePolicy`-bound proof stamps and Stage 2 state:** Pass `--declared-env <KEY1,KEY2>` so sorted `KEY=VALUE` pairs fold into the proof key (`declaredEnvDigest`), and fold active **`coveragePolicy`** (`--coverage-metric line|branch`, `--baseline-coverage`, `--max-drop-pp`, defaulting to `0.5` pp unless `--freshbrew` / `--max-drop-pp 2.5` is set) into both `--stamp-dir` proof stamps and `.gate-state.json` Stage 2 entries so tightening coverage policy never reuses an older looser stamp. Reject stale `--coverage-file` and `--junit-file` receipts not updated during the current run.
- **Fail-open default:** Single-package repos or steps without an explicit workspace DAG or `inputs` hash the full working-tree digest.
- **Pre/post clean-tree & digest TOCTOU guard:** Before spawning `--cmd`, positively verify `git status` clean tree (`ok === true`) and capture pre-run `treeHash` + `inputDigest`. After `--cmd` exits, re-verify clean tree (`ok === true`) AND confirm `postTreeHash === preTreeHash` and `postInputDigest === preInputDigest`. Withhold stamp and Stage 2 pass publication on any drift (`in_flight_tree_drift`) or failed git inspection (`git_status_failed`).
- **Newer-failure stamp supersession:** When a run fails (`!ok`) with `--stamp-dir` active, atomically overwrite the proof key's stamp with a failure record (`outcome: "fail"`), invalidating any earlier pass stamp (`superseded_by_failure`) until a new clean green run succeeds.
- **Playwright `flaky` retry provenance:** Any Playwright run reporting `flaky > 0` (JSON or text epilogue) propagates `retried: true`, blocking proof-stamp minting and Stage 2 cache reuse.
- **Narrowing env rejection in execution mode:** `NARROWING_ENV_VARS` (`PYTEST_ADDOPTS`, `VITEST_TEST_NAME_PATTERN`, `PLAYWRIGHT_GREP`, `NEXTEST_FILTER`, `JEST_TEST_NAME_PATTERN`) are rejected not only in `--preflight` but also during `--cmd` execution (`exit 75`, `narrowing_env_active`) unless `--allow-narrowed-env` is passed — and runs with `--allow-narrowed-env` NEVER mint proof stamps or Stage 2 passes.
- **Composite proof-reuse key & predicates (reuse a Stage 2 record or `--stamp-dir` stamp iff ALL hold):**
  1. Key equality on **`gateId/tier`**, **`inputDigest`** (incl. gitignored `.env*` & dependency locks), **`declaredEnvDigest`**, **`coveragePolicy`**, **`canonicalArgv`**, **`parser`**, **`minTests`**, and **`hostFingerprint`**.
  2. **`ok === true`** (`status === "pass"`, `outcome !== "fail"`, and `exitCode === 0`).
  3. **Retry-Exclusion Invariant:** **`retried === false`** (including Playwright `flaky === 0`).
  4. **Structured proof floor:** **`parser !== "none"`** and **`executedTests >= minTests`**.
  5. **Freshness & determinism:** **`ttl`** (`age <= --stamp-ttl-sec`, default `86400`, enforced in both persistence and reuse checks) and `stochastic === false` (ban cross-commit reuse for perf, soak, fuzz, proptest, or release tiers).
- Dirty working trees may run Stage 1 locally but never stamp clean merge proofs.

## 2. Three-Regime Fail-Fast

In `<skill-dir>/scripts/harness-gate.mjs` and `<skill-dir>/scripts/gate-resume.mjs`, `--regime` emits a **post-run circuit-breaker decision (`failFast.mode: "post_run_advisory"`)** for an external orchestrator (CI workflow or multi-step runner) to stop subsequent steps. For live mid-run stops inside a single test process, pair `--regime` with the runner's native bail flags (`--bail=1`, `-x`, `--fail-fast`, `-failfast`, `--stop-on-failure`, `--max-failures`).

1. **Regime 1 — Preflight (`< 3 s`, `exit 75` `EX_TEMPFAIL`):** Run `gate-probe.mjs --preflight` before compile or browser boot (full disk, pressure, FD, hook, and `NARROWING_ENV_VARS` mechanics in [adaptive-workers-and-teardown.md](adaptive-workers-and-teardown.md)). Never publish a red commit status on `exit 75`.
2. **Regime 2 — Local Inner-Loop & Stage 1 (`--regime local`):** Stop on the first failing test via native bail flags (`--bail=1`, `-x`, `--fail-fast`, `-failfast`, `--stop-on-failure`, `--continue=never`). Exception: single-pass static typecheckers and static linters emit all errors in one pass.
3. **Regime 3 — PR / Pre-Merge CI (`--regime ci`):** Enforce inter-tier stop (fast static tier green before heavy tiers), collect full diagnostics inside fast tiers, and trip the heavy-tier circuit breaker (`post_run_advisory`) at `> 15` failures (`--max-failures`), `>= 3` failing packages (`--max-failed-pkgs`), or infra exits (`75`/`137`) while **preserving green step records** for Stage 2 resume.

## 3. Safe Cache L1–L4 and Six Poisoning Defenses

*(Cache layers `Cache L1`–`Cache L4` govern test/build artifact reuse and are distinct from software architecture layers `L1`–`L4`.)*

| Cache Layer | Cached Artifact | Key Inputs & Storage Policy |
| --- | --- | --- |
| **Cache L1 (Step/Pkg)** | Green verdict + JUnit/CTRF (`<skill-dir>/scripts/harness-gate.mjs`, Turbo, `GOCACHE`) | Unified composite key (`gateId/tier`, `inputDigest`, `declaredEnvDigest`, `coveragePolicy`, `canonicalArgv`, `parser`, `minTests`, `hostFingerprint`) in `<git-common-dir>/gate-state/` (`24–48 h` TTL); configure root `turbo.json` with **`futureFlags.affectedUsingTaskInputs: true`** (never top-level `affectedUsingTaskInputs: true`); bypass via `TURBO_FORCE=true`, `-count=1`, or `--no-resume` on release. |
| **Cache L2 (Build)** | `.next/**` (excl. `.next/cache`), `target/`/`sccache`, `DerivedData` | Source closure + compiler/SDK + lockfile + build flags; lock or isolate `DerivedData` per worktree. |
| **Cache L3 (DB Templates)** | Pre-migrated `template_<hash>` DBs | Delegate all `tmpfs`/`template_*` and teardown mechanics exclusively to [db-isolation-teardown.md](db-isolation-teardown.md). |
| **Cache L4 (Tool Binaries)** | `PLAYWRIGHT_BROWSERS_PATH`, persistent simulators, container images | Lockfile version / runtime ID in host-global read-only store; never re-download browsers per worktree. |

**Six cache-poisoning defenses:**
1. Enforce strict env mode (`envMode: "strict"`), reject `NARROWING_ENV_VARS` in both preflight and execution modes, declare behavior-changing env vars via `--declared-env`, and remember **`passThroughEnv` is unhashed** (never place behavior-changing flags or test filters in `passThroughEnv`).
2. Hash `.sql`, `.json`, `.env*` (including gitignored `.env*`), dependency `.lock` files, `.snap`, and `migrations/` into `inputs` or fail open.
3. Enforce the **Retry-Exclusion Invariant** (`retried === false`, including Playwright `flaky === 0`; see [flakiness-and-ratchets.md](flakiness-and-ratchets.md) for retry/quarantine math).
4. Include immediate upstream `artifactDigest` to prevent Frankenbuilds, and remember **`SOURCE_DATE_EPOCH` normalizes timestamps only** (it does not eliminate non-deterministic file ordering, embedded absolute paths, or runtime randomness).
5. Ban cross-commit caching for stochastic/release tiers.
6. Keep remote caches read-only on laptops and PRs (writes from hermetic CI builders only), and remember **read-only remote caches can still expose read data** to PR readers (never write secrets, credentials, or private fixtures into cached outputs).

## 4. LPT Duration Sharding and Suite-Qualified JUnit Completeness

```bash
node <skill-dir>/scripts/gate-resume.mjs --repo <target-repo> --lpt-plan --shards 4 --tests-file tests.txt --durations-file dur.json --boot-sec 12 --format json
node <skill-dir>/scripts/gate-resume.mjs --repo <target-repo> --tests-file tests.txt --shard-junits s1.xml,s2.xml --shard-exit-codes 0,0 --format json
```

- **Candidate-schedule LPT & break-even gate (`--lpt-plan`):** Cap candidate shard counts by `bootCap = floor(total / (2 * bootSec))` when `bootSec > 0` (falling back to `1` when `total < 2 * bootSec`) and by `min(requestedShards, unitCount)`. For each candidate `k` in `1..min(requestedShards, bootCap, unitCount)`, assign units descending by estimated duration (unknowns default to `p75` of known durations, `1.0 s` when empty) onto the lowest-load shard and select the smallest `k` minimizing **`makespan(k) + bootSec`** — preserving monotonicity in `requestedShards` without degrading schedules where adding a shard genuinely reduces makespan.
- **Stale-key pruning & clamped EWMA (`--update-durations`):** On full runs, intersect duration keys with the active listing so deleted/renamed keys never linger; on partial runs, prune after `>= 3` missed full runs. Update **only on green (`exit == 0`), zero-failed-testcase JUnit, non-stalled, non-critical runs** via `d_new = 0.3 * clamp(d_obs, 0.25 * d_old, 3.0 * d_old) + 0.7 * d_old`.
- **Shard completeness & suite-qualified JUnit IDs (`--shard-junits <csv>` + `--shard-exit-codes <csv>`):** Pass `--shard-exit-codes <csv>` length-matched to `--shard-junits` (all `0` required for `ok: true`; any non-zero shard exit code fails with `exit 1`). Validate structural JUnit completeness (rejecting truncated XML missing closing `</testsuite>`, `</testsuites>`, or `</testcase>` into `unreadableFiles`/`truncatedFiles`), reject ANY failed or errored testcase (`failedIds.length > 0` -> `exit 1`), and verify exact canonical **suite-qualified `(suite, test)` JUnit IDs** with zero missing, duplicated, or unexpected tuples. Never accept a bare test-name set union, which collides across suites and masks mid-run shard crashes.
- For `--heavy-slot` admission and POSIX `-pgid`/Windows tree teardown when executing shards or DB profiles, see [adaptive-workers-and-teardown.md](adaptive-workers-and-teardown.md).

## 5. Anti-Overengineering Guardrails

- **No custom AST/bytecode RTS graph:** Method-level RTS costs `2.8x–7x` `RetestAll` and misses reflection; delegate to native runner graphs and Level 2 fail-open scope ([tiered-ci-and-economics.md](tiered-ci-and-economics.md)).
- **No ML predictive test selection:** Requires huge commit volume, continuous retraining, and post-submit bisection; use fail-open package scope + Cache L1 + periodic full backstops.
- **No custom remote-cache / REAPI v2 cluster:** Remote caches hurt short builds; rely on Turborepo/Bazel/`sccache`/CI caches only on long builds.
- **No merge-gate same-process retries, cross-commit stochastic caching, or skill evals in gate scripts:** Keep `retries = 0` on gates, ban cross-commit stochastic/release reuse, and route skill behavioral evals exclusively via `author-skill`'s `references/llm-eval-handoff.md` (if installed; else hand off to the external eval repo).

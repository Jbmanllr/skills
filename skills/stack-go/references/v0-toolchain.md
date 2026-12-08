# Go `V0` Deterministic Toolchain & Gate Contracts

Invoke only tools configured in the **authoritative target repository's base branch tip** `go.mod`, `go.work`, `.golangci.yml`, or CI workflows (on fork clones, `origin` may point to the contributor's fork rather than the target repo — verify target repo identity + base branch tip + OID; use `merge-base` strictly for diff comparison; cite the local base ref on trusted remote-free branches; mark policy unverified on untrusted PRs if the authoritative base tip is unavailable). Read candidate `go.mod`/`go.work` diffs as plain data so newly added or moved nested modules are not missed, and run patterns per affected module (root `./...` silently skips nested modules outside the active module set, and `go.work`-only roots reject `./...`; Go `1.25+` supports `go vet work`/`go test work` for workspace members while still skipping unincluded nested modules).

**Untrusted-PR Isolation (applies to `go`/`go/packages` static tools & Go `1.24+` `go tool`!):** `go vet`, `go fix`, `go tool`, `golangci-lint`, `govulncheck`, `apidiff`, and `deadcode` invoke `cmd/go`/`go/packages` (and `go tool` compiles/executes candidate `tool` directives!), which can trigger remote toolchain downloads (`GOTOOLCHAIN`), `#cgo`/`pkg-config` external execution, or candidate `.golangci.yml` suppression/plugin loading. On untrusted PRs, consume isolated CI receipts or run static `V0` tools inside a disposable no-secret sandbox with **`GOTOOLCHAIN=local GOPROXY=off CGO_ENABLED=0`** and base-pinned **`-c <base-.golangci.yml>`** from the authoritative base tip (noting `CGO_ENABLED=0` excludes `import "C"` files — verify shipped `cgo` variants via isolated deployment-matching CI receipts, else mark native checks `UNVERIFIED_RUNTIME`).

## 1. Stdlib Tier A Analyzers & Module Integrity

Distinguish (1) **selected Go toolchain & linked runtime** (`go version`, governing `go fix -diff` and runtime profiles like `pprof.Lookup("goroutineleak")` on Go `1.27+`), (2) **`go.mod` / per-file language version** (language semantics), and (3) **minimum supported stdlib API** (validated against the declared minimum and build tags):

| Gate | Command Pattern | Verified Contract & Critical Traps |
| :--- | :--- | :--- |
| **`go vet`** | `go vet ./...` (per affected module) | High-precision stdlib correctness analyzers (`printf`, `structtag`, `copylocks`, `testinggoroutine`, **`waitgroup` & `hostport` (Go `1.25+`)**, `slog`, and `stdversion`; require a concrete code witness per finding). Since Go `1.27`, `go test` runs `stdversion` automatically, but its automatic vet subset still omits `copylocks`, `structtag`, `testinggoroutine`, `lostcancel`, and `waitgroup` — keep explicit `go vet ./...` mandatory and pair with `golangci-lint`. |
| **`go fix` (`modernize`)** | `go fix -diff ./...` (**Go `1.26+` toolchains ONLY**) | Native `go/analysis` modernizer bounded by `go.mod`, skipping generated files. **Version gate:** Go `1.24`–`1.25` toolchains **reject `-diff`** (omit below `1.26`). On Go **`1.26.0`–`1.26.2`**, `go fix -diff ./...` prints a patch and still **exits `0`** (CI MUST check for non-empty diff output!); non-zero exit arrived in **`1.26.3+`** / `1.27+`. Note Go `1.27` renamed `go fix`'s `waitgroup` analyzer to **`waitgroupgo`** and removed `fmtappendf`. Iterate to a fixed point locally. |
| **Module integrity (`go mod`)** | `go mod verify` and `go mod tidy -diff` (Go `1.23+`) | Keep these predicates distinct: `go mod verify` compares locally cached module zips/extracted trees against hashes recorded when downloaded (does not check uncached modules against `go.sum` and can record missing metadata sums); `go mod tidy -diff` catches `go.mod`/`go.sum` drift with non-zero exit without modifying tracked files (use an isolated checkout if strict read-only provenance is required). |

## 2. Meta-Linter Orchestration (`golangci-lint` v2)

- **v2 Schema Requirement:** `golangci-lint` v2 requires `version: "2"` at the top of `.golangci.yml` (`GPL-3.0-only`). Always verify config edits with `golangci-lint config verify`.
- **Diff-scoped PR execution:** Always pass the `run` subcommand and pin `-c <base-.golangci.yml>` from the authoritative base tip on untrusted PRs: **`golangci-lint run -c <base-.golangci.yml> --new-from-rev=<verified-merge-base-sha>`** (prefer `--new-from-rev=<sha>` over `--new-from-merge-base=<branch>` on detached-HEAD or shallow CI checkouts where bare branch names fail; never hardcode `origin/main`!). Run a full relevant package pass whenever cross-package contracts change so findings on unchanged caller lines are not hidden.
- **Curated high-signal linter set — NEVER enable `default: all`:**
  - `staticcheck` (`SA*` correctness),
  - `errcheck` (`check-type-assertions: true`; blind spot: empty `if err != nil {}` still passes),
  - **`errorlint`** (catches direct `==` on wrapped errors and non-`%w` error format traps),
  - **`rowserrcheck`** and **`sqlclosecheck`** (automate missing `rows.Err()` and unclosed `sql.Rows`/`Stmt` checks; still review every `rows.Scan()` error manually!),
  - `bodyclose` (unclosed `http.Response.Body`; inspect helpers transferring `*http.Response` ownership manually),
  - `exhaustive` (`default-signifies-exhaustive: false`),
  - `wrapcheck` (v2 hyphenated keys: `linters.settings.wrapcheck.ignore-package-globs`, `ignore-sigs`, `extra-ignore-sigs`),
  - `gosec` (scoped to actionable security rules),
  - **`nolintlint`** (`allow-unused: false`, `require-specific: true`, `require-explanation: true`).

## 3. Architecture Boundaries & Dead Code

- **Go `internal/` packages (Tier A):** Prefer Go toolchain-enforced `internal/` visibility and compile-time import-cycle prevention before adding external architecture linters.
- **`depguard`:** Configure allow/deny lists per file glob inside `golangci-lint` (separating production from `*_test.go`).
- **`go-arch-lint`:** Enforces layered/hexagonal matrices via `.go-arch-lint.yml`; fail CI on unmapped packages so new directories cannot bypass checks.
- **`deadcode`** (`golang.org/x/tools/cmd/deadcode`): Whole-program RTA from `main` packages. Terminates with `"no main packages"` on library-only repos; `-test` adds test roots only and never represents external downstream consumers. Scope deletions to observed roots/build tags (or mark inapplicable on libraries).

## 4. Call-Graph Security & Interprocedural Nil Analysis

- **`govulncheck`** (`golang.org/x/vuln/cmd/govulncheck`): Official VTA call-graph reachability scanner.
  - **Blind spots:** Source mode can **MISS** calls dispatched solely via **`reflect` or `unsafe`** (inspect module/package advisories against reflective/unsafe dispatch) while over-approximating interface/func-pointer calls. Scan every target `GOOS`/`GOARCH`/build-tag matrix.
  - **Structured-output exit-code trap:** `-format json`/`sarif`/`openvex` can **exit `0`** on called vulnerabilities — use default text exit codes for blocking OR explicitly parse called-symbol findings! Pass **`-db file:///abs/path/to/vulndb`** (3 slashes on POSIX) and record the pinned snapshot date for reproducible offline `V0` runs.
- **`nilaway`** (`uber-go/nilaway`, `Apache-2.0`): Interprocedural compile-time nil-dereference analyzer; scope to changed or critical packages first.

## 5. Contracts, Protobuf & SQL (`released` vs. `pre-release`)

Decouple API/wire compatibility promises from persisted-data disposability (ask about disposable data only when persisted state is modified/reset):

- **`pre-release` modules:** Skip `apidiff`/`buf breaking` only on surfaces with no compatibility promise (separate persisted-data retention from deployment-overlap zero-downtime DDL, confirming disposability only for proposed resets/drops); keep `sqlc compile` and `buf lint` active where configured.
- **`released` modules (select strictly by changed surface; report absent surfaces `N/A`):**
  - **`apidiff` (`golang.org/x/exp/cmd/apidiff`) — CRITICAL `-m`, `go.mod` CWD & EXIT-`0` TRAPS:**
    - `apidiff` takes package/module import paths or saved export files (NOT raw Git SHAs). **Header & exit-`0` trap:** default `apidiff` prints `Incompatible changes:`, whereas `-incompatible` prints breaking lines **without that header** — **both still exit `0`!** Never gate on exit code alone or grep for `Incompatible changes:` under `-incompatible`.
    - **Verified blocking workflow (run per changed module, including nested modules!):**
      1. `cd` into the exact directory containing the target module's `go.mod` (verify resolved module root and active `go.work` at both revisions so `apidiff` does not accidentally resolve a cached module or fail). From the trusted base checkout, export to a shared path outside the checkout: `apidiff -m -w /shared/base.api <module-path>` (omit `-m` throughout ONLY for single-package exports).
      2. From the candidate checkout (inside that same `go.mod` directory), preserve `-m` across both steps: **`apidiff -m -incompatible /shared/base.api <module-path>`** — OR export `cand.api` with `-m -w` and run **`apidiff -m -incompatible /shared/base.api cand.api`** (omitting `-m` on `-m -w` ZIP module archives crashes with `exit 1`!).
      3. Preserve non-zero tool errors **AND fail CI whenever incompatible stdout output is non-empty** unless explicitly approved/waived! Verify with an unchanged pair and a removed-export negative control. Note `apidiff` checks Go source/type breaks only (misses behavioral and JSON struct-tag wire breaks); intentional breaking changes on `v1+` Go modules require **Semantic Import Versioning (`/v2+`)** (while owner-approved `v0.x` breaks follow module major rules rather than `/v2`).
  - **`buf`:** Run `buf lint` and `buf breaking --against '.git#ref=<trusted-base-ref>'` using the actual target ref (never hardcode local `main`). Pick the breaking category intentionally (`WIRE`/`WIRE_JSON` vs `FILE`/`PACKAGE`). **Canonicalization warning:** `proto.MarshalOptions{Deterministic: true}` is **NOT** canonical across versions/unknown fields — never use it for cryptographic signatures, stable hashes, or cache keys!
  - **`sqlc`:** Separate **SQL analysis** (`sqlc compile` — record whether built-in inference or database-backed analysis is configured, and forbid remote `database.managed: true` egress on untrusted/offline runs), **generated-Go freshness** (`sqlc diff` or regenerate + diff when generated `.go` code is committed, because `go build` compiles stale generated files cleanly!), and **`N-1` compatibility** (compile old consumer queries against proposed schema AND exercise old readers on affected rows when nullability/result contracts change). For live-DB `sqlc vet`, use documented rules (`sqlc/db-prepare`, custom CEL `postgresql.explain`) stating live-DB preconditions.
  - **PostgreSQL handoff (anti-bounce):** When SQL migrations or PostgreSQL RLS/plans change, open a separate fresh slice for **one** `stack-postgres-data` slot (its `references/v0-toolchain.md` or its `references/migrations-rls.md`) and return a concise receipt to the coordinator (never bounce between sibling packs in one worker); standalone fallback: inspect raw SQL migrations and `AGENTS.md` release status directly.

## 6. Level 2 Bridge

See `SKILL.md` Level 2 for provenance-checked local companion skills (read strictly from `origin/<base>` tip on untrusted PRs). Defer per-version rewrite tables to trusted Level 2 guides plus Go `1.26+` `go fix -diff ./...` while applying this pack's `V0`, concurrency, and review contracts.

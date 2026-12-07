# Go `V0` Deterministic Toolchain & Gate Contracts

Invoke only tools configured in the repository's base-ref `go.mod`, `.golangci.yml`, or CI workflows. Local repo policy takes precedence over any default below.

## 1. Stdlib Tier A Analyzers (Go `1.25`–`1.27`, Zero Extra Installs)

| Gate | Command Pattern | Verified Contract & Critical Traps |
| :--- | :--- | :--- |
| **`go vet`** | `go vet ./...` | Near-`0%` FP stdlib checks (`printf`, `structtag`, `copylocks`, `testinggoroutine`, `waitgroup`, `slog`, and **`stdversion`**). Since Go `1.27`, `go test` runs `stdversion` automatically to catch stdlib APIs newer than `go.mod`. Intentionally conservative — pair with `golangci-lint` for error, body-close, and enum checks. |
| **`go fix` (`modernize`)** | `go fix -diff ./...` | Rewritten in Go `1.26`–`1.27` on `go/analysis` as the native `modernize` engine (`any`, `min`/`max`, `strings.Cut`, `for range n`, `fmt.Appendf`, `slices`/`maps`), bounded by `go.mod` and automatically skipping generated files. **Trap:** cascading rewrites can unlock secondary fixes — iterate to a fixed point locally, and run `-diff` as a read-only check in CI. |

## 2. Meta-Linter Orchestration (`golangci-lint` v2)

- **v2 Schema Requirement:** `golangci-lint` v2 requires `version: "2"` at the top of `.golangci.yml` (v1 configs fail schema validation). Note the CLI binary is `GPL-3.0` (appropriate as a dev/CI CLI).
- **Diff-scoped PR execution:** Run `golangci-lint run --new-from-rev=origin/main` on legacy repositories so PRs fail strictly on newly introduced issues without noisy backlog dumps.
- **Curated low-FP linter set — NEVER enable `default: all`:** Enabling all linters explodes false positives and opinionated churn. Curate high-signal checks:
  - `staticcheck` (`SA*` correctness checks — near-`0%` FP),
  - `errcheck` (`check-type-assertions: true`; **blind spot:** an empty `if err != nil {}` still passes `errcheck`),
  - `bodyclose` (unclosed `http.Response.Body`; inspect helper functions that transfer `*http.Response` ownership manually),
  - `exhaustive` (`default-signifies-exhaustive: false` so catch-all `default:` does not hide new `iota`/constant variants),
  - `wrapcheck` (configure `ignorePackageGlobs` / `ignoreSigs` for internal domain packages to preserve intentional sentinel errors),
  - `gosec` (scoped to actionable security rules),
  - **`nolintlint`** (`allow-unused: false`, `require-specific: true`, `require-explanation: true` — eliminates stale or blanket `//nolint` suppressions).

## 3. Architecture Boundaries & Dead Code

- **Go `internal/` packages (Tier A):** Prefer compiler-enforced `internal/` visibility and Go's built-in compile-time import-cycle ban before adding external architecture linters.
- **`depguard`:** Configure package allow/deny lists per file glob inside `golangci-lint` (separating production files from `*_test.go`) to block deprecated packages or cross-layer imports.
- **`go-arch-lint`:** Enforces layered/hexagonal dependency matrices via `.go-arch-lint.yml`. **Critical rule:** fail CI on unmapped packages so newly added directories cannot silently bypass architecture checks.
- **`deadcode`** (`golang.org/x/tools/cmd/deadcode`): Whole-program Rapid Type Analysis (RTA) from `main` packages that resolves interface dispatch accurately. Meaningful for binaries (`main`); on library-only repos, exported symbols without in-repo callers appear unreachable unless scoped with `-test` or excluded.

## 4. Call-Graph Security & Interprocedural Nil Analysis

- **`govulncheck`** (`golang.org/x/vuln/cmd/govulncheck`): Official Go Security team VTA call-graph reachability scanner separating **called vulnerable symbols** from unreachable transitive module dependencies. Pass `-db file://<local-vulndb-path>` for deterministic offline `V0` runs. Note dynamic reflection can conservatively over-approximate reachability.
- **`nilaway`** (`uber-go/nilaway`, `Apache-2.0`): Interprocedural compile-time nil-dereference analyzer across package boundaries. Higher CPU cost and higher FP rate on reflection-heavy code than `go vet` — scope to changed or critical packages first rather than turning on repo-wide blindly.

## 5. Contracts, Protobuf & SQL (`released` vs. `pre-release`)

- **`pre-release` modules:** Skip breaking-API and zero-downtime DDL migration blocks; keep `sqlc compile` and `buf lint` active for correctness.
- **`released` modules (mandatory checks):**
  - **`apidiff`** (`golang.org/x/exp/cmd/apidiff`): Detects incompatible exported Go API changes between git tags/commits (removed symbols, narrowed interfaces, struct/method breaks). Catches source/type breaks but misses behavioral changes and JSON struct-tag wire breaks.
  - **`buf`:** Run `buf lint` and `buf breaking --against '.git#branch=main'`. Choose the breaking category intentionally (`WIRE`/`WIRE_JSON` for wire safety vs. `FILE`/`PACKAGE` for generated-code stability); remember proto3 zero-value omission semantics and unknown-field stripping escape static lint.
  - **`sqlc`:** Run `sqlc compile` (offline `V0` query-vs-DDL type and nullability check with forced parameterization; `sqlc vet` optional `pg_analyze` requires live Postgres and belongs to `V1`).
  - **PostgreSQL handoff:** When SQL migrations or PostgreSQL RLS/plans change, check whether the `stack-postgres-data` skill is installed and load its `references/v0-toolchain.md` and its `references/migrations-rls.md` for `squawk`/`eugene` lock gates; otherwise inspect raw SQL migrations directly.

## 6. Level 2 Bridge: Official Versioned Idioms

Check project-local `.agents/skills/` in read-only mode for `JetBrains/go-modern-guidelines` (`use-modern-go`, `Apache-2.0`), which filters Go 1.0–1.27 idiom guidance against `go.mod`, plus library skills such as `spf13/go-skills` or `ollygarden` OTel Go. Defer version-specific rewrite tables to Level 2 + `go fix -diff ./...` while applying this pack's `V0`, concurrency, and review contracts.

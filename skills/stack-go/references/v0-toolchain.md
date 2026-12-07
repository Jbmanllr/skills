# Go `V0` Deterministic Toolchain & Gate Contracts

Invoke only tools configured in the repository's base-ref `go.mod`, `.golangci.yml`, or CI workflows. Local repo policy takes precedence over any default below. On untrusted PRs, execute candidate builds, generators, or tests only via isolated CI receipts or a disposable no-secret sandbox.

## 1. Stdlib Tier A Analyzers (Version-Gated by Selected Go Toolchain)

Check both the **selected toolchain version** (`go version` / `go help fix`, governing CLI flags) and the **`go.mod` / per-file language version** (governing code/stdlib features):

| Gate | Command Pattern | Verified Contract & Critical Traps |
| :--- | :--- | :--- |
| **`go vet`** | `go vet ./...` | High-precision stdlib correctness analyzers (`printf`, `structtag`, `copylocks`, `testinggoroutine`, `waitgroup`, `slog`, and **`stdversion`**; require a concrete code witness for every finding). Since Go `1.27`, `go test` runs `stdversion` automatically to catch stdlib APIs newer than `go.mod`. Intentionally conservative — pair with `golangci-lint` for error, body-close, and enum checks. |
| **`go fix` (`modernize`)** | `go fix -diff ./...` (**Go `1.26+` toolchains ONLY**) | Rewritten in Go `1.26`–`1.27` on `go/analysis` as the native `modernize` engine, bounded by `go.mod` and skipping generated files. **CRITICAL VERSION GATE:** Go `1.24`–`1.25` toolchains **reject `-diff`** (omit this gate below `1.26` and rely on `go vet` / configured analyzers). On Go **`1.26.0`–`1.26.2`**, `go fix -diff ./...` can print a patch and still **exit `0`** (CI MUST check for non-empty diff output!); non-zero exit on non-empty diff was introduced in **`1.26.3+`** / `1.27+`. Cascading rewrites can unlock secondary fixes — iterate to a fixed point locally. |

## 2. Meta-Linter Orchestration (`golangci-lint` v2)

- **v2 Schema Requirement:** `golangci-lint` v2 requires `version: "2"` at the top of `.golangci.yml` (v1 configs fail schema validation; CLI is `GPLv3`). Always verify edits with `golangci-lint config verify`.
- **Diff-scoped PR execution:** Compare against the **actual PR target / verified merge-base** (e.g., `--new-from-merge-base=<target-branch>` or `--new-from-rev=<verified-merge-base>` — never hardcode `origin/main`!). Treat changed-line filtering as a backlog noise control only; run a full relevant package pass when cross-package contracts change so findings on unchanged caller lines are not hidden.
- **Curated high-signal linter set — NEVER enable `default: all`:** Curate actionable checks:
  - `staticcheck` (`SA*` correctness checks),
  - `errcheck` (`check-type-assertions: true`; **blind spot:** an empty `if err != nil {}` still passes `errcheck`),
  - `bodyclose` (unclosed `http.Response.Body`; inspect helper functions transferring `*http.Response` ownership manually),
  - `exhaustive` (`default-signifies-exhaustive: false` so catch-all `default:` does not hide new `iota`/constant variants),
  - `wrapcheck` (use **v2 hyphenated keys** `linters.settings.wrapcheck.ignore-package-globs` and `ignore-sigs`, or `extra-ignore-sigs` to retain defaults — camelCase keys fail v2 validation!),
  - `gosec` (scoped to actionable security rules),
  - **`nolintlint`** (`allow-unused: false`, `require-specific: true`, `require-explanation: true` — eliminates stale or blanket `//nolint` suppressions).

## 3. Architecture Boundaries & Dead Code

- **Go `internal/` packages (Tier A):** Prefer compiler-enforced `internal/` visibility and Go's built-in compile-time import-cycle ban before adding external architecture linters.
- **`depguard`:** Configure package allow/deny lists per file glob inside `golangci-lint` (separating production files from `*_test.go`) to block deprecated packages or cross-layer imports.
- **`go-arch-lint`:** Enforces layered/hexagonal dependency matrices via `.go-arch-lint.yml`. **Critical rule:** fail CI on unmapped packages so newly added directories cannot silently bypass architecture checks.
- **`deadcode`** (`golang.org/x/tools/cmd/deadcode`): Whole-program Rapid Type Analysis (RTA) from `main` packages. **Trap:** Terminates with `"no main packages"` on library-only repos without executable roots; `-test` adds test roots only and still does **not** represent external downstream consumers. Limit deletion conclusions to observed roots/build tags and check exported consumers independently (or mark inapplicable on libraries).

## 4. Call-Graph Security & Interprocedural Nil Analysis

- **`govulncheck`** (`golang.org/x/vuln/cmd/govulncheck`): Official Go Security team VTA call-graph reachability scanner separating called vulnerable symbols from unreachable transitive dependencies.
  - **CRITICAL BLIND SPOTS:** Source-mode `govulncheck` can **MISS** calls dispatched solely via **reflection (`reflect`) or `unsafe`** (false negatives — inspect reported module/package advisories against actual reflective/unsafe dispatch!), while conservatively **over-approximating** reachability through **interface calls and function pointers**. Also scan each target `GOOS`/`GOARCH`/build-tag configuration (default builds miss platform-gated files!).
  - **Structured-output exit-code trap:** `-format json`, `sarif`, and `openvex` can **exit `0`** even when called vulnerabilities exist — use default text exit-code behavior for blocking OR explicitly parse called-symbol findings in structured output! Pass `-db file://<local-vulndb-path>` and record the pinned snapshot date for reproducible offline `V0` runs.
- **`nilaway`** (`uber-go/nilaway`, `Apache-2.0`): Interprocedural compile-time nil-dereference analyzer across package boundaries. Higher analysis cost and heuristic precision tradeoffs on complex/reflection-heavy code — scope to changed or critical packages first rather than turning on repo-wide blindly.

## 5. Contracts, Protobuf & SQL (`released` vs. `pre-release`)

- **`pre-release` modules:** Skip breaking-API and zero-downtime DDL blocks **only on affected surfaces with no explicit compatibility promise and owner-confirmed disposable data**; keep `sqlc compile` and `buf lint` active where configured.
- **`released` modules (select strictly by changed surface; report absent surfaces `N/A`):**
  - **`apidiff` (`golang.org/x/exp/cmd/apidiff`) — CRITICAL EXIT-CODE & CLI TRAP:**
    - `apidiff` takes package/module import paths or saved export files (NOT raw Git SHAs), **and when it detects breaking API changes it prints `Incompatible changes:` and still exits `0`!** An exit-status-only CI gate will ship breaking changes!
    - **Verified blocking workflow:**
      1. From the trusted base checkout, export module/package API data: `apidiff -m -w base.api <module-or-pkg>` (omit `-m` for a single package).
      2. From the candidate checkout, compare: `apidiff -m -incompatible base.api <module-or-pkg>` (or export `cand.api` and run `apidiff -incompatible base.api cand.api`).
      3. Preserve non-zero tool errors **AND fail CI whenever incompatible stdout output is non-empty** unless explicitly approved/waived! Verify with an unchanged pair and a removed-export negative control. Note `apidiff` catches Go source/type breaks only (misses behavioral breaks and JSON struct-tag wire breaks).
  - **`buf`:** Run `buf lint` and `buf breaking --against '.git#ref=<trusted-base-ref>'` using the actual available target branch/revision (never hardcode local `main`!). Choose the breaking category intentionally (`WIRE`/`WIRE_JSON` vs. `FILE`/`PACKAGE`); proto3 zero-value omission and unknown-field stripping escape static lint.
  - **`sqlc`:** `sqlc compile` statically checks syntax, types, and nullability of **configured new queries against the input schema DDL only** — it accepts SQL literals, does not validate a live deployed catalog, and **does NOT prove `N-1` compatibility for older deployed consumer queries** when queries and schema change together! When backward compatibility is promised, compile **old consumer queries against the proposed new schema** as well. For live-DB plan/prepare vetting via `sqlc vet`, use documented configured rules such as `sqlc/db-prepare` or custom CEL rules referencing `postgresql.explain` (stating the live PostgreSQL precondition).
  - **PostgreSQL handoff (one slot per question):** When SQL migrations or PostgreSQL RLS/plans change, check whether the `stack-postgres-data` skill is installed and route each database question to **one** slot in a separate slice (its `references/v0-toolchain.md` for `squawk`/`eugene` linter setup or its `references/migrations-rls.md` for DDL locks/RLS); otherwise inspect raw SQL migrations and `AGENTS.md` release status directly.

## 6. Level 2 Bridge

See this pack's `SKILL.md` Level 2 for provenance-checked local companion skills (read from the trusted merge-base on untrusted PRs). Defer per-version rewrite tables to trusted Level 2 guides plus Go `1.26+` `go fix -diff ./...` while applying this pack's `V0`, concurrency, and review contracts.

---
name: stack-go
description: "Go 1.25-1.27 specialist for go vet, modernize analyzers, golangci-lint, synctest, goroutine leaks, -race, sqlc/pgx, error wrapping, rapid, gremlins, and AllocsPerRun. Use when working in Go modules."
license: MIT
compatibility: "Targets Go 1.24-1.27+ modules (version-gated stdlib and CLI features verified against the active go toolchain and go.mod); optional V0 tools (golangci-lint v2, govulncheck, deadcode, nilaway, sqlc, buf, gremlins, rapid, apidiff) are invoked only when configured."
metadata:
  internal: "true"
  layer: "stack"
  slot_schema: "v1"
  suite: "stack-packs"
  version: "0.1.0"
---

# Go Engineering & Verification Pack

Slow-changing soundness, deterministic `V0` toolchain, environment-/runtime-sensitive `V1` benchmarking, review, and verification invariants for Go 1.24-1.27+ modules.

## 1. Context & 4-Level Precedence Ladder

Resolve stack rules in strict top-down order before editing code, writing tests, or posting review findings:

1. **Level 1 — Base-Ref Policy (Highest):** Read `AGENTS.md`, `TESTING.md`, `go.mod`, `go.work`, `.golangci.yml`, and CI workflows from the **authoritative target repo's base branch tip** (e.g., `upstream/<base>` or verified target `origin/<base>` + base OID — on fork clones `origin` may point to the contributor's fork; use `merge-base` for diffs only; cite local base ref on trusted remote-free branches; mark policy unverified on untrusted PRs if unavailable). Extract `release_status` (`pre-release` vs `released`; default `released`) and map changed files to owning `go.mod`/`go.work` (reading candidate manifest diffs as plain data so new nested modules are not missed; root `./...` skips unincluded nested modules and `go.work`-only roots reject `./...`).
2. **Level 2 — Publisher & Local Companion Skills (Read-Only):** Inspect `.agents/skills/` from the authoritative base tip on untrusted PRs (`JetBrains/go-modern-guidelines`, `spf13/go-skills`, `OllyGarden` OTel Go). Read local files only; never fetch unpinned packages.
3. **Level 3 — Single Slot of This Pack:** Load **exactly one** slot from Section 2 matching the active question.
4. **Level 4 — Trusted Manifest Fallback:** Derive commands from trusted `go.mod`, `Makefile`, `Taskfile.yml`, or CI using stdlib `go` (`go vet`, `go test -json -race` where supported; gate `go fix -diff` strictly to Go `1.26+` — see [references/v0-toolchain.md](references/v0-toolchain.md)).

Separate three version axes: (1) **selected Go toolchain & linked runtime** (`go version`, governing `go fix -diff` and runtime profiles like `pprof.Lookup("goroutineleak")` on Go `1.27+`), (2) **`go.mod`/per-file language version** (e.g., Go `1.22` loop vars), and (3) **minimum stdlib API** (`testing/synctest`, `synctest.Sleep`, `b.Loop()`, `t.Context()`, `t.ArtifactDir()` — require both supporting toolchain and matching `go.mod`/build-tag minimum).

## 2. Single-Slot Routing Table (Load One Slot per Slice)

| Slot | Active Task / Calling Skill | Load Exactly This Reference |
| :--- | :--- | :--- |
| **Slot 1** | Configured linters, modernizers, boundary, dead-code, vuln, nil, API, Protobuf, or SQL gates (`V0` — `evidence-review` Pass 0, `system-architect`, `software-design`, `untangle-evolve`, `proof-pruning`) | [references/v0-toolchain.md](references/v0-toolchain.md) |
| **Slot 2** | Module seams, consumer interfaces, error boundaries, memory-model/concurrency, HTTP/security, or `sqlc`/`pgx`/`database/sql` DB-client contracts (`system-architect`, `software-design`) | [references/design-and-idioms.md](references/design-and-idioms.md) |
| **Slot 3** | Go PR diff review and stack/DB-client defects with anti-FP calibration (`evidence-review`) | [references/review-footguns.md](references/review-footguns.md) |
| **Slot 4** | `synctest`, `goroutineleak`, `-race`, fuzz, `rapid`, `gremlins`, or allocation/`benchstat` gates (`spec-tdd`, `harness-gating`, `proof-pruning`) | [references/testing-and-perf.md](references/testing-and-perf.md) |

## 3. Minimal Quick-Check Gate & Cross-Stack Handoffs

- **Untrusted PR safety (`CGO_ENABLED=0` dual trap!):** Never run candidate builds, `go generate`, `go tool`, `go test`, candidate `Makefile` targets, OR unisolated `go`/`go/packages` `V0` tools locally. Consume isolated CI receipts or run in a disposable no-secret sandbox with `GOTOOLCHAIN=local GOPROXY=off` and base-pinned `-c <base-.golangci.yml>`, else inspect statically and mark `UNVERIFIED_RUNTIME`. Reserve **`CGO_ENABLED=0`** for static `V0` tools or pure-Go builds: `CGO_ENABLED=0` **breaks `go test -race` (`exit 2`) on Linux/Windows** AND **silently excludes `import "C"` (`cgo`) files** — match `CGO_ENABLED` (plus tags, `GOOS`/`GOARCH`) to the deployed build variant in runtime sandboxes/CI and keep `CGO_ENABLED=1` for Linux/Windows `-race` (else mark native/`-race` `UNVERIFIED_RUNTIME`).
- **Run `V0` first (per affected `go.mod`):** Preserve unmasked exit status (direct call, `set -o pipefail`/Windows equivalent, or `harness-gating`'s `scripts/harness-gate.mjs` if installed). On required tests, preserve exit `0` **AND verify terminal `"Action":"pass"` on EVERY expected `(Package, Test)` leaf identity** with zero `"Action":"skip"` on targeted leaves (`go test` exits `0` on `[no test files]` and emits green **parent** `"Action":"pass"` even when its targeted leaf subtest skipped!). Report test gates `N/A` on static/docs slices.
- **Release-status switch (decouple compatibility promises from data disposability):**
  - `pre-release`: skip `apidiff`/`buf breaking` only without a compatibility promise; ask about owner-confirmed disposable data only when persisted state changes (preserve promised contracts and retained data).
  - `released`: run compatibility gates matching changed surfaces (`apidiff`, `buf breaking`, SQL/DDL) via [references/v0-toolchain.md](references/v0-toolchain.md); mark absent surfaces `N/A`.
- **PostgreSQL, DB-client & `cgo` handoffs (separate fresh slice returning a concise receipt; never bounce in one worker):** For PostgreSQL schemas, SQL lint, plans, DDL locks, or RLS, route to **one** `stack-postgres-data` slot (`stack-postgres-data`'s `references/v0-toolchain.md`, its `references/design-and-idioms.md`, its `references/review-footguns.md`, its `references/testing-and-perf.md`, or its `references/migrations-rls.md`; fallback: inspect SQL, plans, and `AGENTS.md` directly). Conversely, honor every delegated `stack-postgres-data` Go DB-client field (pool caps, PgBouncer mode, TLS `verify-full`, timeouts, rollback/row cleanup) bound to the same deployment. Route `cgo` C/C++ boundary changes to `stack-c-cpp`'s `references/unsafe-ffi-formal.md` in a separate fresh slice (fallback: audit C headers, pointer rules, `runtime.Pinner`, allocator ownership, and native build directly).
- **Parallel vs. sequential:** Run orthogonal slices in **fresh context windows** (one slot each), or sequentially carrying a compact written receipt (scope, Go toolchain/`go.mod`, release status, evidence, gaps, next slot).

**Done when (scoped to active slice and affected modules):** applicable `V0` checks pass with zero errors (waivers require named human-owner (`H1`)/repo-policy approval; never self-waive or waive security), required test slices prove exact targeted leaf `(Package, Test)` passes under `-json` (matching deployed `CGO_ENABLED`/tags and `-race` where supported), review slices survive [references/review-footguns.md](references/review-footguns.md), and unexecuted checks are tagged `UNVERIFIED_RUNTIME`.

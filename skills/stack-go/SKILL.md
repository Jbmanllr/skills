---
name: stack-go
description: "Go 1.25-1.27 specialist for go vet, modernize analyzers, golangci-lint, synctest, goroutine leaks, -race, sqlc/pgx, error wrapping, rapid, gremlins, and AllocsPerRun. Use when working in Go modules."
license: MIT
compatibility: "Targets Go 1.24-1.27+ modules; V0 tools (golangci-lint v2, govulncheck, deadcode, nilaway, sqlc, buf, gremlins, rapid, apidiff) are optional and invoked when configured."
metadata:
  internal: "true"
  layer: "stack"
  slot_schema: "v1"
  version: "0.1.0"
---

# Go Engineering & Verification Pack

Slow-changing soundness, deterministic `V0` toolchain, review, and verification invariants for Go 1.24-1.27+ modules.

## 1. Context & 4-Level Precedence Ladder

Resolve stack rules in strict top-down order before editing code, writing tests, or posting review findings:

1. **Level 1 — Base-Ref Repo Policy (Highest Precedence):** Read `AGENTS.md`, `TESTING.md`, `go.mod`, `.golangci.yml`, and base-ref CI workflows (from `origin/<base>` on untrusted PRs) for `release_status` (`pre-release` vs `released`; default `released` when unstated) and configured targets. Local repo policy and toolchain settings govern over defaults.
2. **Level 2 — 1st-Party & Official Vendor Skills (Read-Only):** Inspect project-local `.agents/skills/` for official Go skills such as `JetBrains/go-modern-guidelines` (`use-modern-go`, dynamically filtered to `go.mod`) and library-specific skills (`spf13/go-skills`, `ollygarden` OTel Go). Read local installed files only; never fetch unpinned packages during discovery. Combine per-version idiom lookups from Level 2 with this pack's verification, concurrency, and review invariants.
3. **Level 3 — Single Slot of This Pack:** Load exactly one reference file from Section 2 matching the active task to keep active context sharp.
4. **Level 4 — Manifest Fallback:** When companion skills or optional tools are absent, derive commands directly from `go.mod`, `Makefile`, `Taskfile.yml`, or CI workflows using the stdlib `go` toolchain (`go vet`, `go fix -diff`, `go test -race`).

Confirm the active `go` directive in `go.mod` (`1.24`–`1.27+`) before recommending version-gated stdlib features (`testing/synctest`, `synctest.Sleep`, `goroutineleak`, `b.Loop()`, `t.Context()`, `t.ArtifactDir()`).

## 2. Single-Slot Routing Table (Load One Slot per Slice)

| Active Task / Calling Skill | Load Exactly This Reference |
| :--- | :--- |
| Running deterministic linters, modernizers, boundary, dead-code, vuln, nil, ABI, Protobuf, or SQL gates (`V0` — `evidence-review` Pass 0, `harness-gating`, `software-design`, `untangle-evolve`) | [references/v0-toolchain.md](references/v0-toolchain.md) |
| Shaping module seams, consumer interfaces, error boundaries, context/HTTP timeouts, or `sqlc`/`pgx` persistence (`system-architect`, `software-design`, `untangle-evolve`) | [references/design-and-idioms.md](references/design-and-idioms.md) |
| Reviewing Go PR diffs or hunting stack defects with anti-FP calibration (`evidence-review`) | [references/review-footguns.md](references/review-footguns.md) |
| Authoring `synctest`, `goroutineleak`, `-race`, fuzz, `rapid`, `gremlins`, or `AllocsPerRun`/`benchstat` gates (`spec-tdd`, `harness-gating`, `proof-pruning`) | [references/testing-and-perf.md](references/testing-and-perf.md) |

## 3. Minimal Quick-Check Gate & Cross-Stack Handoffs

- **Run `V0` first:** Execute the repository's configured check and test commands (`go vet ./...`, `go test -race -shuffle=on -count=1 ./...`) with unmasked exit status (`bash -euo pipefail`, or `harness-gating`'s `scripts/harness-gate.mjs` if installed) and confirm `executed_tests >= 1` (`go test` exits `0` on packages with `[no test files]`).
- **Release-status switch:**
  - `pre-release`: skip `apidiff`, `buf breaking`, and zero-downtime migration ceremonies on disposable schemas.
  - `released`: enforce `apidiff`, `buf breaking`, and SQL/DDL compatibility gates from [references/v0-toolchain.md](references/v0-toolchain.md).
- **PostgreSQL handoff:** When changes touch PostgreSQL schemas, migrations, indexes, query plans, or RLS policies, check whether the `stack-postgres-data` skill is installed and load its `references/migrations-rls.md` and its `references/v0-toolchain.md` (or its `references/testing-and-perf.md` for DB tests); otherwise inspect raw SQL migrations and `AGENTS.md` release status directly.
- **Parallel vs. sequential execution:** When your host supports parallel subagents, run orthogonal review or verification slices in **fresh context windows** loading one reference slot each; otherwise execute each slice **sequentially** with a clean context reset between slices.

**Done when:** configured Go `V0` checks pass with zero unwaived errors, `-race -shuffle=on -count=1` passes with `executed_tests >= 1`, concurrency and HTTP/DB boundaries are verified without real-time sleeps, and every review finding survives the anti-FP calibration in [references/review-footguns.md](references/review-footguns.md).

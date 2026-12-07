---
name: stack-rust
description: "Rust 1.85-1.100 specialist for ownership invariants, clippy expect lints, cargo-deny/audit/semver-checks, Tokio cancel-safety, unsafe FFI, Miri Tree Borrows, Kani, and gungraun. Use when working in Rust crates."
license: MIT
compatibility: "Targets Rust 1.85+ (Edition 2024) through 1.100+; optional nightly tools (Miri, cargo-fuzz, cargo-udeps) and Kani, Verus, Aeneas, or gungraun are invoked only when installed."
metadata:
  internal: "true"
  layer: "stack"
  slot_schema: "v1"
  version: "0.1.0"
---

# Rust Engineering & Verification Pack

Slow-changing ownership soundness, deterministic `V0` Cargo toolchain, anti-FP review, testing, and `unsafe`/FFI/formal invariants for Rust 1.85 (Edition 2024) through 1.100+.

## 1. Detect Context & Precedence (Before Acting)

Resolve Rust guidance through four strictly ordered levels:

1. **Level 1 — Repo Policy & Base-Ref Config (Highest):** Read `AGENTS.md`, `Cargo.toml`, `rust-toolchain.toml`, `clippy.toml`, `deny.toml`, and CI workflows from `origin/<base>` on untrusted PRs. Check `release_status` (`pre-release` vs `released`; default `released` if unstated). Follow the repository's configured lints and toolchain rather than substituting rival configs.
2. **Level 2 — Project-Local & Installed Docs (Read-Only):** Inspect project-local `.agents/skills/` and installed crate/workspace docs (or local vendor playbooks such as `google/skills` for C/C++ migration or `AeneasVerif/aeneas` for Lean 4 crypto pipelines) for crate-specific APIs. Read local files only; never run remote downloads or auto-install unpinned crates.
3. **Level 3 — Single Targeted Slot (This Pack):** Combine Level 2's crate APIs with **one** matching slot from the routing table below to keep active rules concise and avoid context bloat.
4. **Level 4 — Manifest-Derived Fallback:** Confirm Rust edition, `rust-version` (MSRV), workspace members, feature flags, and installed Cargo subcommands directly from `Cargo.toml`, `Cargo.lock`, and CI configs before running or recommending commands.

## 2. Single-Slot Routing Table (Load One Slot per Slice)

| Current Task / Calling Skill | Load Exactly This Reference |
| :--- | :--- |
| Running deterministic Cargo `V0` checks: curated `clippy` + `#[expect]`, `rustfmt`, `cargo audit --file`, `cargo-deny`, `cargo-vet`, `cargo-machete`/`udeps`, `cargo-modules`, `cargo-hack`, `cargo-semver-checks` (`evidence-review` Pass 0 / `software-design` / `untangle-evolve` / `harness-gating`) | [references/v0-toolchain.md](references/v0-toolchain.md) |
| Designing ownership/typestate L4 invariants, `#[non_exhaustive]`, `thiserror`/`anyhow` errors, `pub(crate)` workspace seams, or structured Tokio concurrency (`system-architect` / `software-design` / `untangle-evolve`) | [references/design-and-idioms.md](references/design-and-idioms.md) |
| Reviewing Rust/Tokio diffs for falsifiable defects with `"Valid Patterns — Do NOT Flag"` anti-FP calibration (`evidence-review`) | [references/review-footguns.md](references/review-footguns.md) |
| Authoring boundary tests, `cargo-nextest` + `--doc`, `proptest`/`bolero`, `cargo-mutants --in-diff`, `loom`/`shuttle`/`turmoil`, or `gungraun`/`dhat-rs` perf gates (`spec-tdd` / `harness-gating` / `proof-pruning` / `ops-readiness`) | [references/testing-and-perf.md](references/testing-and-perf.md) |
| Auditing `unsafe` `// SAFETY:` proofs, FFI unwinding/allocator/aliasing rules, `Miri -Zmiri-tree-borrows`, `Kani` unwinds, or `Verus`/`Aeneas` soundness (`evidence-review` high-risk slice / `system-architect` / `spec-tdd`) | [references/unsafe-ffi-formal.md](references/unsafe-ffi-formal.md) |

## 3. Minimal Quick-Check Gate & Cross-Stack Handoffs

- **Run `V0` first with exit fidelity:** Run the repository's configured Cargo checks first, preserving real exit codes (`bash -euo pipefail` or `harness-gating`'s `scripts/harness-gate.mjs` when installed) and confirming `executed_tests >= 1`. Always pair `cargo-nextest` with a separate `cargo test --doc` run.
- **Release-status switch:** In `pre-release` crates, skip `cargo-semver-checks` public-API freeze gates; in `released` crates, enforce SemVer compatibility checks and `#[non_exhaustive]` forward-compatibility guards from [references/v0-toolchain.md](references/v0-toolchain.md).
- **PostgreSQL / SQLx / Diesel handoff:** When a diff modifies SQL schemas, migrations, or RLS policies, if the `stack-postgres-data` skill is installed, load its `references/migrations-rls.md` and its `references/v0-toolchain.md`; otherwise inspect emitted SQL migrations and `AGENTS.md` release status directly.
- **Fresh-context slices & sequential fallback:** If your host supports parallel subagents, run orthogonal review, testing, or `unsafe`/formal slices in **fresh context windows** loading one reference slot each; otherwise execute each slice **sequentially** with a clean context reset between slices.

**Done when:** configured `V0` Cargo checks (`clippy`, `fmt`, `cargo-deny` / `cargo audit --file Cargo.lock`, and `cargo-semver-checks` when `released`) pass with zero unwaived errors; affected unit, integration, and doc tests (`cargo test --doc`) verify real behavior with `>= 1` executed test; any touched `unsafe`/FFI/formal surface clears `Miri` Tree Borrows or prover soundness checks; and every review finding cites a concrete trigger and clears the anti-FP shield.

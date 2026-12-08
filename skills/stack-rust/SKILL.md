---
name: stack-rust
description: "Rust 1.85-1.100 specialist for ownership invariants, clippy expect lints, cargo-deny/audit/semver-checks, Tokio cancel-safety, unsafe FFI, Miri Tree Borrows, Kani, and gungraun. Use when working in Rust crates."
license: MIT
compatibility: "Targets Rust 1.85+ (Edition 2024) through 1.100+; optional host tools (Miri, cargo-fuzz, cargo-udeps, cargo-semver-checks, Kani, Verus, Aeneas, gungraun) may require a newer host rustc than crate MSRV and run only when installed and applicable."
metadata:
  internal: "true"
  layer: "stack"
  slot_schema: "v1"
  suite: "stack-packs"
  version: "0.1.0"
---

# Rust Engineering & Verification Pack

Ownership soundness, deterministic `V0` Cargo checks (distinct from environment-/runtime-sensitive `V1` measurements), anti-FP review, testing, and `unsafe`/FFI/formal invariants for Rust 1.85 (Ed. 2024) through 1.100+.

## 1. Detect Context, Trust Boundary & Precedence

Resolve guidance through four ordered levels **before** running any Cargo command:

1. **Level 1 — Trust Boundary & Trusted Base Policy (Highest):** On PRs, read `AGENTS.md`, `Cargo.toml`, `.cargo/config.toml` (`.cargo/config`), `rust-toolchain.toml`, `rustfmt.toml`, `clippy.toml`, `deny.toml`, `.config/nextest.toml`, `supply-chain/`, and CI workflows strictly from the **authoritative target repository's base branch tip** (e.g., `upstream/<base>` or verified target-repo `origin/<base>` + base OID — on fork clones, `origin` may point to the contributor's fork rather than the target repo; never use `merge-base` for policy; record policy SHA, merge-base SHA, and candidate SHA). On trusted local branches without a remote, cite the explicit local base ref; on untrusted PRs lacking the authoritative base tip, mark policy unverified.
   - **Universal untrusted-PR Cargo ban:** NEVER run **ANY** `cargo` subcommand (`clippy`, `check`, `test`, `nextest`, `deny`, `vet`, `fmt`, `machete`, `hakari`, `hack`, `modules`, `udeps`, `semver-checks`, `metadata`) inside an untrusted checkout with reviewer privileges — `.cargo/config.toml` (`[build] rustc`, `rustc-wrapper`, `[env]`, `[alias]`) can execute contributor-controlled code across Cargo invocations alongside `build.rs`/proc-macros! Consume verified isolated CI receipts or run in a disposable secret-free sandbox; without isolation, inspect statically (+ out-of-tree `cargo-audit audit --file`) and mark execution checks **`UNVERIFIED_RUNTIME`**.
   - Check `release_status` (`pre-release` vs `released`; default `released`), compatibility promises, and effective base lints on affected workspace members.
2. **Level 2 — Trusted Local Docs (Read-Only):** Inspect trusted base `.agents/skills/` or installed crate docs read-only; never download remote files or auto-install unpinned toolchains/crates.
3. **Level 3 — Single Targeted Slot:** Pair Level 2 APIs with **one** slot below per slice.
4. **Level 4 — Manifest Fallback:** Confirm edition, crate vs host-tool MSRV, target triples, features, and subcommands from `Cargo.toml`, `Cargo.lock`, and CI configs.

## 2. Single-Slot Routing Table (Load One Slot per Slice)

| Slot | Current Task / Calling Skill | Load Exactly This Reference |
| :--- | :--- | :--- |
| **Slot 1** | Deterministic Cargo `V0` checks: `clippy` + `#[expect]`, `rustfmt`, out-of-tree `cargo-audit`, `deny`/`vet`, `machete`/`udeps`, `modules`, `hack`, `semver-checks` (`evidence-review` Pass 0 / `system-architect` / `software-design` / `untangle-evolve` / `proof-pruning`) | [references/v0-toolchain.md](references/v0-toolchain.md) |
| **Slot 2** | Ownership/typestate L4 invariants, boundary decoding, `#[non_exhaustive]`, `thiserror`/`anyhow`, Tokio shutdown, or `sqlx`/Diesel DB-client contract (`system-architect` / `software-design`) | [references/design-and-idioms.md](references/design-and-idioms.md) |
| **Slot 3** | Reviewing Rust/Tokio/DB-client diffs with `"Valid Patterns — Do NOT Flag"` calibration (`evidence-review`) | [references/review-footguns.md](references/review-footguns.md) |
| **Slot 4** | Boundary tests, `cargo-nextest` + eligible `--doc`, `proptest`/`bolero`, `cargo-mutants`, `loom`/`shuttle`/`turmoil`, or `gungraun`/`dhat-rs` (`spec-tdd` / `harness-gating` / `proof-pruning`) | [references/testing-and-perf.md](references/testing-and-perf.md) |
| **Slot 5** | `unsafe` `// SAFETY:` & leak-safety, custom atomics, FFI/C-ABI + consumers, Miri, Kani, or Verus/Aeneas/Creusot (`evidence-review` high-risk / `system-architect` / `software-design` / `untangle-evolve` / `ops-readiness` / `spec-tdd`) | [references/unsafe-ffi-formal.md](references/unsafe-ffi-formal.md) |

## 3. Minimal Quick-Check Gate & Cross-Stack Handoffs

- **Trust-gated `V0` with exit & selection fidelity:** Establish Level 1 trust first. When authorized, run diff-scoped checks with `--locked`/`--frozen` where a lockfile is committed, preserving real exit codes (`harness-gating`'s `scripts/harness-gate.mjs` if installed; else `bash -euo pipefail`) and confirming `>= 1` **affected named test** executed non-skipped on testable changes (pairing `nextest` with `--doc` on eligible library targets).
- **Release-status & ABI switch:** Decide source-SemVer and binary C-ABI checks from actual compatibility promises, supported baselines, platforms, and affected public surface (not on prose-only diffs). Skip unpromised freezes in `pre-release`; run `cargo-semver-checks` on promised public libs ([references/v0-toolchain.md](references/v0-toolchain.md)), and open a dedicated Slot 5 slice ([references/unsafe-ffi-formal.md](references/unsafe-ffi-formal.md)) for promised C ABIs checking headers, native sanitizers, and supported predecessor consumers — OR a **`v1.0` current-consumer smoke receipt** bound to the promoted artifact digest when no predecessor exists on first release (`ops-readiness`; nonexistent unpromised baselines `inapplicable`, missing promised artifacts `unavailable` / `UNVERIFIED_RUNTIME`).
- **Cross-stack handoffs (open a separate fresh slice and return a concise receipt to the coordinator — never bounce between sibling packs in one worker):**
  - **PostgreSQL / DB-client contract:** Route SQL/migration/RLS to `stack-postgres-data`'s `references/migrations-rls.md` or its `references/v0-toolchain.md` in a separate slice (else inspect SQL/roles directly). When honoring a `stack-postgres-data` delegated client receipt here, verify driver-specific TLS (`sqlx` `PgSslMode::VerifyFull` / `diesel` `libpq` `sslmode=verify-full`), pool caps, timeouts, PgBouncer compatibility, and teardown safety, returning a receipt bound to the same deployment ([references/design-and-idioms.md](references/design-and-idioms.md)).
  - **C/C++ FFI peer:** When C/C++ files also changed, open a separate fresh slice loading `stack-c-cpp`'s `references/unsafe-ffi-formal.md` returning its receipt to the coordinator (else inspect C/C++ headers/ABI directly).
- **Fresh-context slices & sequential fallback:** Run orthogonal slices in **fresh context windows** (1 slot each); else execute sequentially carrying a compact evidence handoff.

**Done when:** every applicable gate is classified `passed`, `failed`, `unavailable`, or `inapplicable` with candidate SHA and baseline recorded; authorized `V0` checks pass (unisolated untrusted runs mark dynamic checks **`UNVERIFIED_RUNTIME`**); testable changes run `>= 1` targeted case; touched `unsafe`/formal surfaces record exercised paths, models/bounds, and blind spots (plus native FFI and `v1.0`/predecessor consumer proof when foreign/promised ABI surfaces change); and findings clear the anti-FP shield.

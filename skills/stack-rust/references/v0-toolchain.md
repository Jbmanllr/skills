# Rust Deterministic V0 Toolchain (Rust 1.85 Ed. 2024 -- 1.100+)

Run deterministic Cargo checks before manual review. Verify active toolchain and subcommands from `Cargo.toml`, `rust-toolchain.toml`, and CI configs before recommending new flags.

## 1. Compiler, Curated Clippy & `#[expect]` Discipline

### Canonical Build & Lint Gate
```bash
cargo clippy --workspace --all-targets -- -D warnings
cargo fmt --all -- --check
```
- **Ban blanket `pedantic` and `nursery`:** Never enable `clippy::pedantic = "deny"` or `clippy::nursery = "deny"` across a workspace. Both groups churn across compiler releases and breach the `< 10%` effective false-positive ceiling.
- **Opt into high-signal lints in `[workspace.lints.clippy]`:**
  - `unwrap_used = "deny"` and `expect_used = "deny"` in production crates (allow inside `#[cfg(test)]` via `clippy.toml` `allow-unwrap-in-tests = true` and `allow-expect-in-tests = true`).
  - `await_holding_lock = "deny"` and `await_holding_refcell_ref = "deny"` to prevent async deadlocks and runtime borrow panics.
  - `large_futures = "deny"` (with tuned `future-size-threshold` in `clippy.toml`) to catch stack-overflowing async state machines early.
  - `undocumented_unsafe_blocks = "deny"` so every `unsafe` block carries an explicit `// SAFETY:` proof.
  - `disallowed_methods` / `disallowed_types` in `clippy.toml` to block banned APIs (e.g., `std::collections::HashMap` where deterministic ordering is required, or blocking std I/O in async crates).
- **Enforce `#[expect(..., reason = "...")]` over `#[allow(...)]`:**
  - Prefer `#[expect(clippy::lint_name, reason = "concrete justification")]` (stable since Rust 1.81 / Edition 2024).
  - Keep `unfulfilled_lint_expectations = "warn"` (or `"deny"` in CI) so stale suppressions fail automatically once the underlying code changes.
  - Reject bare `#[allow(clippy::all)]` or undocumented `#[allow(...)]` suppressions on production code.
- **Formatting stability (`rustfmt`):** Avoid unstable nightly `rustfmt.toml` options (`imports_granularity`, `group_imports`) in stable-toolchain CI gates unless the exact nightly date is pinned in `rust-toolchain.toml`.
- **Cross-OS Clippy & Windows CI (`x86_64-pc-windows-gnu`):** Catch `std::os::unix` / POSIX-only API leaks early on Linux by running `cargo clippy --target x86_64-pc-windows-gnu`. Retire local Wine test emulation (which suffers 30 s timeout misses and ConPTY skips) in favor of native `win-x64` CI runners, and stage Windows builds onto a single Dev Drive volume to prevent cross-volume rename failures (`os error 17` / `EXDEV`).

## 2. Supply Chain, Security & Dependency Hygiene

### `cargo-audit` (`v0.23.0`) -- Untrusted-Repo Trap
```bash
tmpdir=$(mktemp -d)
trap 'rm -rf "$tmpdir"' EXIT
cp Cargo.lock "$tmpdir/Cargo.lock"
# Run strictly OUTSIDE the untrusted repo directory so local .cargo/config.toml cannot hijack tooling:
(cd "$tmpdir" && cargo audit --file "$tmpdir/Cargo.lock" --no-fetch)
```
- **CRITICAL UNTRUSTED-REPO TRAP:** Never run bare `cargo audit` — or even `cargo audit --file Cargo.lock` — with the untrusted repository as your working directory! Without `--file`, `cargo audit` can invoke Cargo resolution/update (`cargo update`), and running inside an untrusted checkout lets a malicious `.cargo/config.toml` (or parent config) hijack Cargo/tooling execution. Always run **outside the untrusted repo directory** (copy `Cargo.lock` into an isolated temp directory first and `cd` there, or ensure local `.cargo/config.toml` is ignored) and pass `--file "$tmpdir/Cargo.lock"`.
- For deterministic offline `V0` CI, pair `--file "$tmpdir/Cargo.lock"` with `--no-fetch` and a pinned RustSec advisory-DB snapshot (`--db <path>`). Treat live advisory-DB fetches as `V1` time-varying scans.

### `cargo-deny` (`v0.22.3`)
```bash
cargo deny --offline check licenses bans sources
cargo deny check advisories
```
- `licenses`, `bans` (banned crates + `multiple-versions` duplicate-major detection), and `sources` (untrusted registries/git deps) run purely offline as deterministic `V0`.
- Configure `deny.toml` with an explicit SPDX `allow = [...]` list (never a weak blocklist) and pin target triples (`targets = [...]`) plus `Cargo.lock` so cross-OS results stay reproducible.

### `cargo-vet` (`v0.10.4`) & Cooldowns
- Use `cargo vet` (`safe-to-deploy`, `safe-to-run`, `ub-risk-*`) for cryptographic supply-chain delta audits on third-party crate updates; catches zero-day malicious crate releases before RustSec advisories exist.
- Where Rust `1.100+` resolver cooldowns (`min-publish-age`) are configured in repo Cargo config, preserve them on dependency upgrades.

### Unused Dependencies (`cargo-machete` vs `cargo-udeps`)
- **Fast stable PR gate:** `cargo machete` (`v0.10.1`, `MIT`) scans `Cargo.toml` on stable Rust in milliseconds. Because it uses source heuristics, configure `[package.metadata.cargo-machete] ignored = [...]` for proc-macro, build-only, or link-side-effect crates rather than deleting live deps blindly.
- **Compiler-accurate periodic gate:** `cargo +nightly udeps --workspace --all-targets` (`v0.1.61`) inspects compiler build artifacts and eliminates macro/renamed-crate false positives, at the cost of nightly + full compile time.

## 3. Architecture Boundaries, Feature Matrix & SemVer

### Intra-Crate Module Cycles (`cargo-modules` `v0.28.0`)
```bash
cargo modules dependencies --acyclic --lib
cargo modules orphans
```
- Cargo enforces crate-level DAG acyclicity at compile time (`Tier A`), but allows tangled circular imports inside a single crate. Run `cargo-modules --acyclic` to catch intra-crate cycles and `orphans` to flag dead source files.
- Note: `cargo-modules` is `MPL-2.0` (fine as a standalone dev/CI CLI; never vendor its source into MIT packages).

### Feature Combinatorics & MSRV (`cargo-hack` `v0.6.47`)
```bash
cargo hack check --each-feature --no-dev-deps
cargo hack check --feature-powerset --depth 2 --no-dev-deps
```
- Catches broken `--no-default-features` builds and missing `#[cfg(feature = "...")]` imports that default `cargo check` misses.
- **Powerset cap:** Full `--feature-powerset` grows as `2^n`; always cap with `--depth 2` (or `--skip` / `--group-features`) on crates with `> 8` features.
- **Retired tool:** Do not adopt stale `cargo-unused-features` (unmaintained since early 2025; only checks compilation and silently breaks runtime-selected features like TLS backends). Prefer `cargo-hack` + `cargo-machete` + `cargo-deny`.
- Verify declared `rust-version` (MSRV) with `cargo hack --rust-version check` when configured.

### Public API SemVer (`cargo-semver-checks` `v0.52.0`)
```bash
cargo semver-checks check-release
```
- **Release-status switch:**
  - `pre-release`: skip `cargo-semver-checks` and public-API freeze gates.
  - `released`: run `cargo-semver-checks` on every public library crate PR. Pair with `#[non_exhaustive]` on evolving public enums and structs (anti-Hyrum defense).
- **Known static ceiling:** `cargo-semver-checks` proves source-plane API compatibility via `rustdoc` JSON, but cannot catch pure behavioral breaking changes, runtime protocol changes, or subtle MSRV/macro expansions -- pair with integration tests.

### Workspace Hygiene, Monorepo Splits & Nested Cargo
- **`cargo-hakari` in a symlinked temp mirror:** Never run `cargo hakari` directly inside an active build tree where mutating `Cargo.lock` mtimes races concurrent Cargo builds; execute it inside a **symlinked temporary mirror** and apply verified diffs atomically.
- **`xtask` invocation:** Invoke workspace automation via `cargo run --bin xtask` rather than `-p xtask` to avoid package-name ambiguity and unnecessary feature resolution.
- **Nested Cargo Subprocesses & `sccache`:** Before spawning nested `cargo` subprocesses from tests or `xtask`, strip inherited `CARGO_*` environment variables (via a small env-sanitizing command helper) so parent build settings do not trigger full dependency rebuild cascades across crates. Relativize C/C++ `OUT_DIR` paths in `-sys` build scripts so `sccache` hits reliably across worktrees.
- **Split uncached `cargo check` from JS `turbo typecheck`:** In Rust + JS/TS monorepos, keep `cargo check` separate from JS `turbo typecheck` tasks lacking a shared `CARGO_TARGET_DIR` so JS-only worktrees do not trigger cold-compile storms and severe host load spikes.

## 4. Quick-Reference Tool & Mode Matrix

| Tool | Defect Class | Mode | Critical Gotcha |
| :--- | :--- | :---: | :--- |
| `cargo clippy` | Panics, async lock holds, large futures, unsafe docs, OS leaks | `V0` | Never blanket-deny `pedantic`/`nursery`; prefer `#[expect]`; run `--target x86_64-pc-windows-gnu` on Linux |
| `cargo fmt --check` | Formatting drift | `V0` | Avoid nightly-only `rustfmt.toml` options in stable CI |
| `cargo audit --file <tmp>/Cargo.lock` | Known RustSec advisories / yanked crates | `V0` (`--no-fetch`) / `V1` | Copy untrusted `Cargo.lock` to an isolated temp dir and run outside the untrusted repo (so local `.cargo/config.toml` cannot hijack tooling); bare `cargo audit` can run `cargo update` |
| `cargo deny` | Licenses, duplicate majors, banned crates/sources | `V0` (`--offline`) | Pin `targets = [...]` and explicit license `allow` list |
| `cargo vet` | Unaudited third-party crate diffs (0-day supply chain) | `V0` | Needs initial exemptions + trusted org audit imports |
| `cargo machete` / `udeps` | Unused `Cargo.toml` deps | `V0` | `machete` is heuristic; `udeps` needs nightly compile |
| `cargo modules` | Intra-crate module cycles & orphan files | `V0` | `MPL-2.0` CLI; workspace crate splits remain stronger |
| `cargo hack` | Broken `--no-default-features` / feature combos | `V0` | Always cap `--feature-powerset` with `--depth 2` |
| `cargo semver-checks` | Public Rust API SemVer breaks | `V0` (`released`) | Skip in `pre-release`; misses pure behavioral breaks |

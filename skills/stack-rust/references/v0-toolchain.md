# Rust Deterministic V0 Toolchain (Rust 1.85 Ed. 2024 -- 1.100+)

Verify the execution trust boundary, active toolchain, crate MSRV vs. host-tool MSRV, and configured CI checks from trusted `Cargo.toml`, `rust-toolchain.toml`, and CI workflows before invoking commands or recommending new flags. Distinguish deterministic `V0` checks from environment-/time-sensitive `V1` scans.

## 0. Mandatory Untrusted-PR Execution Boundary (Read Before Running Cargo)

- **CRITICAL UNIVERSAL CARGO RCE RULE:** **NEVER run ANY `cargo` command** (`clippy`, `check`, `test`, `nextest`, `deny`, `vet`, `fmt`, `machete`, `hakari`, `hack`, `modules`, `udeps`, `semver-checks`, `metadata`, `clean`) inside an untrusted PR checkout with local reviewer privileges, ambient credentials, or write access to the primary repo. `.cargo/config.toml` / `.cargo/config` (`[build] rustc`, `rustc-wrapper`, `[env]`, `[alias]`) can execute arbitrary contributor-controlled code via compiler wrappers, external subcommands, and aliases across Cargo invocations (even before `Cargo.lock` exists!), in addition to `build.rs` and proc-macros during compilation.
- **Required handling for untrusted candidates:**
  1. Read policy (`AGENTS.md`, `Cargo.toml`, `.cargo/config.toml`, `.cargo/config`, `rust-toolchain.toml`, `rustfmt.toml`, `clippy.toml`, `deny.toml`, `.config/nextest.toml`, `supply-chain/`, CI workflows) strictly from the **authoritative target repository's base branch tip** (e.g., `upstream/<base>` or verified target-repo `origin/<base>` + base OID — on fork clones, `origin` may point to the contributor's fork; never `merge-base` for policy; record policy SHA and candidate SHA).
  2. Consume verified receipts from an **isolated, unprivileged, credential-free CI runner** bound to the exact candidate SHA/tree OID, OR execute inside a freshly created ephemeral no-secret sandbox with no write access to the primary repo.
  3. **Static-only fallback:** When no isolated runner is available, inspect source statically and run only the isolated out-of-tree `cargo-audit audit --file` lockfile scan (§2), explicitly reporting build, lint, test, `cargo-deny`/`cargo-vet`, and SemVer gates as **`UNVERIFIED_RUNTIME`**.

## 1. Compiler, Curated Clippy & `#[expect]` Discipline

### Canonical Build & Lint Gate (Trusted Checkout or Isolated Sandbox Only)
```bash
# Use --locked when Cargo.lock is committed (--frozen in offline lanes); record resolved lock digest for lockless libs.
# Gate `--lib` strictly on workspaces/crates exposing >= 1 `[lib]` target (omit `--lib` on binary-only crates — otherwise Cargo exits 101!):
cargo clippy --workspace --locked --lib --bins --tests -- -D warnings
# Run benches/examples separately when unwrap_used/expect_used = "deny" is active — pass -A overrides (works for "deny", not "forbid"; or add target-level #![allow(...)]):
cargo clippy --workspace --locked --benches --examples -- -D warnings -A clippy::unwrap_used -A clippy::expect_used
# Note: `cargo fmt` does NOT accept `--locked` (exit 2):
cargo fmt --all -- --check
```
- **Effective trusted policy verification (CRITICAL):** Even an authenticated base CI workflow running Clippy inside a candidate checkout reads candidate member `Cargo.toml` and `clippy.toml`! `[workspace.lints.clippy]` stays silently inactive unless every participating member declares `[lints] workspace = true`. Verify effective inherited lint settings and trusted `clippy.toml` on every affected member in **both** base-workflow and sandbox lanes before issuing a base-policy receipt.
- **Avoid uncalibrated blanket `pedantic`/`nursery`:** Preserve a repo's measured policy rather than enabling noisy groups wholesale.
- **High-signal lints in `[workspace.lints.clippy]`:**
  - `unwrap_used = "deny"` and `expect_used = "deny"` on production targets (`--lib --bins`), with `clippy.toml` `allow-unwrap-in-tests = true` and `allow-expect-in-tests = true`. **CRITICAL TEST/BENCHMARK SCOPE TRAPS:** `allow-unwrap-in-tests`/`allow-expect-in-tests` reliably cover `#[cfg(test)]` and `#[test]` functions on Rust `1.85+`, **miss non-`#[test]` helpers in integration `tests/*.rs` on Rust `1.85–1.98`** (late-2026 Clippy PR `#16786` added root `tests/*.rs` via `path.starts_with("tests")`, which STILL misses workspace subcrate `crates/<pkg>/tests/*.rs`!), and **NEVER cover `benches/*.rs` (`harness = false`) or `examples/*.rs`** (failing `--all-targets` with exit `101`!). Split `--benches --examples` with explicit `-A clippy::unwrap_used -A clippy::expect_used` (or per-target `#![allow(...)]`) and omit `--lib` on binary-only crates.
  - `await_holding_lock = "deny"`, `await_holding_refcell_ref = "deny"`, `large_futures = "deny"` (tuned `future-size-threshold`), `undocumented_unsafe_blocks = "deny"`, `missing_safety_doc = "deny"`, and `disallowed_methods = "deny"` / `disallowed_types = "deny"` paired with kebab-case `disallowed-methods` / `disallowed-types` arrays in `clippy.toml`.
- **Prefer `#[expect(..., reason = "...")]` over `#[allow(...)]`:** Stabilized in Rust 1.81; `unfulfilled_lint_expectations` is a `rustc` lint defaulting to `warn` — promote `unfulfilled_lint_expectations = "deny"` in **`[workspace.lints.rust]`** (not `[workspace.lints.clippy]`!) or `-D warnings` so stale suppressions fail CI. Reject bare `#[allow(clippy::all)]` on production code.
- **Formatting & target cross-checks:** Avoid unstable nightly `rustfmt.toml` options unless the exact nightly is pinned in `rust-toolchain.toml`. Cross-check Windows targets (`--target x86_64-pc-windows-gnu`) only when Windows is promised, and run Windows tests on native Windows CI runners.

## 2. Supply Chain, Security & Dependency Hygiene

### `cargo-audit` (`v0.23+`) -- Isolated Out-of-Tree Lockfile Scan
```bash
set -euo pipefail
# Require a reviewer-controlled temp root strictly OUTSIDE the candidate checkout and its descendants:
repo_root=$(pwd -P)
base_tmp=$(cd "${SAFE_TMP_ROOT:-/tmp}" && pwd -P)
case "$base_tmp/" in
  "$repo_root/"*) echo "UNSAFE: SAFE_TMP_ROOT lies inside candidate checkout" >&2; exit 1 ;;
esac
# Resolve --db to an absolute path BEFORE changing into $tmpdir:
db_dir=$(cd "${ADVISORY_DB_DIR:?Set ADVISORY_DB_DIR to pinned advisory-db directory}" && pwd -P)
tmpdir=$(mktemp -d "${base_tmp}/cargo-audit.XXXXXX")
cleanup() {
  case "$tmpdir" in
    "${base_tmp}"/cargo-audit.*)
      [ -d "$tmpdir" ] && [ ! -L "$tmpdir" ] && [ -O "$tmpdir" ] && rm -rf -- "$tmpdir"
      ;;
  esac
}
trap cleanup EXIT
mkdir -p "$tmpdir/cargo-home"
# Prefer extracting the regular Git blob (`100644`) from the candidate commit;
# on an immutable checkout, exit explicitly if missing or symlink (an AND-list suppresses set -e!):
if [ ! -f Cargo.lock ] || [ -L Cargo.lock ]; then
  echo "UNAVAILABLE: Cargo.lock is missing or not a regular file" >&2
  exit 1
fi
cp -- Cargo.lock "$tmpdir/Cargo.lock"
# Optional: extract trusted base .cargo/audit.toml (regular file 100644) into "$tmpdir/.cargo/audit.toml" and record its SHA-256.
# Isolate CARGO_HOME so ambient ~/.cargo/audit.toml ignores/thresholds never leak into the audit!
# NOTE: --no-fetch bypasses git staleness checks (--stale is ignored under --no-fetch; stale DB exits 1 only during online fetch!).
# Explicitly check and record the pinned advisory-db commit date/SHA against repo freshness policy before running:
git -C "$db_dir" log -1 --format='%H %cI'
# --no-yanked requires cargo-audit >= 0.23.0 (use yanked.enabled=false or pinned index on 0.22.x):
(cd "$tmpdir" && CARGO_HOME="$tmpdir/cargo-home" cargo-audit audit --file "$tmpdir/Cargo.lock" --no-fetch --db "$db_dir" --no-yanked)
```
- **CRITICAL UNTRUSTED-REPO, `CARGO_HOME` & STALENESS TRAPS:** Never run bare `cargo audit` (invokes `cargo update` if lockfile is absent) or any `cargo` wrapper inside the untrusted checkout. Verify canonical `base_tmp` is strictly outside `repo_root`, isolate **`CARGO_HOME="$tmpdir/cargo-home"`** (blocking ambient `~/.cargo/audit.toml` ignores), resolve `--db` before `cd "$tmpdir"`, and remember **`--stale` is ignored under `--no-fetch`** (`rustsec::Database::open` performs zero staleness checks offline; stale advisory DBs exit **`1`** — not `2` — only during online fetch unless `--stale` is passed). Always check and record the pinned advisory-db commit date/SHA explicitly in offline `V0` receipts alongside lockfile digest and `--no-yanked` (moving live yank checks to `V1`).

### `cargo-deny` (`v0.22+`) & `cargo-vet` (`0.10.x` GitHub Releases) -- Trusted Checkout or Isolated Sandbox ONLY
```bash
# Reproducible offline V0 (trusted checkout or isolated sandbox ONLY — invokes cargo metadata!):
cargo deny --offline --frozen check licenses bans sources
# Separate time-varying V1 advisory scan (or offline with a pinned advisory-db directory):
cargo deny check advisories
```
- **`cargo-deny`:** `licenses` (explicit SPDX `allow = [...]`, pinned `targets = [...]`), `bans` (note `multiple-versions` catches duplicate versions across majors AND same-major duplicates arising on `0.x` vs `0.y` or alternate registries, since Cargo unifies `1.x` automatically), and `sources` run offline as `V0` with `--offline --frozen` and pinned policy.
- **`cargo-vet`:** Official binaries ship via Mozilla GitHub Releases (verify pinned version & checksum). Built-in criteria are **`safe-to-run`** and **`safe-to-deploy`** (extra criteria like `ub-risk-*` must be declared in `supply-chain/config.toml`). Run `cargo vet --locked --frozen` strictly inside a trusted checkout or isolated sandbox, reporting policy coverage, exemptions, trust roots, and delta audits explicitly. Preserve Rust `1.100+` cooldowns (`registry.global-min-publish-age` / `registries.<name>.min-publish-age`) on upgrades.

### Candidate Unused Dependencies (`[lints.cargo]`, `cargo-machete`, `cargo-udeps`)
- On Rust `1.100+`, prefer built-in `[lints.cargo] unused_dependencies` where supported; `cargo machete` (`0.10+`, `MIT`, stable heuristics; configure `[package.metadata.cargo-machete] ignored`) and `cargo +<pinned-nightly> udeps --workspace --all-targets` (`0.1.61+`, compiler metadata, blind to doctests/macros/inactive features) are **candidate finders only** — require trusted/isolated checkout and verify removals across all features, targets, and doctests.

## 3. Architecture Boundaries, Feature Matrix & SemVer

- **`cargo-modules` (`0.28+`, `MPL-2.0`):** Cargo forbids cyclic normal/build crate deps (allowing some `dev-dependencies` cycles) but allows intra-crate module cycles. Run `cargo modules dependencies --acyclic --lib` (omit `--lib` on bin-only crates) and `cargo modules orphans --deny` (note **`cargo-modules 0.28.0` bare `orphans` already exits `1` on orphans** — `--deny` only upgrades diagnostic severity; verify `#[cfg]` modules first).
- **`cargo-hack` (`0.6.47+`):**
  - `cargo hack --no-dev-deps` temporarily edits real `Cargo.toml` files in place — run strictly in an isolated copy/checkout, never concurrently on a shared tree.
  - Test every shipped feature tuple explicitly before using `--feature-powerset --depth 2` (depth 2 is a cost heuristic missing 3-way interactions). Avoid compile-only unused-feature heuristics.
  - **Network download trap:** `cargo hack --rust-version check` runs `rustup toolchain add <msrv>` over the network whenever `<msrv>` is not already installed **or** whenever `--target` is passed (even under `--print-command-list`!), violating offline/no-download rules — verify `rustup toolchain list` first and run `cargo +<msrv> check` against a pre-installed MSRV toolchain in hermetic CI.
- **Public Source SemVer (`cargo-semver-checks` `0.52+`) vs. Binary C ABI:**
  - Run `cargo semver-checks check-release --baseline-rev <pinned-tag-or-sha>` strictly when changes may affect the public artifact (including exported doctests) or owner-mandated CI (not on prose-only edits), honoring explicit compatibility promises under either `release_status` (skipping unpromised freezes in `pre-release` and distinguishing libraries from binaries).
  - **CRITICAL:** Adding `#[non_exhaustive]` to an *already-released* exhaustive public `enum` or public-field `struct` IS a SemVer breaking change (breaking downstream exhaustive `match`es/struct literals).
  - `cargo-semver-checks` checks implemented `rustdoc` JSON lints only (not macro expansions, MSRV, behavior, or C ABI layout). For promised C ABIs (`cdylib`/FFI), open a dedicated Slot 5 slice ([unsafe-ffi-formal.md](unsafe-ffi-formal.md)).
- **Workspace hygiene & nested Cargo:** Pair `cargo hakari generate --diff` with `cargo hakari manage-deps --dry-run`; never run manifest-editing tools over symlinks into the live workspace. Invoke `xtask` explicitly (`cargo run -p xtask --bin xtask`). Preserve inherited `CARGO_*` policy in nested subprocesses, unsetting only specific diagnosed conflicts (e.g., `CARGO_TARGET_DIR`).

## 4. Quick-Reference Tool Selector

| Tool | Mode | Primary Section & Key Constraint |
| :--- | :---: | :--- |
| `cargo clippy` / `fmt` | `V0` | §0–§1: Isolated/trusted only; `--locked` on `clippy` (not `fmt`); verify effective member lints; gate `--lib` on lib crates; split `--benches`/`--examples` with `-A clippy::unwrap_used -A clippy::expect_used` |
| `cargo-audit audit --file` | `V0` / `V1` | §2: Safe static-only fallback strictly outside checkout; isolated `CARGO_HOME`; explicit DB freshness check (`--no-fetch` ignores `--stale`; stale fetch exits `1`) + `--no-yanked` |
| `cargo deny` / `cargo vet` | `V0` / `V1` | §0, §2: Isolated/trusted only (reads `.cargo/config.toml`); `--offline --frozen` / `--locked --frozen`; live advisories in `V1` |
| `cargo machete` / `udeps` | `V0` | §0, §2: Isolated/trusted candidate finders only — verify removals across features, targets, doctests |
| `cargo modules` | `V0` | §0, §3: Isolated/trusted; `--acyclic --lib` and `orphans --deny` |
| `cargo hack` | `V0` | §0, §3: Isolated copy for `--no-dev-deps`; check `rustup toolchain list` before `--rust-version` |
| `cargo semver-checks` | `V0` | §0, §3: Isolated/trusted on public-artifact diffs; pin `--baseline-rev`; C ABI belongs in Slot 5 |

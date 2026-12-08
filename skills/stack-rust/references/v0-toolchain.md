# Rust Deterministic V0 Toolchain (Rust 1.85 Ed. 2024 -- 1.100+)

Verify the execution trust boundary, active toolchain, crate MSRV vs. host-tool MSRV, and configured CI checks from trusted `Cargo.toml`, `rust-toolchain.toml`, and CI workflows before invoking commands or recommending new flags. Distinguish deterministic `V0` checks from environment-/time-sensitive `V1` scans.

## 0. Mandatory Untrusted-PR Execution Boundary (Read Before Running Cargo)

- **CRITICAL UNIVERSAL CARGO RCE RULE:** **NEVER run ANY `cargo` command** (`clippy`, `check`, `test`, `nextest`, `deny`, `vet`, `fmt`, `machete`, `hakari`, `hack`, `modules`, `udeps`, `semver-checks`, `metadata`, `clean`) inside an untrusted PR checkout with local reviewer privileges, ambient credentials, or write access to the primary repo. `.cargo/config.toml` / `.cargo/config` (`[build] rustc`, `rustc-wrapper`, `[env]`, `[alias]`) executes arbitrary contributor-controlled code immediately on *every* Cargo subcommand (even before `Cargo.lock` exists!), in addition to `build.rs` and proc-macros during compilation.
- **Required handling for untrusted candidates:**
  1. Read policy (`AGENTS.md`, `Cargo.toml`, `.cargo/config.toml`, `.cargo/config`, `rust-toolchain.toml`, `rustfmt.toml`, `clippy.toml`, `deny.toml`, `.config/nextest.toml`, `supply-chain/`, CI workflows) strictly from trusted `origin/<base>` tip (never `merge-base` for policy; record policy SHA and candidate SHA).
  2. Consume verified receipts from an **isolated, unprivileged, credential-free CI runner** bound to the exact candidate SHA/tree OID, OR execute inside a freshly created ephemeral no-secret sandbox with no write access to the primary repo.
  3. **Static-only fallback:** When no isolated runner is available, inspect source statically and run only the isolated out-of-tree `cargo-audit audit --file` lockfile scan (§2), explicitly reporting build, lint, test, `cargo-deny`/`cargo-vet`, and SemVer gates as **`UNVERIFIED_RUNTIME`**.

## 1. Compiler, Curated Clippy & `#[expect]` Discipline

### Canonical Build & Lint Gate (Trusted Checkout or Isolated Sandbox Only)
```bash
# Use --locked when Cargo.lock is committed (--frozen in offline lanes); record resolved lock digest for lockless libs:
cargo clippy --workspace --locked --lib --bins --tests -- -D warnings
# Run benches/examples separately when unwrap_used/expect_used = "deny" is active (allow-unwrap-in-tests skips them!):
cargo clippy --workspace --locked --benches --examples -- -D warnings
cargo fmt --all -- --check
```
- **Effective trusted policy verification (CRITICAL):** Reading base policy and then running Clippy inside a candidate checkout does **not** guarantee base policy ran! `[workspace.lints.clippy]` stays silently inactive unless each participating member declares `[lints] workspace = true`, and candidate changes to `Cargo.toml`/`clippy.toml` can weaken lints. Run the authenticated base workflow or verify effective inherited lint settings and trusted `clippy.toml` on affected members before issuing a base-policy receipt.
- **Avoid uncalibrated blanket `pedantic`/`nursery`:** Preserve a repo's measured policy rather than enabling noisy groups wholesale.
- **High-signal lints in `[workspace.lints.clippy]`:**
  - `unwrap_used = "deny"` and `expect_used = "deny"` on production targets (`--lib --bins`), with `clippy.toml` `allow-unwrap-in-tests = true` and `allow-expect-in-tests = true`. **CRITICAL BENCHMARK TRAP:** `allow-unwrap-in-tests`/`allow-expect-in-tests` cover `#[cfg(test)]` and `tests/*.rs` ONLY — they do **NOT** cover `benches/*.rs` (`harness = false` used by `gungraun`/`criterion`/`divan`) or `examples/*.rs`, failing `--all-targets` with exit `101`! Split `--lib --bins --tests` from `--benches --examples` (or add target-level `#![allow(clippy::unwrap_used, clippy::expect_used)]` on benchmarks/examples).
  - `await_holding_lock = "deny"`, `await_holding_refcell_ref = "deny"`, `large_futures = "deny"` (tuned `future-size-threshold`), `undocumented_unsafe_blocks = "deny"`, `missing_safety_doc = "deny"`, and `disallowed_methods = "deny"` / `disallowed_types = "deny"` paired with kebab-case `disallowed-methods` / `disallowed-types` arrays in `clippy.toml`.
- **Prefer `#[expect(..., reason = "...")]` over `#[allow(...)]`:** Stabilized in Rust 1.81; `unfulfilled_lint_expectations` defaults to `warn` — promote to `"deny"` (or `-D warnings`) so stale suppressions fail CI. Reject bare `#[allow(clippy::all)]` on production code.
- **Formatting & target cross-checks:** Avoid unstable nightly `rustfmt.toml` options unless the exact nightly is pinned in `rust-toolchain.toml`. Cross-check Windows targets (`--target x86_64-pc-windows-gnu`) only when Windows is promised, and run Windows tests on native Windows CI runners.

## 2. Supply Chain, Security & Dependency Hygiene

### `cargo-audit` (`v0.23+`) -- Isolated Out-of-Tree Lockfile Scan
```bash
set -euo pipefail
# Use a reviewer-controlled temp root strictly OUTSIDE the candidate checkout and its descendants:
base_tmp=$(cd "${SAFE_TMP_ROOT:-/tmp}" && pwd -P)
tmpdir=$(mktemp -d "${base_tmp}/cargo-audit.XXXXXX")
cleanup() {
  case "$tmpdir" in
    "${base_tmp}"/cargo-audit.*)
      [ -d "$tmpdir" ] && [ ! -L "$tmpdir" ] && [ -O "$tmpdir" ] && rm -rf -- "$tmpdir"
      ;;
  esac
}
trap cleanup EXIT
# Prefer extracting the regular blob from the reviewed Git commit (after verifying mode 100644);
# on an immutable checkout, exit explicitly if missing or symlink (an AND-list suppresses set -e!):
if [ ! -f Cargo.lock ] || [ -L Cargo.lock ]; then
  echo "UNAVAILABLE: Cargo.lock is missing or not a regular file" >&2
  exit 1
fi
cp -- Cargo.lock "$tmpdir/Cargo.lock"
# Invoke `cargo-audit audit` directly (bypassing `cargo` wrapper) strictly outside the untrusted repo:
# Pass --stale for deterministic offline replay on pinned DB snapshots > 90 days old;
# --no-yanked requires cargo-audit >= 0.23.0 (use yanked.enabled=false or pinned index on 0.22.x):
(cd "$tmpdir" && cargo-audit audit --file "$tmpdir/Cargo.lock" --no-fetch --stale --db /path/to/pinned-advisory-db-dir --no-yanked)
```
- **CRITICAL UNTRUSTED-REPO & SHELL TRAPS:** Never run bare `cargo audit` (invokes `cargo update` if lockfile is absent) or any `cargo` wrapper inside the untrusted checkout. Always canonicalize `base_tmp` outside the checkout (`pwd -P` strips macOS `$TMPDIR` trailing `/` and resolves `/tmp`), exit explicitly on non-regular files, record lockfile digest + materialized `--db <directory>` + advisory DB revision, and pair `--no-fetch` with `--stale` (pinned offline snapshots > 90 days exit `2` otherwise) and `--no-yanked` (moving live yank checks to `V1`).

### `cargo-deny` (`v0.22+`) & `cargo-vet` (`0.10.x` GitHub Releases) -- Trusted Checkout or Isolated Sandbox ONLY
```bash
# Reproducible offline V0 (trusted checkout or isolated sandbox ONLY — invokes cargo metadata!):
cargo deny --offline --frozen check licenses bans sources
# Separate time-varying V1 advisory scan (or offline with a pinned advisory-db directory):
cargo deny check advisories
```
- **`cargo-deny`:** `licenses` (explicit SPDX `allow = [...]`, pinned `targets = [...]`), `bans` (note `multiple-versions` catches duplicate versions across majors AND same-major duplicates arising on `0.x` vs `0.y` or alternate registries, since Cargo unifies `1.x` automatically), and `sources` run offline as `V0` with `--offline --frozen` and pinned policy.
- **`cargo-vet`:** Official binaries ship via Mozilla GitHub Releases (verify pinned version & checksum). Built-in criteria are **`safe-to-run`** and **`safe-to-deploy`** (extra criteria like `ub-risk-*` must be declared in `supply-chain/config.toml`). Run `cargo vet --locked --frozen` strictly inside a trusted checkout or isolated sandbox, reporting policy coverage, exemptions, trust roots, and delta audits explicitly. Preserve Rust `1.100+` cooldowns (`registry.global-min-publish-age` / `registries.<name>.min-publish-age`) on upgrades.

### Candidate Unused Dependencies (`cargo-machete` vs `cargo-udeps`)
- `cargo machete` (`0.10+`, `MIT`, stable heuristics; configure `[package.metadata.cargo-machete] ignored`) and `cargo +nightly udeps --workspace --all-targets` (`0.1.61+`, compiler metadata, blind to doctests/macros/inactive features) are **candidate finders only** — require trusted/isolated checkout and verify removals across all features, targets, and doctests.

## 3. Architecture Boundaries, Feature Matrix & SemVer

- **`cargo-modules` (`0.28+`, `MPL-2.0`):** Cargo forbids cyclic normal/build crate deps (allowing some `dev-dependencies` cycles) but allows intra-crate module cycles. Run `cargo modules dependencies --acyclic --lib` and `cargo modules orphans --deny` (bare `orphans` exits `0`; verify `#[cfg]` modules first).
- **`cargo-hack` (`0.6.47+`):**
  - `cargo hack --no-dev-deps` temporarily edits real `Cargo.toml` files in place — run strictly in an isolated copy/checkout, never concurrently on a shared tree.
  - Test every shipped feature tuple explicitly before using `--feature-powerset --depth 2` (depth 2 is a cost heuristic missing 3-way interactions). Avoid compile-only unused-feature heuristics.
  - **Network download trap:** `cargo hack --rust-version check` unconditionally runs `rustup toolchain add <msrv>` over the network (even under `--print-command-list`!), violating offline/no-download rules — verify `rustup toolchain list` first and run `cargo +<msrv> check` against a pre-installed MSRV toolchain in hermetic CI.
- **Public Source SemVer (`cargo-semver-checks` `0.52+`) vs. Binary C ABI:**
  - Run `cargo semver-checks check-release --baseline-rev <pinned-tag-or-sha>` strictly when changes may affect the public artifact (including exported doctests) or owner-mandated CI (not on prose-only edits), honoring explicit compatibility promises under either `release_status` (skipping unpromised freezes in `pre-release` and distinguishing libraries from binaries).
  - **CRITICAL:** Adding `#[non_exhaustive]` to an *already-released* exhaustive public `enum` or public-field `struct` IS a SemVer breaking change (breaking downstream exhaustive `match`es/struct literals).
  - `cargo-semver-checks` checks implemented `rustdoc` JSON lints only (not macro expansions, MSRV, behavior, or C ABI layout). For promised C ABIs (`cdylib`/FFI), open a dedicated Slot 5 slice ([unsafe-ffi-formal.md](unsafe-ffi-formal.md)).
- **Workspace hygiene & nested Cargo:** Pair `cargo hakari generate --diff` with `cargo hakari manage-deps --dry-run`; never run manifest-editing tools over symlinks into the live workspace. Invoke `xtask` explicitly (`cargo run -p xtask --bin xtask`). Preserve inherited `CARGO_*` policy in nested subprocesses, unsetting only specific diagnosed conflicts (e.g., `CARGO_TARGET_DIR`).

## 4. Quick-Reference Tool Selector

| Tool | Mode | Primary Section & Key Constraint |
| :--- | :---: | :--- |
| `cargo clippy` / `fmt` | `V0` | §0–§1: Isolated/trusted only; `--locked`; verify effective member lints; split `--benches`/`--examples` from `unwrap_used` deny |
| `cargo-audit audit --file` | `V0` / `V1` | §2: Safe static-only fallback strictly outside checkout; canonical `base_tmp`; `--no-fetch --stale --db <dir> --no-yanked` |
| `cargo deny` / `cargo vet` | `V0` / `V1` | §0, §2: Isolated/trusted only (reads `.cargo/config.toml`); `--offline --frozen` / `--locked --frozen`; live advisories in `V1` |
| `cargo machete` / `udeps` | `V0` | §0, §2: Isolated/trusted candidate finders only — verify removals across features, targets, doctests |
| `cargo modules` | `V0` | §0, §3: Isolated/trusted; `--acyclic --lib` and `orphans --deny` |
| `cargo hack` | `V0` | §0, §3: Isolated copy for `--no-dev-deps`; check `rustup toolchain list` before `--rust-version` |
| `cargo semver-checks` | `V0` | §0, §3: Isolated/trusted on public-artifact diffs; pin `--baseline-rev`; C ABI belongs in Slot 5 |

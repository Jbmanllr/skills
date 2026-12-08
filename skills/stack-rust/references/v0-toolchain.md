# Rust Deterministic V0 Toolchain (Rust 1.85 Ed. 2024 -- 1.100+)

Verify the execution trust boundary, active toolchain, crate MSRV vs. host-tool MSRV, and configured CI checks from `Cargo.toml`, `rust-toolchain.toml`, and CI workflows before invoking commands or recommending new flags.

## 0. Mandatory Untrusted-PR Execution Boundary (Read Before Running Cargo)

- **CRITICAL BUILD-TIME RCE RULE:** `cargo clippy`, `cargo check`, `cargo test`, `cargo nextest`, `cargo hack`, `cargo modules`, `cargo udeps`, and `cargo semver-checks` compile and execute candidate `build.rs` scripts and procedural macros. **NEVER** run them directly on untrusted PR code with local reviewer privileges, ambient credentials, or write access to the primary repository.
- **Required handling for untrusted candidates:**
  1. Read policy (`AGENTS.md`, `clippy.toml`, `deny.toml`, CI workflows) strictly from trusted `origin/<base>` (recording base policy SHA and candidate SHA).
  2. Consume verified receipts from an **isolated, unprivileged, credential-free CI runner** bound to the exact candidate SHA/tree OID, OR execute inside a freshly created ephemeral no-secret sandbox with no write access to the primary repo.
  3. **Static-only fallback:** When no isolated runner is available, inspect source statically and run only the isolated out-of-tree `cargo audit --file` lockfile scan (§2), explicitly reporting build, lint, test, and SemVer gates as **`UNVERIFIED`**.

## 1. Compiler, Curated Clippy & `#[expect]` Discipline

### Canonical Build & Lint Gate (Trusted Checkout or Isolated Sandbox Only)
```bash
cargo clippy --workspace --all-targets -- -D warnings
cargo fmt --all -- --check
```
- **Workspace lint inheritance:** Settings under `[workspace.lints.clippy]` stay silently inactive unless each participating member crate declares `[lints] workspace = true` in its `Cargo.toml`. Verify effective lint configuration on a representative member before trusting a green run.
- **Avoid uncalibrated blanket `pedantic`/`nursery`:** Both groups churn across compiler releases and often add noisy review warnings; preserve a repository's already-measured policy where effective, and treat any false-positive budget (e.g., Tricorder-style warning calibration) as a locally measured project policy rather than a universal constant.
- **High-signal lints to enable in `[workspace.lints.clippy]`:**
  - `unwrap_used = "deny"` and `expect_used = "deny"` in production crates (allow in tests via `clippy.toml` `allow-unwrap-in-tests = true` and `allow-expect-in-tests = true`).
  - `await_holding_lock = "deny"` and `await_holding_refcell_ref = "deny"` to catch async lock/borrow holds across `.await`.
  - `large_futures = "deny"` (with tuned `future-size-threshold` in `clippy.toml`) to surface oversized async state machines.
  - `undocumented_unsafe_blocks = "deny"` and `missing_safety_doc = "deny"` so `unsafe` surfaces carry explicit safety contracts.
  - `disallowed_methods = "deny"` / `disallowed_types = "deny"` in Cargo lints paired with kebab-case `disallowed-methods = [...]` / `disallowed-types = [...]` arrays in `clippy.toml` (configuring `clippy.toml` lists alone does NOT activate the lints).
- **Prefer `#[expect(..., reason = "...")]` over `#[allow(...)]`:**
  - `#[expect(...)]` stabilized in Rust 1.81 (independent of Edition 2024). By default, `rustc` treats `unfulfilled_lint_expectations` as a **warning** (not an error); promote it to `"deny"` (or compile with `-D warnings`) in CI so stale suppressions fail automatically.
  - Reject bare `#[allow(clippy::all)]` or undocumented `#[allow(...)]` suppressions on production code.
- **Formatting stability (`rustfmt`):** Avoid unstable nightly `rustfmt.toml` options (`imports_granularity`, `group_imports`) in stable-toolchain CI gates unless the exact nightly date is pinned in `rust-toolchain.toml`.
- **Supported target cross-checks:** Derive target triples from repository CI/manifests. Only when the crate promises a Windows target, cross-check OS-specific API leaks early (e.g., `cargo clippy --target x86_64-pc-windows-gnu` on Linux) and run tests on native Windows CI runners rather than Wine emulation.

## 2. Supply Chain, Security & Dependency Hygiene

### `cargo-audit` (`v0.23.0`) -- Isolated Out-of-Tree Lockfile Scan
```bash
set -euo pipefail
base_tmp="${TMPDIR:-/tmp}"
tmpdir=$(mktemp -d "${base_tmp}/cargo-audit.XXXXXX")
cleanup() {
  case "$tmpdir" in
    "${base_tmp}"/cargo-audit.*)
      [ -d "$tmpdir" ] && [ ! -L "$tmpdir" ] && [ -O "$tmpdir" ] && rm -rf -- "$tmpdir"
      ;;
  esac
}
trap cleanup EXIT
# Copy only a verified regular-file Cargo.lock (never follow an untrusted symlink):
test -f Cargo.lock && test ! -L Cargo.lock
cp -- Cargo.lock "$tmpdir/Cargo.lock"
# Run strictly OUTSIDE the untrusted repo so local .cargo/config.toml cannot hijack tooling:
(cd "$tmpdir" && cargo audit --file "$tmpdir/Cargo.lock" --no-fetch --db /path/to/pinned-advisory-db --no-yanked)
```
- **CRITICAL UNTRUSTED-REPO TRAP:** Never run bare `cargo audit` (which can invoke `cargo update` when no lockfile path is given) or run with the untrusted checkout as working directory (a malicious `.cargo/config.toml` can hijack Cargo). Copy verified regular-file `Cargo.lock` into a freshly created disposable directory owned by the process, verify canonical prefix/ownership before cleanup, and execute strictly from that directory.
- **Advisory DB & yank-check reproducibility:** `--no-fetch` alone does not pin inputs — identical lockfiles and advisory DBs can still disagree on yanked crates across cached registry indexes. For reproducible offline `V0`, pin both `--db <revision>` and the registry index (or pass `--no-yanked` and record that yank verification runs in a separate `V1` live scan).

### `cargo-deny` (`v0.22.3`)
```bash
# Reproducible offline V0 (prepopulated cache + pinned lockfile/policy):
cargo deny --offline --frozen check licenses bans sources
# Separate time-varying V1 advisory scan (or offline with a pinned advisory-db snapshot):
cargo deny check advisories
```
- `licenses`, `bans` (banned crates + `multiple-versions` detecting any duplicate crate versions, including multiple versions within the same major), and `sources` (untrusted registries/git deps) run offline as deterministic `V0` when given `--offline --frozen` and pinned policy. Record missing offline inputs rather than silently fetching.
- Configure `deny.toml` with an explicit SPDX `allow = [...]` list (not a weak blocklist) and pin target triples (`targets = [...]`) plus `Cargo.lock`.

### `cargo-vet` (GitHub Releases, e.g. `0.10.x`) & Resolver Cooldowns
- **Distribution & pinning:** `cargo-vet` publishes official binaries via Mozilla's GitHub Releases (do not assume every release tag is mirrored on crates.io); verify the pinned release version and binary checksum configured by the project.
- **Policy coverage vs. malware detection:** Built-in criteria are **`safe-to-run`** and **`safe-to-deploy`** (any extra criteria such as `ub-risk-*` must be explicitly declared and mapped in `supply-chain/config.toml`). `cargo vet --locked --frozen` enforces project audit-chain policy against trusted org imports, local audits, and exemptions — an exemption or imported audit satisfies the gate without fresh human review, so report policy coverage, active exemptions, trust roots, and human delta audits explicitly rather than claiming automatic zero-day detection.
- Where Rust `1.100+` resolver cooldowns (`registry.global-min-publish-age` or `registries.<name>.min-publish-age`) are configured, preserve them on dependency upgrades.

### Candidate Unused Dependencies (`cargo-machete` vs `cargo-udeps`)
- **Fast stable candidate scan:** `cargo machete` (`v0.10.1`, `MIT`) scans `Cargo.toml` heuristics on stable Rust; configure `[package.metadata.cargo-machete] ignored = [...]` for proc-macro, build-only, or link-side-effect crates.
- **Compiler-artifact candidate scan:** `cargo +nightly udeps --workspace --all-targets` (`v0.1.61`) inspects compiler metadata on nightly, but still has documented blind spots (such as crates used only by doctests, macros, or inactive features/targets). Treat both tools as candidate finders and verify removals across all supported features, targets, and doctests.

## 3. Architecture Boundaries, Feature Matrix & SemVer

### Intra-Crate Module Cycles (`cargo-modules` `v0.28.0`)
```bash
cargo modules dependencies --acyclic --lib
cargo modules orphans --deny   # bare `orphans` exits 0 with warnings; pass `--deny` to gate CI
```
- Cargo enforces crate-level DAG acyclicity on **normal and build dependencies** (while permitting some `dev-dependencies` cycles; inspect dev edges separately), and allows circular imports inside one crate. Run `cargo-modules --acyclic` for intra-crate cycles, and pass `--deny` on `orphans` only after confirming `#[cfg]` conditional modules are accounted for (otherwise label bare `orphans` advisory).
- License note: `cargo-modules` is `MPL-2.0` (fine as a standalone dev/CI CLI; preserve MPL file notices per project policy if any MPL files are ever redistributed).

### Feature Combinatorics & MSRV (`cargo-hack` `v0.6.47`)
```bash
# Run in an isolated checkout/copy when passing --no-dev-deps (temporarily edits Cargo.toml in place!):
cargo hack check --each-feature --no-dev-deps
cargo hack check --feature-powerset --depth 2 --no-dev-deps
```
- **Concurrent-tree edit hazard:** `cargo hack --no-dev-deps` temporarily modifies and restores real `Cargo.toml` files in place — never run it concurrently against a shared active build tree (use an isolated regular-file checkout/copy or omit `--no-dev-deps`).
- **Explicit shipped tuples & heuristic depth:** `cargo-hack` verifies compilation, not runtime behavior. Test every shipped/supported feature combination explicitly before applying any combinatorial sampling budget; treat `--depth 2` (or `--skip`/`--group-features`) on large feature sets (e.g., `> 8` features) as an optional CI cost heuristic — three-feature interactions escape depth 2. Avoid compilation-only unused-feature heuristics (such as `cargo-unused-features`) that cannot observe runtime-selected features like TLS backends.
- Verify declared crate `rust-version` (MSRV) with `cargo hack --rust-version check` when configured, keeping host analyzer toolchains separate from the tested crate MSRV.

### Public Source SemVer (`cargo-semver-checks` `v0.52.0`) vs. Binary C ABI
```bash
cargo semver-checks check-release --baseline-rev <pinned-tag-or-sha>
```
- **Pin baseline & scope:** Record the exact release baseline (`--baseline-rev` or pinned crate artifact, not a drifting "latest published"), target triple, feature set, and executed lint classes. Note that host tools (`cargo-semver-checks`, `cargo-deny`, `cargo-modules`) may require a newer host `rustc` than the analyzed crate's MSRV.
- **Release-status & `#[non_exhaustive]` breaking-change guard:**
  - Honor explicit compatibility promises under either `release_status`, and distinguish released public libraries from binaries.
  - `pre-release` (without an explicit freeze promise): skip public-API SemVer freeze gates.
  - `released` public libraries: run `cargo-semver-checks` on every PR. **CRITICAL:** Adding `#[non_exhaustive]` to an **existing released** exhaustive public `enum` or a `struct` with no private fields IS a SemVer breaking change (breaking downstream exhaustive `match` arms and struct literals). Apply `#[non_exhaustive]` when introducing a new type or during an owner-approved breaking major release; on existing types, compare against the prior interface and compile a representative downstream consumer.
- **Source lints != full SemVer != C ABI binary layout:** `cargo-semver-checks` checks only its implemented `rustdoc` JSON lints — uncovered field/parameter type changes, macro expansions, MSRV shifts, and behavioral/protocol changes require signature inspection plus a representative downstream compile/integration fixture. It does **NOT** check C ABI binary layout: for `cdylib`/FFI crates promising a C ABI, dispatch a dedicated Slot 5 slice ([unsafe-ffi-formal.md](unsafe-ffi-formal.md)) comparing public C headers/exported symbols and running a precompiled N-1 consumer against the candidate library, binding release provenance/attestation to that exact promoted artifact digest.

### Workspace Hygiene & Nested Cargo Subprocesses
- **No symlinked mutable mirrors (`cargo-hakari`):** For read-only drift checks, run `cargo hakari generate --diff`. When a tool must edit manifests or lockfiles, never run it over symlinks pointing into the live workspace (writes through symlinks mutate active files before review); copy regular files into a freshly created, ownership-verified temporary directory (or clean worktree), review diffs, and apply explicitly.
- **`xtask` invocation:** Select the configured workspace package and binary explicitly (e.g., `cargo run -p xtask --bin xtask` or the repository's documented alias), since neither `-p` nor `--bin` alone universally resolves ambiguity when default members exclude `xtask`.
- **Nested Cargo subprocesses:** Do NOT strip all `CARGO_*` environment variables blindly (doing so removes intentional workspace/CI settings like `CARGO_NET_OFFLINE`, `CARGO_HOME`, `CARGO_BUILD_TARGET`, or registry configs). Preserve inherited policy and unset only specific, diagnosed conflicting variables (such as parent `CARGO_TARGET_DIR` overrides) when spawning nested Cargo commands.
- **Polyglot monorepos:** Keep uncached Rust `cargo check` tasks decoupled from unrelated non-Rust task runners unless a shared target cache is intentionally configured.

## 4. Quick-Reference Tool & Mode Matrix

| Tool | Defect Class | Mode | Critical Gotcha |
| :--- | :--- | :---: | :--- |
| `cargo clippy` | Panics, async lock holds, large futures, unsafe docs | `V0` | Executes `build.rs`/proc-macros (isolate untrusted PRs); members need `[lints] workspace = true`; `clippy.toml` uses kebab-case `disallowed-methods`/`disallowed-types` |
| `cargo fmt --check` | Formatting drift | `V0` | Avoid nightly-only `rustfmt.toml` options in stable CI |
| `cargo audit --file <tmp>/Cargo.lock` | Known RustSec advisories / yanked crates | `V0` (`--no-fetch --db`) / `V1` | Copy verified regular-file `Cargo.lock` into fresh owned temp dir outside untrusted repo; pin `--db` + index or pass `--no-yanked` |
| `cargo deny` | Licenses, duplicate versions, banned crates/sources | `V0` (`--offline --frozen`) / `V1` | `multiple-versions` catches same-major duplicates too; separate live advisory fetches into `V1` |
| `cargo vet` | Supply-chain audit-chain policy coverage | `V0` (`--locked --frozen`) | Distributed via GitHub Releases; built-ins are `safe-to-run`/`safe-to-deploy`; report exemptions & trust roots explicitly |
| `cargo machete` / `udeps` | Candidate unused `Cargo.toml` deps | `V0` | Candidate finders only — verify removals across features, targets, and doctests |
| `cargo modules` | Intra-crate module cycles & orphan files | `V0` | Pass `orphans --deny` to fail CI (bare `orphans` exits 0); Cargo allows dev-dep cycles |
| `cargo hack` | Broken `--no-default-features` / feature builds | `V0` | `--no-dev-deps` edits `Cargo.toml` in place (isolate from concurrent runs); test shipped tuples explicitly; `--depth 2` is a heuristic |
| `cargo semver-checks` | Implemented `rustdoc` JSON Rust source API lints | `V0` (`released`) | Pin `--baseline-rev`; adding `#[non_exhaustive]` to existing released types breaks callers; does NOT prove C ABI binary layout (use Slot 5) |

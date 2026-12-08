# PR Risk Routing (`pr_tier: T0–T3` + `T4` Dynamic Escalation)

Route every pull-request or branch diff proportionally to **maximum risk dimension and blast radius** rather than running heavy multi-agent passes on clean prose typos or skipping 1-line high-risk changes.

> **Terminology separation:** `tier` / `pr_tier` (`T0–T3` emitted by intake) ranks **PR diff risk**; `T4` is a manual/async **dynamic proof escalation**; codebase unit priority (`T1_HOTSPOT`, `T2_ACTIVE`, `T3_COLD`, `SEAM_MANDATORY`, `JOURNEY_MANDATORY`, `SPECIALIST_MANDATORY`) ranks **repository slices** (`T3_COLD` is low-churn, opposite of high-risk `pr_tier: T3`); **`Law T4`** governs **deletion preservation**. Never conflate numeric labels across domains.

## 1. Monotonic `T0–T3` Funnel and `T4` Dynamic Proof (Max-Risk Governs)

Resolve the bundled helper from the installed skill directory (`<skill-dir>`) and pass explicit `--repo <target-repo>` and `<abs-out-dir>`:

```bash
node <skill-dir>/scripts/diff-intake-and-route.mjs --repo <target-repo> --base origin/main --head HEAD --out-dir <abs-out-dir> --format json
```

Never average ordinal risk scores; a single high-risk trigger escalates the whole PR monotonically regardless of tiny LOC. PR intake requires a **committed candidate tree** (`--head <commit>`, never an `UNCOMMITTED` working tree — if arriving from `software-design`, commit the candidate tree first and map any `V0` checks into `v0_tool_runs[]` with matching `head_sha`). The `150`/`500` LOC (`--t1-max-loc`/`--t3-min-loc`), `5`/`20` file, and `2`/`6` directory cutoffs are **adjustable local heuristics** (not universal empirical failure breakpoints); lockfiles and generated files are excluded from `effective_changed_loc`. Policy authority is pinned strictly to `origin/<base>` (`base_sha`), never `merge-base` or PR `HEAD` — on contributor fork clones where `origin` may point to the fork, verify target repository identity, base branch, and expected base OID before pinning.

| Tier (`tier` / `pr_tier`) | Trigger Condition | Required Review Depth | Effort Profile (Local Heuristic) |
| :--- | :--- | :--- | :--- |
| **`T0`** | `tier === "T0"` AND `fast_exit_eligible === true` (`docs_only: true`, zero alerts, zero risk triggers, pure non-policy prose docs only or empty 0-file diff) | Consume isolated CI receipt or safe-sandbox run of pinned `origin/<base>` `V0` doc checks (e.g., `npm run docs:check`). If `exit 0` and `fenced_code_changed: false`, **fast-exit with `0` findings** (stops with verified `intake-route.json` + doc checks; no `pass3-gate-receipt.json` is written unless explicitly finalized via `pass3-verify-gate.mjs --mode pr`, which emits `preservation_status: "NOT_APPLICABLE_T0"` for `ops-readiness`). If `fenced_code_changed: true` or check fails, report only grounded command failures or broken executable examples. If safe execution is unavailable, record doc checks as `UNVERIFIED_RUNTIME`. | Minimal (`V0` doc check only) |
| **`T1`** | `< 150` effective changed LOC, `<= 5` files, `<= 2` directories, zero high-risk path/hunk/build triggers, zero alerts | Mandatory `V0` deterministic checks + concise single-pass sanity check covering non-doc changed files; accept `0` findings once required clean receipts are grounded. | Low (1 fresh pass) |
| **`T2`** | `150–500` effective changed LOC or `6–20` files without `T3` triggers | `V0` checks + `1–2` structured fresh-context passes in semantic risk order with active caller/callee lookup + Pass 3 claim-only 3-verdict refutation. | Moderate (`1–2` passes + refutation) |
| **`T3`** | **Monotonic floor (any LOC):** `exit 10` policy/CI/stego alerts (`AGENTS.md`, `TESTING.md`, `SECURITY.md`, `--policy-files`, hooks, `.gitattributes`, `.npmrc`, `.yarnrc.yml`, `.envrc`, `package.json` lifecycle hooks, symlinks `120000`, submodules `160000`, `.vscode/tasks.json`, `.devcontainer/`, `.gitmodules`, `CODEOWNERS`), executable mode changes (`100755`), build/execution surfaces (`Makefile`, `build.rs`, `Cargo.toml`, `package.json` scripts/deps/overrides, `setup.py`, `pyproject.toml`, `CMakeLists.txt`), auth/RBAC/tenant/RLS, crypto/secrets, billing/money, online DDL/migrations, retries/idempotency/outbox/locks, public wire/API/ABI schemas, `unsafe`/FFI/native headers, OR `> 500` effective LOC / `> 20` files / `>= 6` directories | `V0` checks (via isolated CI or throwaway no-secret sandbox) + orthogonal parallel fresh-context specialists (`L1–L2`, `L3–L4`, `security-diff`, triggered `S1–S7` / `ABI/FFI` seams) + Pass 3 claim-only 3-verdict refutation + mandatory `H1` human merge sign-off. Zero-coverage `T3` `PASS` is blocked (`exit 6`). | Deep (specialists + refutation + `H1`) |
| **`T4` (Dynamic Proof)** | Manual/async escalation for invariant-critical backend, privacy, billing, or migration changes needing dynamic catching evidence (not emitted by intake) | Async catching tests or differential equivalence probes (if `spec-tdd` is installed, consult its `references/pbt-fuzz-metamorphic.md`; otherwise run targeted boundary repros in an isolated sandbox). | Async / scheduled budget |

## 2. Semantic Risk Ordering (Never Walk Alphabetically)

Always inspect files in the risk-sorted order emitted by `intake-route.json#files[]`:
1. Privilege, CI, workflow, hook, and policy edits (`risk_score: 100`).
2. AuthN/AuthZ, tenant isolation, RLS, and crypto (`90–95`).
3. Billing/money, DDL/migrations, retries/idempotency/concurrency, wire schemas, native ABI/FFI (`65–88`).
4. General runtime source and executable MDX (`40`), tests (`20`), pure non-policy prose docs (`10`).

Inspecting high-risk files first is a local ordering heuristic motivated by human file-position studies (Fregnan et al., 2022) to curb tail recall loss across large diffs.

## 3. Single Authoritative `T0` Documentation Fast-Exit Contract

Do **not** skip documentation-like diffs blindly by filename extension:
- **Authoritative precedence:** `diff-intake-and-route.mjs` enforces `docs_only === true` **if and only if** `tier === "T0"` (zero risk triggers, zero alerts, all files eligible pure prose or empty diff). Pure prose in `README.md` is not false-escalated by code risk keywords unless those keywords appear inside modified fenced code blocks.
- **Eligible prose provenance only:** Pure markup prose (`.md`, `.markdown`, `.rst`, `.adoc` without active `include::`/`.. raw::` directives) and editorial root docs (`README`, `LICENSE`, `CHANGELOG`, `NOTICE`, `AUTHORS`, including `.txt` variants) are eligible when neither old nor new path on renames is code, config, or policy.
- **Never `T0`:** Protected policy docs (`AGENTS.md`, `TESTING.md`, `SECURITY.md`, `--policy-files` union), agent skill instructions (`SKILL.md`), symlinks (`120000`), submodules (`160000`), executable files/mode changes (`100755`), `.gitattributes`/`.npmrc`/`.yarnrc.yml`/`.envrc`, build/execution files (`Makefile`, `build.rs`, `Cargo.toml`, `package.json` scripts/dependencies, `CMakeLists.txt`, `requirements*.txt`, `.vscode/tasks.json`), executable `.mdx` (single/multiline ESM `import`/`export`, JSX tags/props, `<script>`/HTML event handlers, or `{expressions}`), and active `.rst`/`.adoc` `include`/`raw` directives (including `.rst`/`.adoc` -> `.md` renames) are **never** `T0`.
- **Untrusted doc-check boundary & `ops-readiness` handoff:** Execute pinned `origin/<base>` doc checks only via isolated CI receipt or a no-secret sandbox; if `docs:check` fails, emit a single grounded finding citing exact `file:line` and stderr. If `fast_exit_eligible: true` and safe doc checks pass, terminate immediately with **`0` findings** (`intake-route.json` + doc-check receipt; no Pass 3 receipt unless finalized via `pass3-verify-gate.mjs --mode pr` with `preservation_status: "NOT_APPLICABLE_T0"`).

## 4. AI-Authored PR & Functional Defect Probes

An empirical study of revised merged agentic PRs (Watanabe et al., 2025/2026; population-specific to that sample) found a large share of follow-up revisions were functional bug fixes. Apply these local functional probes when reviewing PRs:
1. **Verify numeric constants, units, and joint writer+reader shifts:** Inspect timeouts (ms vs s), monetary minor units (cents vs zero-decimal JPY), pagination limits, and boundary operators (`<` vs `<=`). Watch for **joint writer+reader representation shifts** (e.g., changing both producer and test reader from seconds to milliseconds) that pass new-to-new round trips while breaking `N-1` readers and persisted rows.
2. **Inspect test-diff adequacy & setup attribution:** When a PR edits both implementation and tests, check whether assertions were weakened to match a breaking wire change (compare against pinned `origin/<base>` schemas and concrete consumers) and verify that a failing test did not merely fail in bare setup/fixture wiring rather than exercising the new assertion. For spec-blind oracle derivation, if `spec-tdd` is installed, load its `references/pack-a-oracles-and-doubles.md`; otherwise derive expected outcomes from contracts before reading candidate tests.
3. **Check cross-seam callees outside the diff hunk:** Two byte-identical diffs can have opposite ground truth depending on whether a callee storage or external provider enforces atomic idempotency and outcome reconciliation. Load the concrete callee before filing or dismissing.

## 5. Banned Review Anti-Patterns

| Anti-Pattern | Why It Fails | Required Replacement |
| :--- | :--- | :--- |
| Running multi-agent `T3` swarms on clean `T0` prose PRs | Wastes review tokens and invites ungrounded nitpicks | Route via `diff-intake-and-route.mjs`; fast-exit when `tier === "T0"` and `fast_exit_eligible === true` |
| Alphabetical file walkthrough | Front-loads low-risk files and risks tail recall decay | Follow semantic `risk_score` order in `intake-route.json` |
| Treating generic `*.txt` or executable `.mdx` as `T0` docs | Skips dependency/build/JSX changes without review | Require pure prose provenance and non-executable MDX checks |
| Dumping raw unfiltered SAST logs into review prompts | Floods context with noisy unverified alerts | Pass only structured deduplicated `v0_tool_runs[]` targets |
| Averaging ordinal `1–5` risk scores | Masks a single `P0` auth, ABI, or DDL hazard | Govern `pr_tier` strictly by maximum risk dimension |

**Done when:** `intake-route.json` pins `policy_source` (`origin/<base>`), `merge-base`, `HEAD`, and `HEAD^{tree}`; clean `T0` fast-exited after safe green doc checks; or `T1–T3` specialists are dispatched in semantic risk order.

# PR Risk Routing (`pr_tier: T0–T3` + `T4` Dynamic Escalation)

Route every pull-request or branch diff proportionally to **maximum risk dimension and blast radius** rather than running heavy multi-agent passes on clean prose typos or skipping 1-line high-risk changes.

> **Terminology separation:** `pr_tier` (`T0–T3` emitted by intake) ranks **PR diff risk**; `T4` is a manual/async **dynamic proof escalation**; codebase unit priority (`T1_HOTSPOT`, `T2_ACTIVE`, `T3_COLD`, `SPECIALIST_MANDATORY`) ranks **repository slices** (`T3_COLD` is low-churn, opposite of high-risk `pr_tier: T3`); **`Law T4`** governs **deletion preservation**. Never conflate numeric labels across domains.

## 1. Monotonic `T0–T3` Funnel and `T4` Dynamic Proof (Max-Risk Governs)

Resolve the bundled helper from the installed skill directory (`<skill-dir>`) and pass explicit `--repo <target-repo>` and `<abs-out-dir>`:

```bash
node <skill-dir>/scripts/diff-intake-and-route.mjs --repo <target-repo> --base origin/main --head HEAD --out-dir <abs-out-dir> --format json
```

Never average ordinal risk scores; a single high-risk trigger escalates the whole PR monotonically regardless of tiny LOC.

| Tier | Trigger Condition | Required Review Depth | Effort Profile (Adjustable Local Budget) |
| :--- | :--- | :--- | :--- |
| **`T0`** | `tier === "T0"` AND `fast_exit_eligible === true` (`docs_only: true`, zero alerts, zero risk triggers, pure non-policy prose docs only) | Consume isolated CI receipt or safe-sandbox run of pinned base-ref `V0` doc checks (e.g., `npm run docs:check`). If `exit 0` and `fenced_code_changed: false`, **fast-exit with `0` findings**. If `fenced_code_changed: true` or check fails, report only grounded command failures or broken executable examples. If safe execution is unavailable, record doc checks as unverified. | Minimal (`V0` doc check only) |
| **`T1`** | `< 150` changed LOC, `<= 5` files, `<= 2` directories, zero high-risk path/hunk triggers, zero alerts | Mandatory `V0` deterministic checks + concise single-pass sanity check covering non-doc changed files; accept `0` findings once required clean receipts are grounded. | Low (1 fresh pass) |
| **`T2`** | `150–500` changed LOC or `6–20` files without `T3` triggers | `V0` checks + `1–2` structured fresh-context passes in semantic risk order with active caller/callee lookup + Pass 3 claim-only 3-verdict refutation. | Moderate (`1–2` passes + refutation) |
| **`T3`** | **Monotonic floor (any LOC):** `exit 10` policy/CI/stego alerts, auth/RBAC/tenant/RLS, crypto/secrets, billing/money, online DDL/migrations, retries/idempotency/outbox/locks, public wire/API/ABI schemas, CI/IaC/hooks, `unsafe`/FFI/native headers, OR `> 500` LOC / `> 20` files / `>= 6` directories | `V0` checks (via isolated CI or throwaway no-secret sandbox) + orthogonal parallel fresh-context specialists (`L1–L2`, `L3–L4`, `security-diff`, triggered `S1–S7` / `ABI/FFI` seams) + Pass 3 claim-only 3-verdict refutation + mandatory `H1` human merge sign-off. Zero-coverage `T3` `PASS` is blocked (`exit 6`). | Deep (specialists + refutation + `H1`) |
| **`T4` (Dynamic Proof)** | Manual/async escalation for invariant-critical backend, privacy, billing, or migration changes needing dynamic catching evidence (not emitted by intake) | Async catching tests or differential equivalence probes (if `spec-tdd` is installed, consult its `references/pbt-fuzz-metamorphic.md`; otherwise run targeted boundary repros in an isolated sandbox). | Async / scheduled budget |

## 2. Semantic Risk Ordering (Never Walk Alphabetically)

Always inspect files in the risk-sorted order emitted by `intake-route.json#files[]`:
1. Privilege, CI, workflow, hook, and policy edits (`risk_score: 100`).
2. AuthN/AuthZ, tenant isolation, RLS, and crypto (`90–95`).
3. Billing/money, DDL/migrations, retries/idempotency/concurrency, wire schemas, native ABI/FFI (`65–88`).
4. General runtime source and executable MDX (`40`), tests (`20`), pure non-policy prose docs (`10`).

Inspecting high-risk files first reduces tail recall loss when reviewer context grows across large diffs.

## 3. Single Authoritative `T0` Documentation Fast-Exit Contract

Do **not** skip documentation-like diffs blindly by filename extension:
- **Authoritative precedence:** `diff-intake-and-route.mjs` enforces the invariant `docs_only === true` **if and only if** `tier === "T0"` (zero risk triggers, zero alerts, all files eligible pure prose). `tier: "T3"` with `docs_only: true` is mechanically impossible; any `T3` reason disables fast-exit unconditionally.
- **Eligible prose provenance only:** Pure markup prose (`.md`, `.markdown`, `.rst`, `.adoc`) and editorial root docs (`README`, `LICENSE`, `CHANGELOG`, `NOTICE`, `AUTHORS`, including `.txt` variants) are eligible when neither old nor new path on renames is code, config, or policy.
- **Never `T0`:** Build, dependency, and runtime text files (`CMakeLists.txt`, `requirements*.txt`, `constraints*.txt`, generic `*.txt`), executable `.mdx` containing ESM `import`/`export`, JSX tags/props, or `{expressions}`, and policy/workflow files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.github/workflows/**` -> `exit 10`, `T3`) are **never** `T0`.
- **Untrusted doc-check boundary:** Execute pinned base-ref doc checks only via isolated CI receipt or a no-secret sandbox; if `docs:check` fails, emit a single grounded finding citing exact `file:line` and stderr. If `fast_exit_eligible: true` and safe doc checks pass, terminate immediately with **`0` findings**.

## 4. AI-Authored PR & Functional Defect Checks

Empirical studies of revised merged AI-authored PRs (population-specific, not universal across every PR) report defect mass shifting toward **functional logic bugs, boundary off-by-ones, wrong units, and cooperative test mocks** even when syntax and happy-path tests pass:
1. **Verify numeric constants and units:** Inspect timeouts (ms vs s), monetary minor units (cents vs zero-decimal currencies like JPY), pagination limits, and boundary comparisons (`<` vs `<=`).
2. **Inspect test-diff adequacy:** When a PR edits both implementation and tests, check whether existing assertions were weakened or rewritten to match a breaking wire change (compare against pinned base schemas and concrete downstream consumers). For spec-blind oracle derivation, if `spec-tdd` is installed, load its `references/pack-a-oracles-and-doubles.md`; otherwise write expected outcomes strictly from contracts before reading candidate tests.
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

# PR Risk Routing (`T0–T4`) and Triage

Route every pull-request or branch diff proportionally to **maximum risk dimension and blast radius** rather than running uniform heavy multi-agent passes on trivial diffs or skipping 1-line high-risk changes.

## 1. Monotonic `T0–T4` Funnel (Max-Risk Dimension Governs)

Run `node scripts/diff-intake-and-route.mjs --base <ref> --head HEAD --out-dir .scratch/<run-id>` first. Never average ordinal risk scores; a single high-risk trigger escalates the whole PR monotonically regardless of tiny LOC.

| Tier | Trigger Condition | Required Review Depth | Typical Cost Budget |
| :--- | :--- | :--- | :--- |
| **`T0`** | `docs_only: true` AND `untrusted_diff_alerts` empty (pure non-policy documentation edits) | Execute pinned base-ref `V0` doc checks (e.g., `npm run docs:check`). If `exit 0` and `fenced_code_changed: false`, **fast-exit with `0` findings**. If `fenced_code_changed: true` or check fails, report only grounded command failures or broken executable examples. | `~USD 0` (`< 30 s`) |
| **`T1`** | `< 150` changed LOC, `<= 5` files, `<= 2` directories, zero high-risk path/hunk triggers, zero alerts | Mandatory `V0` deterministic gates + concise single-pass sanity check; accept `0` findings when clean. | `< USD 0.50` |
| **`T2`** | `150–500` changed LOC or `6–20` files without `T3` triggers | `V0` gates + `1–2` structured fresh-context passes in semantic risk order with active caller/callee lookup + Pass 3 claim-only 3-verdict refutation. | `USD 0.50–3` |
| **`T3`** | **Monotonic floor (any LOC):** `exit 10` policy/CI/stego alerts, auth/RBAC/tenant/RLS, crypto/secrets, billing/money, online DDL/migrations, retries/idempotency/outbox/locks, public wire/API/ABI schemas, CI/IaC/hooks, `unsafe`/FFI, OR `> 500` LOC / `> 20` files / `>= 6` directories | `V0` gates + orthogonal parallel fresh-context specialists (`L1–L2`, `L3–L4`, `security-diff`, triggered `S1–S7` seams) + Pass 3 claim-only 3-verdict refutation + mandatory `H1` human merge sign-off (optional equal-tier second model family on `P0` security/concurrency; never pair a weaker reviewer to veto a stronger author). | `USD 5–25` |
| **`T4`** | Invariant-critical backend, privacy, billing, or migration changes needing dynamic catching evidence | Async/overnight catching tests or differential equivalence probes (if `spec-tdd` is installed, consult its `references/pbt-fuzz-metamorphic.md`; otherwise run targeted boundary repros in an isolated sandbox). | Async budget |

## 2. Semantic Risk Ordering (Never Walk Alphabetically)

Always inspect files in the risk-sorted order emitted by `intake-route.json#files[]`:
1. Privilege, CI, workflow, hook, and policy edits (`risk_score: 100`).
2. AuthN/AuthZ, tenant isolation, RLS, and crypto (`90–95`).
3. Billing/money, DDL/migrations, retries/idempotency/concurrency, wire schemas (`70–85`).
4. General runtime source (`40`), tests (`20`), non-policy docs (`10`).

Alphabetical diff review systematically loses tail corner-case defects as reviewer attention decays across low-risk files first.

## 3. `T0` Documentation Fast-Exit Contract

Do **not** skip Markdown-only PRs blindly by extension alone:
- Policy files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) and workflow files are **never** `T0` — they trigger `not_applied_policy_edit` (`exit 10`) and force `T3`.
- For genuine non-policy `.md` diffs, execute every registered documentation check configured in the pinned base repository (for example, `npm run docs:check` verifying fenced CLI commands or generated tables).
- If `docs:check` exits non-zero, emit a single grounded finding citing the exact failing doc `file:line` and command stderr.
- If `docs:check` exits `0` and `fenced_code_changed: false`, terminate immediately with **`0` findings** — never invoke architecture, security, or refutation passes on a clean prose typo fix.

## 4. AI-Authored PR & Functional Defect Checks

AI-authored PRs shift defect mass heavily toward **functional logic bugs, boundary off-by-ones, wrong units, and cooperative test mocks** while passing syntax and happy-path tests:
1. **Verify numeric constants and units:** Inspect timeouts (ms vs s), monetary minor units (cents vs zero-decimal currencies like JPY), pagination limits, and boundary comparisons (`<` vs `<=`).
2. **Inspect test-diff adequacy:** When a PR edits both implementation and tests, check whether existing assertions were weakened or rewritten to match a breaking wire change (compare against pinned base schemas and downstream consumers). For spec-blind oracle derivation, if `spec-tdd` is installed, load its `references/pack-a-oracles-and-doubles.md`; otherwise write expected outcomes strictly from contracts before reading candidate tests.
3. **Check cross-seam callees outside the diff hunk:** Two byte-identical diffs can have opposite ground truth depending on whether a callee storage adapter enforces atomic idempotency. Load the concrete callee before filing or dismissing.

## 5. Banned Review Anti-Patterns

| Anti-Pattern | Why It Fails | Required Replacement |
| :--- | :--- | :--- |
| Running multi-agent `T3` swarms on routine or clean doc PRs | Wastes `1.4–3.3×` tokens and invites invented nitpicks | Route via `diff-intake-and-route.mjs`; fast-exit clean `T0` |
| Alphabetical file walkthrough | Cuts tail corner-case recall significantly | Follow semantic `risk_score` order in `intake-route.json` |
| Dogmatic `400-LOC` cutoff or path-glob-only routing | Misses 1-line auth/CI Trojans hidden in innocuous paths | Inspect both paths and hunk content with monotonic `T3` floors |
| Dumping raw unfiltered SAST logs into review prompts | Crashes precision/F1 via noisy alert flooding | Pass only structured deduplicated `v0_tool_runs[]` targets |
| Averaging ordinal `1–5` risk scores | Masks a single `P0` auth or DDL hazard | Govern tier strictly by maximum risk dimension |

**Done when:** `intake-route.json` pins `merge-base`, `HEAD`, and `HEAD^{tree}`; `T0` clean docs fast-exited after green doc checks; or `T1–T3` specialists are dispatched in semantic risk order.

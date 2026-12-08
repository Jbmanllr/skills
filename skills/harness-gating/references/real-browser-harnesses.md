# Real-Browser Component and E2E Harnesses

Use this reference when setting up or stabilizing browser component tests, end-to-end user journeys, Lightpanda fast functional smoke suites, visual snapshots, or network-boundary stubs.

## 1. Real Browser vs. Synthetic DOM Boundary (`Law T3`)

Synthetic DOM emulators miss layout geometry, CSS cascade, focus and keyboard trapping, real sanitization behavior, WebSocket framing, and browser security boundaries.

- Run interactive component and journey tests in a **real browser engine** whenever behavior depends on layout, overflow, focus order, portals/modals, media, cookies/storage, or DOM sanitization.
- Reserve lightweight in-process tests for pure state transitions, formatters, and protocol logic that have no DOM or rendering dependency.
- Keep component harnesses focused on real user interaction and accessible roles/labels rather than internal component state or private DOM attributes.

## 2. Deterministic Browser Environment

Eliminate host-dependent flake sources at harness initialization:

- **Fixed viewport and locale:** Pin viewport dimensions (for example `1024x768` desktop and an explicit mobile breakpoint), `TZ=UTC`, and explicit locale/language settings per test plan (never leave host timezone or locale implicit, and verify right-to-left plans do not accidentally inherit default `en`/`US` overrides).
- **Settled waits over fixed sleeps:** Wait for observable UI or network quiescence (polling assertions, explicit `settled()` helpers, accessible element visibility/state) instead of fixed millisecond delays.
- **Resting pointer reset:** Reset mouse/pointer coordinates to a neutral corner between tests so leftover hover tooltips or focus rings from test `N` do not obscure targets in test `N + 1`.
- **Containerized visual baselines:** Generate and compare screenshot baselines inside a pinned Linux container image with locked browser binaries and font packages so macOS vs. Linux font rendering never creates false diffs.
- **Stable dynamic inputs:** Freeze clocks, seeded random IDs, and toast/animation durations through test-harness hooks rather than waiting out real wall-clock timers.

## 3. Port Isolation, Worker Budgets, and Pre-Bundling Stability

- **Dynamic port offsets:** Assign each test worker or worktree slot a deterministic non-overlapping port block (`basePort + 1000 * slot`) or ephemeral OS port `0`, and pass resolved base URLs via config or environment variables rather than hardcoding `:3000` or `:3200`.
- **Bound browser concurrency against local backends:** Cap browser workers (typically `workers <= 2` when backed by a single local dev server and database) to prevent SQL lock contention and CPU starvation that trigger cascading timeout flakes.
- **Lock dependency pre-bundling:** In browser component runners that optimize dependencies on the fly, declare pre-bundled dependencies explicitly and disable surprise mid-suite discovery reloads; guard the list with a fast unit self-test so newly added UI packages do not trigger reload flakes.
- **Failure-only traces and media:** Keep video, full DOM traces, and verbose logs disabled on passing runs and capture them only on failure so disk I/O and free space stay bounded (`>= 5 GiB` disk floor).
- **Serialize multi-worktree browser runs:** Launch full browser suites via `node <skill-dir>/scripts/harness-gate.mjs --repo <target-repo> --heavy-slot --cmd "<browser-test-cmd>"` to avoid CPU and RAM thrashing across concurrent agents.

## 4. Wire-Level Network Interception

- Intercept outbound browser/API requests at the **service-worker or loopback HTTP boundary** rather than monkey-patching internal client modules.
- **Fail-closed unexpected traffic (custom `onUnhandledFrame` ledger + `throw` + `afterEach` assertion):** MSW 3 (`msw@3.0.10+`) globally renamed `onUnhandledRequest` to `onUnhandledFrame({ frame, defaults })` (with `HttpNetworkFrame` imported from `msw/experimental`), and its built-in `"error"` strategy exempts common static HTTP assets AND delivers HTTP rejections back to application code — so a component `try/catch` that swallows the fetch error still lets the test pass. In a **custom `onUnhandledFrame` callback**, calling `defaults.error()` alone only logs and falls through to `passthrough()` — configure the callback to record every unexpected frame in a per-test ledger (making any static asset exemptions explicit), explicitly **`throw`** so the request cannot pass through, and **assert the ledger is empty in `afterEach`** (matching `stack-typescript`'s `references/testing-and-perf.md` §2; on legacy MSW 2, apply the same custom ledger + rejection + `afterEach` assertion via `onUnhandledRequest`). Verify with a seeded control that an application-swallowed unhandled fetch fails the runner without escaping to the network.
- Reset per-test request overrides in an `afterEach` hook (`resetHandlers`) so a failure-injection stub in one test never leaks into subsequent tests.

## 5. Lightpanda `1.0.7` Optional Fast Smoke Pilot

Use Lightpanda `1.0.7` strictly as a **measured optional fast smoke pilot** (`*.smoke.spec.ts`) for pre-push or fast PR feedback while keeping **Playwright/Chromium as the mandatory full baseline**:

- **Paired measurement before promotion (no benchmark extrapolation):** Never assume multi-process static crawler benchmarks apply to Playwright Test smoke suites. Before promoting any flow into the optional Lightpanda smoke pilot, run a paired Chromium vs. Lightpanda comparison on the repository's own smoke flows and verify (1) wall-clock timing, (2) peak RAM, and (3) identical pass/fail state assertions (including one seeded regression that fails red on both).
- **AGPL-3.0, telemetry, and OS guardrails:** Run Lightpanda strictly as an **external dev/CI test binary** — never bundle it into shipped products or skills, and never expose a modified instance as a network service without AGPL-3.0 source compliance. Export `LIGHTPANDA_DISABLE_TELEMETRY=true`. Supported hosts: Linux with glibc `>= 2.35` (`x64`) / `>= 2.38` (`arm64`) (no Alpine/musl), native macOS, and Windows WSL2 only.
- **Canonical CLI-first CDP contract & `@playwright/test` fixtures:** Prefer the stable CLI over Node wrapper packages whose launch signatures vary across majors:
  ```bash
  LIGHTPANDA_DISABLE_TELEMETRY=true lightpanda serve --host 127.0.0.1 --port <ephemeral> --load-resources stylesheet
  ```
  Raw CLI skips CSS unless `--load-resources stylesheet` is passed (note that `--load-resources stylesheet` may still omit non-stylesheet subresources such as auth iframes or workers; verify before opting a flow in). Poll `http://127.0.0.1:<port>/json/version` until ready, attach via `chromium.connectOverCDP(wsEndpoint)` — in `@playwright/test`, wire custom `test.extend` CDP fixtures rather than the default built-in launcher — and delegate `-pgid` process-group teardown to `<skill-dir>/scripts/harness-gate.mjs` ([adaptive-workers-and-teardown.md](adaptive-workers-and-teardown.md)).
- **Open `lightpanda-io/browser#3076` & `1.0.7` caveats (verify or keep on Chromium):**
  - **Multi-context isolation & per-context overrides:** Separate `BrowserContext` isolation and per-context `timezoneId`, `locale`, and `userAgent` overrides are not reliable across all flows.
  - **MSW service workers:** Browser-mode Service Worker interception (such as MSW in the browser) is unsupported/unreliable; use `page.route` or loopback HTTP stubs in pilot flows.
  - **CSS `:hover` broken in `1.0.7`:** Hover pseudo-class matching is broken in the `1.0.7` tag (fixed post-tag in `lightpanda-io/browser#4984`); keep `:hover`-dependent flows on Chromium while pinned to `1.0.7`.
  - **Subresource filtering:** `--load-resources stylesheet` can omit auth iframes or workers needed by login/SSO flows.
- **Hard routing gate (`lightpanda-io/browser#3076`) — Eligible (`*.smoke.spec.ts` after paired verification):**
  - Navigation/URL transitions, cookies/auth flows (without omitted auth iframes/workers), ARIA/role/label/text/testId queries, forms (`fill`/`check`/`select`/`press`), CRUD API flows (`page.route`, `page.waitForEvent('download')`), and direct `setInputFiles` on `<input type="file">`.
- **Hard routing gate — 10 Chromium-mandatory fidelity exclusions (never route to Lightpanda):**
  1. Screenshots, visual snapshots, or PDF generation.
  2. CSS layout geometry, overflow, `z-index`, or element occlusion checks.
  3. `<canvas>` 2D or WebGL rendering.
  4. `scrollIntoView` or below-the-fold scroll interactions.
  5. `dragTo` or slider interactions.
  6. JavaScript dialogs (`alert`, `confirm`, `prompt`).
  7. Hidden `filechooser` event flows.
  8. `emulateMedia` feature checks.
  9. `setViewportSize` `resize` event listeners.
  10. Visual/manual accessibility verification (contrast, reflow, obscured focus) and visual exploratory QA.

## 6. Harness Config Self-Tests and Seeded Probe

- Keep a fast unit test verifying harness configuration invariants (browser binary/deps list, non-overlapping ports, active journey tags, non-zero timeout bounds, and no orphaned spec files excluded by runner globs).
- **Seeded fault probe:** Break one visible user assertion or trigger one unmocked external request and verify the browser harness fails deterministically with a captured failure trace and non-zero exit code.

## 7. Stack Delegation (At Most One Stack Slot per Slice)

Load at most one matching stack slot per slice (open a separate slice when a second slot is needed):
- If `stack-web-ui` is installed, load its `references/testing-and-perf.md` (framework browser tooling and rendering checks) OR its `references/a11y-rendering.md` (accessibility automation) in the matching slice; otherwise inspect the repository's browser test configuration and package scripts.
- If `stack-typescript` is installed, load its `references/testing-and-perf.md` for TypeScript runner and module resolution settings; otherwise inspect `package.json` and `tsconfig.json`.

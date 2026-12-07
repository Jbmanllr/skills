# TypeScript, Node, and Bun Design and Idioms

Slow-changing L4 type-design invariants, ESM/CJS module boundaries, resource-safe async lifecycles, and Level 2 framework deferral rules.

## 1. Compiler Strictness Baseline

Configure `tsconfig.json` so the type system rejects whole bug classes before runtime:

- Enable `strict: true`, `noUncheckedIndexedAccess: true`, `noImplicitOverride: true`, and `verbatimModuleSyntax: true` (enforces explicit `import type` so runtime imports stay predictable).
- Enable `exactOptionalPropertyTypes: true` when distinguishing omitted keys from explicit `undefined` matters at serialization or patch-update boundaries.
- Enable `erasableSyntaxOnly: true` whenever tests or production entrypoints run via Node 22/24/26 native type-stripping (bans runtime `enum`, `namespace` value blocks, and constructor parameter properties).
- Align `module` and `moduleResolution` with the real execution target (`nodenext` for Node ESM/CJS libraries; `bundler` for bundled apps). Never mix `baseUrl` with TS 7 + `oxlint --type-aware`.

## 2. L4 Type-Enforced Domain Invariants

- **Validate once at boundaries, trust inside the core:** Type untrusted inputs (HTTP bodies, env vars, `JSON.parse`, IPC messages, CLI args) as `unknown`, parse them at the system edge into validated domain types, and keep internal helpers free of defensive `any` checks.
- **Branded primitives for lookalike IDs and units:** Distinguish `UserId`, `TenantId`, `Cents`, and `Milliseconds` with opaque brand types (`type TenantId = string & { readonly __brand: "TenantId" }`) constructed solely through validated factory functions.
- **Discriminated unions with `never` exhaustiveness:** Model state machines, command variants, and error outcomes as tagged unions with a shared literal discriminant (`kind` / `type`), and terminate `switch` statements with an `assertNever(x: never): never` helper so adding a variant fails compilation at every unhandled branch.
- **Prefer `satisfies` over `as`:** Use `satisfies` to validate object literals against a contract without widening literal types or silencing missing fields; avoid `as` casts except when narrowing a proven invariant with an inline comment explaining why the compiler cannot see it.
- **Immutability by default at boundaries:** Accept `readonly T[]` / `Readonly<Record<...>>` on function parameters that should not mutate caller inputs, and use `as const` for lookup tables and discriminated tags.
- **Prototype-safe dynamic maps:** Store arbitrary string keys in `Map<string, V>` (or `Object.create(null)` with `Object.hasOwn`) rather than plain `{}` objects indexed by untrusted strings.

## 3. ESM/CJS Boundaries and Deep Module Seams

- **Single-format default:** Prefer `"type": "module"` pure ESM for Node >= 22 packages and apps. Avoid dual ESM+CJS builds unless downstream CJS consumers explicitly require `require()`; when dual-shipping, isolate stateful singletons in one shared entrypoint to avoid the dual-package split-state hazard.
- **Explicit `package.json#exports`:** Expose only intentional public entrypoints via `"exports"` so internal files cannot be deep-imported. Always order `"types"` before `"import"` and `"require"` inside every conditional export object.
- **Deep seams over mega-barrels:** Avoid root `index.ts` files that `export *` across unrelated subsystems — mega-barrels defeat bundler tree-shaking, bloat cold-start import graphs, and create accidental runtime import cycles. Export one focused public facade per cohesive module and enforce boundary direction with `dependency-cruiser` or `Sheriff`.
- **Separate type imports from value imports:** Use `import type` for type-only references across module boundaries so circular type references erase cleanly at emit and leave zero runtime initialization cycles.
- **Accurate `"sideEffects"` metadata:** Declare `"sideEffects": false` (or list exact side-effecting files) in published packages only when imports truly perform zero top-level mutation or global registration.

## 4. Typed Errors and Resource-Safe Async Lifecycles

- **Explicit error contracts:** Separate expected domain failures (returned as typed result unions or tagged error classes) from unexpected programmer faults (thrown `Error` subclasses with `new Error(msg, { cause })` preserving the original stack and context). Never throw raw strings or plain objects.
- **Propagate `AbortSignal` everywhere I/O crosses a seam:** Accept an optional `signal?: AbortSignal` on network, storage, and background operations; combine caller cancellation with hard deadlines via `AbortSignal.any([signal, AbortSignal.timeout(ms)])`.
- **Structured resource disposal:** Prefer `using` / `await using` (`Symbol.dispose` / `Symbol.asyncDispose`) or `try { ... } finally { ... }` for file handles, DB clients, locks, timers, and temp directories so error paths never leak open handles.
- **Bounded concurrency on I/O fan-out:** Replace unbounded `Promise.all(items.map(fetchItem))` over dynamic lists with a bounded concurrency pool (or batching) and explicit partial-failure semantics (`Promise.allSettled` when per-item isolation is required).
- **Avoid `async` callbacks where return values are ignored:** Never pass an `async` function to `Array.prototype.forEach` or synchronous `EventEmitter` hooks without capturing and routing rejections to an error boundary.

## 5. Level 2 Framework Deferral Boundary

Keep fast-moving framework APIs out of this pack. When working in any framework below, inspect project-local `.agents/skills/` and installed `node_modules/` first for version-matched 1st-party documentation:

| Framework / Package | Level 2 Local Source to Inspect First | What This Pack Still Owns |
| :--- | :--- | :--- |
| **Next.js** | `node_modules/next/dist/docs/` or project `.agents/skills/` (`vercel/next.js`) | `tsc`, `oxlint`/`Biome`, `knip`, async/Promise soundness |
| **Turborepo** | `node_modules/turbo/docs/README.md` (`vercel/turborepo`) | `syncpack`, workspace export/cycle hygiene |
| **Effect-TS** | `node_modules/effect/AGENTS.md` and `node_modules/effect/` source | Strict `tsconfig`, `knip`, boundary lint, packaging |
| **SolidJS / Hono / NestJS / tRPC** | Installed package `AGENTS.md`/`SKILL.md` or project `.agents/skills/` | Strict L4 types, `V0` gates, MSW/Vitest/StrykerJS rigor |
| **Prisma / Drizzle** | Installed package skills (`prisma/orm`, `drizzle-team`) | Raw SQL handoff to `stack-postgres-data`'s `references/v0-toolchain.md` if installed; otherwise lint emitted `.sql` migrations directly |
| **React / Browser UI** | Project `.agents/skills/` + `stack-web-ui`'s `references/design-and-idioms.md` if installed; otherwise inspect installed framework docs | TS type soundness, Node/Bun build & test tooling |

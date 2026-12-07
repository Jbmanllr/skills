# TypeScript, Node, and Bun Design and Idioms

Slow-changing L4 type-design invariants, runtime boundary validation, ESM/CJS module boundaries, resource-safe async lifecycles, and Level 2 framework deferral rules.

## 1. Compiler Strictness Baseline

Configure `tsconfig.json` so the type system rejects whole bug classes before runtime:

- Enable `strict: true`, `noUncheckedIndexedAccess: true`, `noImplicitOverride: true`, and `verbatimModuleSyntax: true` (enforces explicit `import type` so runtime imports stay predictable).
- Enable `exactOptionalPropertyTypes: true` when distinguishing omitted keys from explicit `undefined` matters at serialization or patch-update boundaries.
- Enable `erasableSyntaxOnly: true` for code executed directly via Node native type-stripping (`>= 22.6` opt-in / `>= 22.18` default), banning runtime `enum`, value `namespace` blocks, and constructor parameter properties. Because `erasableSyntaxOnly` checks syntax erasability only (not runtime module resolution), pair it with valid explicit relative specifiers and a smoke import on the minimum supported Node runtime.
- Pair `module` and `moduleResolution` explicitly for the real execution target: `module: "nodenext"` + `moduleResolution: "nodenext"` for Node ESM/CJS libraries; `module: "preserve"` (or `"esnext"`) + `moduleResolution: "bundler"` for bundled apps (`module: "bundler"` is invalid and fails with `TS6046`). Confirm the consumer's actual loader, and never mix `baseUrl` with TS 7 + `oxlint --type-aware`.

## 2. L4 Type-Enforced Domain Invariants and Runtime Boundary Validation

- **Validate once at boundaries, trust inside the core:** Type untrusted inputs (HTTP bodies, env vars, `JSON.parse`, IPC messages, queue payloads, DB rows, CLI args) as `unknown`, parse them at the system edge into validated domain types, and keep internal helpers free of defensive `any` checks.
- **Branded primitives vanish at runtime — enforce runtime schemas at every wire/deserialization boundary:** Distinguish lookalike IDs and units (`UserId`, `TenantId`, `Cents`, `Milliseconds`) with opaque brand types (`type TenantId = string & { readonly __brand: "TenantId" }`) constructed **solely** through validated factory functions. Because TypeScript brands and annotations are completely erased at runtime, enforce runtime schema validation or explicit narrowing guards at **every** wire, storage, and deserialization boundary — never cast deserialized JSON or RPC payloads directly into a branded type (`as TenantId`). Exercise both ordinary construction and invalid deserialized inputs in boundary tests.
- **Discriminated unions with `never` exhaustiveness:** Model state machines, command variants, and error outcomes as tagged unions with a shared literal discriminant (`kind` / `type`), and terminate `switch` statements with an `assertNever(x: never): never` helper so adding a variant fails compilation at every unhandled branch.
- **Prefer `satisfies` over `as`:** Use `satisfies` to validate object literals against a contract without widening literal types or silencing missing fields; avoid `as` casts except when narrowing a proven invariant with an inline comment explaining why the compiler cannot see it.
- **Immutability by default at boundaries:** Accept `readonly T[]` / `Readonly<Record<...>>` on function parameters that should not mutate caller inputs, and use `as const` for lookup tables and discriminated tags.
- **Prototype-safe dynamic maps:** Store arbitrary string keys in `Map<string, V>` (or `Object.create(null)` with `Object.hasOwn`) rather than plain `{}` objects indexed by untrusted strings.

## 3. ESM/CJS Boundaries and Deep Module Seams

- **Single-format default:** Prefer `"type": "module"` pure ESM for Node >= 22 packages and apps. Avoid dual ESM+CJS builds unless downstream CJS consumers explicitly require `require()`; when dual-shipping, isolate stateful singletons in one shared entrypoint to avoid the dual-package split-state hazard.
- **Explicit `package.json#exports` with per-branch `"types"`:** Expose only intentional public entrypoints via `"exports"` so internal files cannot be deep-imported. When shipping both ESM and CJS implementations with distinct module kinds, select `"import"` and `"require"` **first** and nest `"types"` **first inside each branch** (matching `.d.mts`/`.d.cts` declaration module kinds to emitted files) rather than placing a single shared top-level `"types"` above both branches (which shadows format-specific declarations):
  ```json
  "exports": {
    ".": {
      "import": { "types": "./dist/index.d.mts", "default": "./dist/index.mjs" },
      "require": { "types": "./dist/index.d.cts", "default": "./dist/index.cjs" }
    }
  }
  ```
  For single-format packages, place `"types"` before `"import"`/`"default"` inside the active branch. Verify every promised consumer mode (`import`, `require`, `nodenext`, `bun`) against the packed tarball.
- **Deep seams over mega-barrels:** Prefer one focused public facade per cohesive module and enforce boundary direction with `dependency-cruiser` or `Sheriff`, avoiding catch-all root `index.ts` re-exports that obscure ownership, enlarge cold-start graphs, or invite accidental runtime cycles. Because production bundlers can tree-shake static `export *` re-exports when `"sideEffects": false` holds, ground barrel review findings in observed import-time side effects, retained bundle bytes, runtime cycles, or boundary violations rather than syntax alone.
- **Separate type imports from value imports:** Use `import type` for type-only references across module boundaries so circular type references erase cleanly at emit and leave zero runtime initialization cycles.
- **Accurate `"sideEffects"` metadata:** Declare `"sideEffects": false` (or list exact side-effecting files) in published packages only when imports truly perform zero top-level mutation or global registration.

## 4. Typed Errors and Resource-Safe Async Lifecycles

- **Explicit error contracts:** Separate expected domain failures (returned as typed result unions or tagged error classes) from unexpected programmer faults (thrown `Error` subclasses with `new Error(msg, { cause })` preserving the original stack and context). Never throw raw strings or plain objects.
- **Propagate `AbortSignal` safely everywhere I/O crosses a seam:** Accept an optional `signal?: AbortSignal` on network, storage, and background operations, and **guard omitted `signal` before calling `AbortSignal.any`** (passing `undefined` in `[signal, ...]` throws `TypeError [ERR_INVALID_ARG_TYPE]` synchronously before I/O starts!):
  ```ts
  const deadline = AbortSignal.timeout(ms);
  const effectiveSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  ```
  Respect an existing enclosing deadline when one is already provided, and test **all three paths**: omitted `signal`, caller cancellation (including an already-aborted `signal`), and deadline expiry.
- **Structured resource disposal:** Prefer `using` / `await using` (`Symbol.dispose` / `Symbol.asyncDispose`) or `try { ... } finally { ... }` for file handles, DB clients, locks, timers, and temp directories so error paths never leak open handles.
- **Bounded concurrency on I/O fan-out:** Replace unbounded `Promise.all(items.map(fetchItem))` over dynamic lists with a bounded concurrency pool (or batching) and explicit partial-failure semantics (`Promise.allSettled` when per-item isolation is required).
- **Avoid `async` callbacks where return values are ignored:** Never pass an `async` function to `Array.prototype.forEach` or synchronous `EventEmitter` hooks without capturing and routing rejections to an error boundary.

## 5. Level 2 Framework Deferral Boundary

Keep fast-moving framework APIs out of this pack. When working in any framework below, inspect project-local `.agents/skills/` and installed `node_modules/` first for version-matched 1st-party documentation (verifying locked versions and official provenance over local community notes):

| Framework / Package | Level 2 Local Source to Inspect First | What This Pack Still Owns |
| :--- | :--- | :--- |
| **Next.js** | `node_modules/next/dist/docs/` or project `.agents/skills/` (`vercel/next.js`) | `tsc`, `oxlint`/`Biome`, `knip`, async/Promise soundness |
| **Turborepo** | `node_modules/turbo/docs/README.md` (`vercel/turborepo`) | `syncpack`, workspace export/cycle/cache-key hygiene |
| **Effect-TS** | `node_modules/effect/AGENTS.md` and `node_modules/effect/` source | Strict `tsconfig`, `knip`, boundary lint, packaging |
| **SolidJS / Hono / NestJS / tRPC** | Installed package `AGENTS.md`/`SKILL.md` or project `.agents/skills/` | Strict L4 types, `V0` gates, MSW/Vitest/StrykerJS rigor |
| **Prisma / Drizzle** | Installed package skills (`prisma/orm`, `drizzle-team`) | Raw SQL handoff to `stack-postgres-data`'s `references/v0-toolchain.md` if installed; otherwise lint emitted `.sql` migrations directly |
| **React / Browser UI** | Project `.agents/skills/` + `stack-web-ui`'s `references/design-and-idioms.md` if installed; otherwise inspect installed framework docs | TS type soundness, Node/Bun build & test tooling |

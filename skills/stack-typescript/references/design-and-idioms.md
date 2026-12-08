# TypeScript, Node, and Bun Design and Idioms

Slow-changing L4 type-design invariants, runtime boundary validation, ESM/CJS module boundaries, resource-safe async lifecycles, PostgreSQL client contracts, and Level 2 framework deferral rules.

## 1. Compiler Strictness Baseline

Configure `tsconfig.json` so the type system rejects whole bug classes before runtime:

- Enable `strict: true`, `noUncheckedIndexedAccess: true`, `noImplicitOverride: true`, and `verbatimModuleSyntax: true` (enforces explicit `import type` so runtime imports stay predictable).
- Enable `exactOptionalPropertyTypes: true` when distinguishing omitted keys from explicit `undefined` matters at serialization or patch-update boundaries.
- Enable `erasableSyntaxOnly: true` (requires **TS `>= 5.8`**) paired with `verbatimModuleSyntax: true` and `rewriteRelativeImportExtensions: true` for code executed directly via Node native type-stripping (`>= 22.6` opt-in / `>= 22.18` default), banning runtime `enum`, value `namespace` blocks, and constructor parameter properties. On supported TS `5.0–5.7`, retain compatible resolver/emit config rather than forcing an unsupported option. Note Node native type-stripping refuses `.ts` inside `node_modules/` (relevant for symlinked workspace packages), does not support `.tsx`, and does not check runtime specifiers — smoke-run entrypoints on the minimum supported runtime.
- Pair `module` and `moduleResolution` explicitly for the real execution target: `module: "nodenext"` + `moduleResolution: "nodenext"` for Node ESM/CJS libraries; `module: "preserve"` (requires **TS `>= 5.4`**, else `"esnext"`) + `moduleResolution: "bundler"` for bundled apps (`module: "bundler"` is invalid and fails with `TS6046`). Confirm the consumer's actual loader, and never mix `baseUrl` with TS 7 + `oxlint --type-aware`.

## 2. L4 Type-Enforced Domain Invariants and Runtime Boundary Validation

- **Validate once at boundaries, trust inside the core:** Type untrusted inputs (HTTP bodies, env vars, `JSON.parse`, IPC messages, queue payloads, DB rows, CLI args) as `unknown`, parse them at the system edge into validated domain types, and keep internal helpers free of defensive `any` checks.
- **Branded primitives and `Pick`/`Omit` vanish at runtime:**
  - Distinguish lookalike IDs and units (`UserId`, `TenantId`, `Cents`, `Milliseconds`) with opaque brand types (`type TenantId = string & { readonly __brand: "TenantId" }`) constructed **solely** through validated factory functions. Because brands erase at runtime, enforce runtime validation at **every** wire, storage, and deserialization boundary — never cast deserialized payloads directly (`as TenantId`).
  - **Excess-property leakage guard:** `Pick<User, "id" | "email">` and `Omit<User, "passwordHash">` erase completely at runtime, so passing a DB row typed as `PublicUser` to `JSON.stringify` or an ORM update still serializes/writes unpicked secret or privileged fields. Strip/project objects explicitly via runtime schema parsing or allowlisted field construction at serialization and persistence boundaries.
- **Discriminated unions with `never` exhaustiveness:** Model state machines, command variants, and error outcomes as tagged unions with a shared literal discriminant (`kind` / `type`), and terminate `switch` statements with an `assertNever(x: never): never` helper so adding a variant fails compilation at every unhandled branch.
- **Prefer `satisfies` over `as`:** Use `satisfies` to validate object literals against a contract without widening literal types or silencing missing fields; reserve `as` casts for narrowing proven invariants with an inline rationale comment.
- **Immutability by default at boundaries:** Accept `readonly T[]` / `Readonly<Record<...>>` on parameters that must not mutate caller inputs, and use `as const` for lookup tables and discriminated tags.
- **Prototype-safe dynamic maps:** Store arbitrary string keys in `Map<string, V>` (or `Object.create(null)` with `Object.hasOwn`) rather than plain `{}` objects indexed by untrusted strings.

## 3. ESM/CJS Boundaries, `require(esm)`, Variance, and Deep Seams

- **Single-format ESM default & synchronous `require(esm)`:** Prefer `"type": "module"` pure ESM for Node `>= 22` packages and apps. When CJS consumers target Node `>= 22.12` (warning-free `22.13+`, stable `24.15+`/`25.4+`) and the module graph has **zero top-level `await`**, prefer synchronous ESM-only with `"module-sync"` (and optional `'module.exports'` interop export) over dual CJS/ESM builds — treating any direct or transitive top-level `await` addition as a breaking change (`ERR_REQUIRE_ASYNC_MODULE`). When dual-shipping CJS+ESM is explicitly required, isolate stateful singletons in one shared entrypoint and verify single-process mixed-loader identity in both load orders (`import`→`require` and `require`→`import`).
- **Explicit `package.json#exports` with per-branch `"types"`:** Expose only intentional public entrypoints via `"exports"`. When shipping distinct ESM and CJS module kinds, select `"import"` and `"require"` **first** and nest `"types"` **first inside each branch** (matching `.d.mts`/`.d.cts` to emitted files) rather than placing a single shared top-level `"types"` above both branches:
  ```json
  "exports": {
    ".": {
      "import": { "types": "./dist/index.d.mts", "default": "./dist/index.mjs" },
      "require": { "types": "./dist/index.d.cts", "default": "./dist/index.cjs" }
    }
  }
  ```
  For single-format packages, place `"types"` before `"import"`/`"default"` inside the active branch. Verify every promised consumer mode (`import`, `require`, `nodenext`, `bun`) against the packed tarball.
- **TypeScript SemVer variance & export collisions (`released` packages):** Narrowing a public return type (e.g., `string | number` -> `string`) breaks downstream mutable inference (`const arr = [fn()]; arr.push(123)`), and adding a value export that collides with an existing type name (or vice versa) breaks consumers under `import` / `verbatimModuleSyntax`. Audit `.d.ts` diffs for variance and name-collision breaks.
- **Deep seams over mega-barrels:** Prefer one focused public facade per cohesive module enforced by `dependency-cruiser` or `@sheriff-arch/sheriff-core`. Ground barrel findings in observed import-time side effects, retained bundle bytes, runtime cycles, or boundary violations rather than `export *` syntax alone.
- **Separate type imports from value imports & accurate `"sideEffects"`:** Use `import type` across boundaries so type-only cycles erase cleanly. Declare `"sideEffects": false` (or list exact side-effecting files) only when imports truly perform zero top-level mutation or global registration.

## 4. Typed Errors, Resource-Safe Async Lifecycles, and PostgreSQL Client Contract

- **Explicit error contracts:** Separate expected domain failures (typed result unions or tagged error classes) from unexpected programmer faults (thrown `Error` subclasses with `new Error(msg, { cause })`). Never throw raw strings or plain objects.
- **Propagate `AbortSignal` safely everywhere I/O crosses a seam:** Accept an optional `signal?: AbortSignal` on network, storage, and background operations, and **guard omitted `signal` before calling `AbortSignal.any`** (passing `undefined` in `[signal, ...]` throws `TypeError [ERR_INVALID_ARG_TYPE]` synchronously):
  ```ts
  const deadline = AbortSignal.timeout(ms);
  const effectiveSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  ```
  Respect an enclosing deadline when already provided, and test all three paths: omitted `signal`, caller cancellation (including already-aborted `signal`), and deadline expiry.
- **Structured resource disposal (Node `>= 24` gate for `using`):** Gate `using` / `await using` (`Symbol.dispose` / `Symbol.asyncDispose`) strictly to **Node `>= 24`** (or Bun `>= 1.0.23` / downlevel-transpiled builds with `Symbol.dispose` support) — native `using` throws a parse-time **`SyntaxError` on Node 22** (including under Node 22 native type-stripping)! For un-transpiled Node 22 targets, use `try { ... } finally { ... }` with guarded cleanup error handling so a throw in `finally` does not silently discard the primary error (attach via `SuppressedError` or `Error.cause`).
- **Undici `fetch()`, streams, and `EventEmitter` safety:**
  - Always consume or cancel (`await res.body?.cancel()`) `fetch()` response bodies on non-2xx and early-return paths so Undici returns sockets to the pool instead of leaking connections.
  - Use `stream/promises` `pipeline()` instead of `stream.pipe()` (which drops errors and leaks handles), and attach explicit `'error'` listeners on `EventEmitter` handles.
  - Never pass an `async` callback to `Array.prototype.forEach` or synchronous `EventEmitter` hooks without routing rejections to an error owner.
- **Bounded concurrency on I/O fan-out:** Replace unbounded `Promise.all(items.map(fetchItem))` over dynamic lists with a bounded concurrency pool (or batching) and explicit partial-failure semantics (`Promise.allSettled` when per-item isolation is required).
- **Canonical PostgreSQL client contract (`pg` / `postgres.js`):** When honoring a `stack-postgres-data` delegated client receipt in this slice (never bounce back into `stack-postgres-data`), verify and return a client receipt bound to the same deployment covering: (1) TLS server-identity verification (`ssl: { rejectUnauthorized: true, ca }` / `verify-full`, never disabling certificate checks in production), (2) bounded pool `max` caps matched to deployment budget, (3) explicit acquire/connect (`connectionTimeoutMillis` / `connect_timeout`) and query/statement (`query_timeout` / `statement_timeout`) timeouts, (4) PgBouncer transaction-pooling compatibility (`prepare: false` in `postgres.js` / unnamed statements, no session-level `SET` or session advisory locks), and (5) deterministic pool/client teardown (`client.release()`, `pool.end()` / `sql.end()`) on error and shutdown paths.

## 5. Level 2 Framework Deferral Boundary

Keep fast-moving framework APIs out of this pack. Inspect project-local `.agents/skills/` and installed `node_modules/` first for version-matched 1st-party documentation (verifying locked versions and official provenance; Level 1 trusted policy controls release contracts):

| Framework / Package | Level 2 Local Source to Inspect First | What This Pack Still Owns |
| :--- | :--- | :--- |
| **Next.js** | `node_modules/next/dist/docs/` or project `.agents/skills/` (`vercel/next.js`) | `tsc`, `oxlint`/`Biome`, `knip`, async/Promise soundness |
| **Turborepo** | `node_modules/turbo/docs/README.md` (`vercel/turborepo`) | `syncpack`, workspace export/cycle/cache-key hygiene |
| **Effect-TS** | `node_modules/effect/AGENTS.md` and `node_modules/effect/` source | Strict `tsconfig`, `knip`, boundary lint, packaging |
| **SolidJS / Hono / NestJS / tRPC** | Installed package `AGENTS.md`/`SKILL.md` or project `.agents/skills/` | Strict L4 types, `V0` gates, MSW/Vitest/StrykerJS rigor |
| **Prisma / Drizzle** | Installed package skills (`prisma/orm`, `drizzle-team`) | Open a separate fresh slice for `stack-postgres-data`'s `references/v0-toolchain.md` returning a concise receipt to the coordinator (never bounce between sibling packs in one worker); else lint emitted `.sql` migrations directly |
| **React / Browser UI** | Project `.agents/skills/` + open a separate fresh slice for `stack-web-ui`'s `references/design-and-idioms.md` returning a concise receipt to the coordinator (never bounce between sibling packs in one worker); else inspect installed framework docs | TS type soundness, Node/Bun build & test tooling |

# TypeScript, Node, and Bun Design and Idioms

Slow-changing L4 type-design invariants, runtime boundary validation, ESM/CJS module boundaries, resource-safe async lifecycles, PostgreSQL client contracts, and Level 2 framework deferral rules.

## 1. Compiler Strictness Baseline

Configure `tsconfig.json` so the type system rejects whole bug classes before runtime:

- Enable `strict: true`, `noUncheckedIndexedAccess: true`, `noImplicitOverride: true`, and `verbatimModuleSyntax: true` (enforces explicit `import type` so runtime imports stay predictable).
- Enable `exactOptionalPropertyTypes: true` when distinguishing omitted keys from explicit `undefined` matters at serialization or patch-update boundaries.
- Enable `erasableSyntaxOnly: true` (requires **TS `>= 5.8`**) paired with `verbatimModuleSyntax: true` and `rewriteRelativeImportExtensions: true` for code executed directly via Node native type-stripping (`>= 22.6` opt-in / `>= 22.18` default), banning runtime `enum`, value `namespace` blocks, and constructor parameter properties. On supported TS `5.0–5.7`, retain compatible resolver/emit config rather than forcing an unsupported option. Note Node native type-stripping refuses `.ts` inside `node_modules/` (relevant for symlinked workspace packages), does not support `.tsx`, and does not check runtime specifiers — smoke-run entrypoints on the minimum supported runtime.
- Pair `module` and `moduleResolution` explicitly for the real execution target: `module: "nodenext"` + `moduleResolution: "nodenext"` for Node ESM/CJS libraries; `module: "preserve"` (requires **TS `>= 5.4`**, else `"esnext"`) + `moduleResolution: "bundler"` for bundled apps (`module: "bundler"` is invalid and fails with `TS6046`). Confirm the consumer's actual loader, and drop `baseUrl` (removed hard error `TS5102`/`TS5108` in TS 7 and incompatible with `oxlint --type-aware`).

## 2. L4 Type-Enforced Domain Invariants and Runtime Boundary Validation

- **Validate once at boundaries, trust inside the core:** Type untrusted inputs (HTTP bodies, env vars, `JSON.parse`, IPC messages, queue payloads, DB rows, CLI args) as `unknown`, parse them at the system edge into validated domain types, and keep internal helpers free of defensive `any` checks.
- **Branded primitives and `Pick`/`Omit` vanish at runtime:**
  - Distinguish lookalike IDs and units (`UserId`, `TenantId`, `Cents`, `Milliseconds`) with opaque brand types (`type TenantId = string & { readonly __brand: "TenantId" }`) constructed **solely** through validated factory functions. Because brands erase at runtime, enforce runtime validation at **every** wire, storage, and deserialization boundary — never cast deserialized payloads directly (`as TenantId`).
  - **Excess-property leakage guard:** `Pick<User, "id" | "email">` and `Omit<User, "passwordHash">` erase completely at runtime, so passing a DB row typed as `PublicUser` to `JSON.stringify` or an ORM update still serializes/writes unpicked secret or privileged fields. Strip/project objects explicitly via runtime schema parsing or allowlisted field construction at serialization and persistence boundaries.
- **Discriminated unions with `never` exhaustiveness:** Model state machines, command variants, and error outcomes as tagged unions with a shared literal discriminant (`kind` / `type`), and terminate `switch` statements with an `assertNever(x: never): never` helper so adding a variant fails compilation at every unhandled branch.
- **Prefer `satisfies` over `as`:** Use `satisfies` to validate object literals against a contract with contextual inference without silencing missing fields (pair with `as const satisfies ...` when literal preservation is part of the contract); reserve `as` casts for narrowing proven invariants with an inline rationale comment.
- **TypeScript soundness holes active under `strict: true`:**
  - **Unchecked type predicates (`x is T` / `asserts x is T`):** TypeScript trusts the boolean body without checking the narrowed shape — test every custom predicate with both valid and malformed boundary inputs.
  - **Method-shorthand bivariance & covariant mutable arrays:** Method syntax (`interface H { handle(x: Sub): void }`) remains bivariant even under `strictFunctionTypes: true` (use function-property syntax `handle: (x: Sub) => void` for contravariance), and mutable arrays `T[]` are covariant (`Dog[]` assignable to `Animal[]`, enabling corrupting `.push()`).
  - **Untyped `JSON.parse()` returns:** `JSON.parse()` returns `any` (bypassing `strict: true` with zero `as` cast) — assign to `unknown` and parse through a runtime validator before returning a typed domain value.
- **Immutability by default at boundaries:** Accept `readonly T[]` / `Readonly<Record<...>>` on parameters that must not mutate caller inputs, and use `as const` for lookup tables and discriminated tags.
- **Prototype-safe dynamic maps & recursive merges:** Store arbitrary string keys in `Map<string, V>` (or `Object.create(null)` with `Object.hasOwn`) rather than plain `{}` objects, and reject `__proto__`, `constructor`, and `prototype` keys in recursive `merge`/`set`/`clone` helpers to block write-side prototype pollution.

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
- **TypeScript SemVer variance & export collisions (`released` packages):** Narrowing a public return type (e.g., `string | number` -> `string`) breaks downstream mutable inference (`const arr = [fn()]; arr.push(123)`), and adding a value export sharing an existing type name (or vice versa) can break consumers under conflicting `import`/re-export/emit paths — compile supported downstream consumer sources against prior and candidate `.d.ts` before classifying a break.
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
- **Structured resource disposal (Node `>= 24` gate for `using` AND `SuppressedError`):** Gate `using` / `await using` (`Symbol.dispose` / `Symbol.asyncDispose`) AND unguarded **`SuppressedError`** strictly to **Node `>= 24.0.0`** (or Bun `>= 1.0.23` / downlevel-transpiled builds) — on un-transpiled **Node 22**, native `using` throws a parse-time **`SyntaxError`** and `SuppressedError` is gated behind `--js-explicit-resource-management`, so calling `new SuppressedError(...)` in `finally` throws **`ReferenceError`** and discards both errors! For un-transpiled Node 22 targets, use `try { ... } finally { ... }` attaching cleanup failures via `new Error(msg, { cause })` or `new AggregateError([primaryErr, cleanupErr], msg)` (or feature-detected `typeof SuppressedError === "function"`).
- **Node/TS runtime security boundaries, Undici `fetch()`, streams, and lifecycle safety:**
  - **Command/shell injection:** Never pass interpolated user/external values to `child_process.exec`/`execSync` or `spawn(..., { shell: true })`; pass a fixed executable and explicit argv array to `execFile`/`spawn` (`shell: false`).
  - **Undici `fetch()` redirect SSRF, body caps & connection return:** `fetch()` defaults to `redirect: 'follow'` (bypassing pre-request hostname checks via HTTP 30x redirects to loopback, RFC1918, cloud-metadata, or IPv6-mapped IPv4 addresses) and has no default timeout or body cap. For user-influenced URLs enforce `redirect: 'error'`/`'manual'` and validate/pin resolved IPs at the Undici `Agent`/connector layer; pass `AbortSignal.timeout()`, cap streamed response bytes before buffering, and always consume or cancel (`await res.body?.cancel()`) response bodies on non-2xx and early-return paths so sockets return to the pool.
  - **Path containment, constant-time secrets, `node:vm`, and `Buffer` safety:** Validate path containment with trailing `path.sep` + `fs.realpath` (avoid sibling-prefix `path.resolve(root, p).startsWith(root)` bypasses); guard byte-length equality (or compare fixed-length hashes) before `crypto.timingSafeEqual` (throws `RangeError` on mismatched lengths); never use `node:vm` as a security sandbox; prefer `Buffer.alloc` over `Buffer.allocUnsafe` to avoid leaking uninitialized heap bytes.
  - **Streams, `EventEmitter`, `AsyncLocalStorage`, and graceful shutdown:** Use `stream/promises` `pipeline()` for owned streams that may be destroyed together — for HTTP responses with a promised error-body fallback, trace error/cleanup ownership first because `pipeline()` destroys the destination socket on error. Attach explicit `'error'` listeners on `EventEmitter` handles; never pass `async` callbacks to `Array.prototype.forEach` or synchronous emitter hooks without an error owner; bind custom callback/pool queues via `AsyncLocalStorage.snapshot()` / `AsyncResource.bind`; prefer `process.exitCode = 1` + draining `server.close()` over abrupt `process.exit(1)`.
- **Bounded concurrency on I/O fan-out:** Replace unbounded `Promise.all(items.map(fetchItem))` over dynamic lists with a bounded concurrency pool (or batching) and explicit partial-failure semantics (`Promise.allSettled` when per-item isolation is required).
- **Canonical PostgreSQL client contract (`pg` / `postgres.js`):** When honoring a `stack-postgres-data` delegated client receipt in this slice (never bounce back into `stack-postgres-data`), verify and return a deployment-bound receipt (`candidate_sha`, `pg_version`, `tls_mode`, `pool_max`, `timeouts`, `pgbouncer_tx_safe`, `teardown_checked`) covering:
  1. **TLS server-identity verification:** Require `ssl: { rejectUnauthorized: true, ca }` or explicit `sslmode=verify-full`; **ban `ssl: 'require'` / `sslmode=require` without certificate verification** (in `postgres.js` v4, `ssl: 'require'` sets `rejectUnauthorized: false` outside Workers; in `pg` v8→v9, `sslmode=require` breaks libpq-compat unless `verify-full` is explicit).
  2. **Bounded pool `max` & `pg.Pool` error owner:** Cap `max` to deployment budget and **require `pool.on('error', ...)` on `pg.Pool`** so idle backend disconnects/failovers do not crash Node with an unhandled error event.
  3. **Distinct timeout layers (units & enforcement points):** Separate (a) **TCP connect vs pool acquire/queue wait** (`pg`: `connectionTimeoutMillis` ms; `postgres.js` v4: TCP `connect_timeout` s does **not** bound waiting on a full healthy pool — set **`queue_timeout`** s or a cancellable deadline!), (b) **client-side read timeout** (`pg` `query_timeout` ms is **client-only** and does NOT cancel running server SQL!), and (c) **server-side `statement_timeout`** (`pg`: `statement_timeout` ms; **`postgres.js` v4: nested `connection: { statement_timeout }`** — top-level `statement_timeout` is silently ignored! — alongside `query_timeout`/`cancel_timeout`).
  4. **PgBouncer transaction-pooling compatibility:** Record deployed pooler version, mode, and `max_prepared_statements`; require `prepare: false` / unnamed statements wherever protocol-level prepared-statement tracking (`PgBouncer 1.21+` nonzero `max_prepared_statements`) is absent, and always ban SQL-level `PREPARE`, session-level `SET`, and session advisory locks.
  5. **Deterministic teardown:** Verify `client.release()`, `pool.end()` / `sql.end()` on error and shutdown paths.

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

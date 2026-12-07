# TypeScript, Node, and Bun V0 Toolchain

Deterministic static checks, exact CLI flags, exit-code traps, and release-gated packaging verifiers for TypeScript and JavaScript repositories. Invoke only tools already configured in the repository or explicitly chosen for the project.

## 1. Typecheck: TS 7.0+ vs TS 6.0.x Split and Node Type-Stripping Trap

- **TypeScript 7.0+ (`typescript@7.0.2`, native Go port):** Run `tsc --noEmit` (or `tsc -b --noEmit` for project references). `microsoft/typescript-go` was archived after merging into `microsoft/TypeScript`; drop superseded `@typescript/native-preview` (`tsgo`) packages.
- **TS 6.0.x compiler-API split:** TS 7's JS Compiler API is not yet ready. Repositories depending on `@typescript-eslint/eslint-plugin@8.74` (peer `typescript <6.1.0`), `@microsoft/api-extractor`, or `ts-morph` must stay on TS `6.0.x` or isolate API-report builds into a separate toolchain step. Check `package.json` before upgrading.
- **Node 22/24/26 native type-stripping trap:** Running `node file.ts` or `node --test` strips type annotations without reading `tsconfig.json` and performs **zero** static type checking. Treat `tsc --noEmit` as a mandatory companion gate. When shipping code executed directly by Node type-stripping, enable `erasableSyntaxOnly: true` so non-erasable constructs (`enum`, `namespace` with runtime code, parameter properties) fail at compile time.
- **Next.js `next typegen` & lazy `next.config.ts`:** In Next.js repos, always run the package's configured typecheck (`next typegen && tsc --noEmit`) — never bare `tsc --noEmit` in a clean worktree where `.next/types` has not been generated yet (causes cascading `TS2304` route/prop errors). Keep `next.config.ts` free of eager `parseConfig(process.env)` imports that require `.env.local` before `next typegen` or typecheck runs.
- **Isolated declarations (`--isolatedDeclarations`):** In libraries enabling `isolatedDeclarations: true`, annotate exported function return types and exported const values explicitly (`TS9010`/`TS9013`) so parallel declaration emit succeeds without cross-file inference fallbacks.

## 2. Lint and Format Gates (Exit-Code and Suppression-Rot Traps)

| Toolchain | Exact CI Gate Command | Critical Traps and Safeguards |
| :--- | :--- | :--- |
| **Oxlint + Oxfmt** (`MIT`) | `oxlint --type-aware --deny-warnings` and `oxfmt --check` | `--type-aware` is **off by default** and runs via peer `oxlint-tsgolint` or the newer `tsrs` Rust backend that **replaces** `oxlint-tsgolint` (not stacked on top of it; neither requires a separate `typescript` package install). Avoid `baseUrl` in `tsconfig.json`. Vue/Svelte/Astro files lint `<script>` blocks only, not templates. `oxfmt` is pre-1.0: verify template/Markdown coverage before retiring `Prettier`. |
| **Biome** (`MIT OR Apache-2.0`) | `biome ci --error-on-warnings` | **Critical exit-0 trap:** Never use `biome check --write --unsafe` in a verification gate — stdout runs return exit `0` on broken fixtures, and `"warn"` rules exit `0` unless `--error-on-warnings` is set. Use strictly read-only `biome ci --error-on-warnings` (add `--changed` for diff-scoped checks). Biome's partial type inference does not replace `tsc --noEmit`. |
| **ESLint v10+ + typescript-eslint** (`MIT`) | `eslint --max-warnings 0 --no-warn-ignored` | Requires TS `6.0.x` when using `@typescript-eslint@8.74`. Pass `--no-warn-ignored` when passing explicit file lists so ignored paths do not trip `--max-warnings 0`. Set `linterOptions: { reportUnusedDisableDirectives: "error" }` (or `--report-unused-disable-directives-severity error`) to eliminate stale suppression rot. When pairing ESLint with Oxlint, enable `eslint-plugin-oxlint` so rules never run twice. |
| **Prettier** (`MIT`) | `prettier --check .` | Confirm the repository's configured formatter (`oxfmt`, `Biome`, or `Prettier`) in `package.json` / config files before invoking `prettier`; retain Prettier when multi-format templates (HTML, Svelte, Angular, YAML, Markdown) exceed `oxfmt` or `Biome` coverage. |

### Anti-Suppression-Rot Baseline

- Ban bare `@ts-ignore` via lint rules; require `@ts-expect-error <concrete reason>` so `tsc` fails automatically once the underlying error disappears.
- Enforce `reportUnusedDisableDirectives: "error"` in ESLint and reject unreasoned `biome-ignore` comments during diff review.
- Keep `tsc` and linter gates scoped to turn-end or diff-time (`--changed`) rather than interrupting mid-edit.

## 3. Dead Code, Cycles, Boundaries, and Monorepo Hygiene

- **`knip` (`ISC`, replaces deprecated `ts-prune` and `unimported`):** Detects unused files, unused exports/types, unlisted dependencies, and unused dependencies across workspaces. Declare dynamic entrypoints, reflection targets, or public subpath entrypoints in `knip.json` so dynamic imports do not trigger false positives.
- **`dependency-cruiser` (`MIT`, replaces stale `madge`):** Enforces directional layer rules (`domain` must not import `infra`), blocks circular dependencies (`no-circular`), and catches orphan modules. Pin `--ts-config` and bundler path aliases; use `--ignore-known` only to ratchet legacy debt while blocking new violations.
- **`dpdm` (`MIT`, fast cycle gate):** Run `dpdm --circular --transform --exit-code circular:1 <entries>` to detect real runtime circular dependencies while stripping TypeScript `import type` edges (`--transform`), eliminating type-only false positives.
- **`eslint-plugin-boundaries` (`MIT`) / `Sheriff` (`MIT`):** If using `eslint-plugin-boundaries`, also enable `boundaries/no-unknown-files` — unclassified files otherwise bypass layer rules silently. `Sheriff` (`sheriff verify`) enforces deep-module encapsulation via public barrel entrypoints without adopting Nx.
- **`syncpack` (`MIT`):** Run `syncpack lint` across monorepos to prevent diamond-dependency duplicate singletons (e.g., split Zod, React, or TypeScript versions across workspaces). Configure explicit semver groups when intentional major splits exist; `pnpm` catalogs or `manypkg check` are lighter alternatives.
- **Turborepo strict env & polyglot task graph:** Configure `envMode: "strict"` in `turbo.json` (declaring every read env var in `env` / `passThroughEnv`) so ambient host variables cannot silently poison cache hits. In polyglot monorepos, inspect `turbo.json` and workspace scripts to verify what the Turbo task graph actually covers: cross-language checks (such as workspace Rust `cargo check` or native builds) often live outside `turbo typecheck` and require explicit invocation alongside JS/TS typecheck rather than assumed coverage (or run uncached if wired in).
- **Static blind spot:** Import graphs miss dynamic `import(expr)`, runtime RPC, shared database tables, and temporal co-change; pair static boundary rules with git co-change inspection in architectural audits.

## 4. `released` Packaging and Wire Contracts (Skip in `pre-release`)

Skip breaking-API freezes in repositories declared `pre-release` in `AGENTS.md`, while still validating package exports before publishing any tarball. In `released` libraries and services, run:

- **`publint` (`MIT`):** Validate built distribution files or a packed tarball (`npm pack`) for broken `exports`, `main`, `module`, `types`, missing published files, and dual-package ESM/CJS hazards.
- **`@arethetypeswrong/cli` (`attw`, `MIT`):** Run `attw --pack` against the actual packed tarball to test `node16`, `nodenext`, and `bundler` resolution modes for masquerading CJS/ESM types and broken subpath declarations.
- **Export condition order:** In `package.json#exports`, place `"types"` **before** `"import"` and `"require"`, and verify both `publint` and `attw --pack` exit `0`.
- **Wire contract diffs:** Run `oasdiff` for OpenAPI breaking diffs and `graphql-inspector` (`MIT`, pure permissive alternative to Elastic-licensed Apollo Rover) for GraphQL schema breaks.

## 5. Supply-Chain and License Guards

- **Install-script containment:** Run untrusted or CI dependency installs with `NPM_CONFIG_IGNORE_SCRIPTS=true` (or explicit package-manager allowlists) and configure `pnpm` `minimumReleaseAge` to dampen fresh compromise windows.
- **Secrets, vulnerabilities, and licenses:** Run `betterleaks` (`MIT`, pin `v1.x` when consuming SARIF output), `OSV-Scanner` (`Apache-2.0`) against lockfiles, and `license-checker-rseidelsohn` (replaces stalled `davglass` fork) to audit transitive dependency SPDX licenses.
- **Red/Green gate rule:** Whenever adding or upgrading a linter or custom boundary rule, verify it against a known-fault fixture (non-zero exit), a valid control (`exit 0`), and a near-miss exclusion so silent exit-0 misconfigurations never enter CI.

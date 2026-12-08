# Coding Standards

Mechanical spec, portability, cross-reference, type, and dogfood checks run via `npm run validate`, `npm run docs:check`, and `npm run check:dogfood`. This file captures the non-mechanical judgment standards enforced during code review.

## 1. Cross-skill single-owner DRY boundary

- Assign every invariant, contract schema, and stack-specific tool command to one canonical owner skill.
- Generalist skills delegate stack-specific commands and rules to the matching `stack-*` pack (or link to the single owner skill) instead of duplicating multi-line checklists or tool invocations.
- Keep cross-skill peer references synchronized with `scripts/xref-allowlist.json` and on-disk slot files.

## 2. Bundled & repo Node 22 scripts (`skills/*/scripts/*.mjs`, `scripts/`)

- Keep bundled skill scripts zero-dependency, Node 22 compatible, non-interactive, and portable across Linux, macOS, and Windows.
- Fail closed on malformed or untrusted inputs with explicit non-zero exit codes; keep `stdout` strictly machine-readable and send diagnostics to `stderr`.
- Guard `isMainModule` with `realpathSync` and normalize `realpathSync.native` (stripping `\\?\` and normalizing Windows drive case) whenever comparing paths against `git` output.
- Bound dynamic regex inputs before `RegExp` compilation, scrub `GIT_*` / `GIT_CONFIG_*` / `GIT_EXTERNAL_DIFF` env vars before spawning `git`, and pin git-review policy files from trusted `origin/<base>` tip (never PR `HEAD` or stale `merge-base`).

## 3. Cross-OS public-seam tests & adversarial/idiom symmetry (`scripts/tests/`, `tools/skill-doctor/tests/`)

- Place tests for bundled helpers (`skills/*/scripts/*.mjs`) under `scripts/tests/*.test.mjs`; shared test-only helper modules use a leading `_` so `scripts/run-tests.mjs` does not execute them directly.
- Exercise public CLI and engine seams against real temporary directories and git repos rather than mocking internal helpers.
- Ship paired coverage for every parser, scanner, or gate:
  - **Adversarial bypass proofs:** comments, string literals, obfuscated or pathological inputs, poisoned `GIT_*` environment variables, and fail-closed error exits.
  - **Idiomatic positive controls:** realistic valid inputs that must pass with zero false positives.
- Preserve Linux/macOS/Windows parity (case sensitivity, path separators, CRLF, Windows process-spawn margins) and split multi-minute git-repo suites so `scripts/run-tests.mjs` LPT scheduling stays well inside Windows CI timeout headroom.

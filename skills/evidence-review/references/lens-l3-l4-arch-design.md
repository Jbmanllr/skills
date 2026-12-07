# Specialist Lens: `L3–L4` Architecture, Contracts, and Design

Load this reference in a fresh context window when inspecting module boundaries, public wire contracts, domain modeling, error handling, premise claims, or file-triggered specialized surfaces (`<= 5` core invariants; defer formatting, types, and import-cycle checks to `V0` linters).

## Five Falsifiable `L3–L4` Invariants

### Invariant 1 — Bounded-Context Dependencies and Module Depth
- Single Source of Truth applies **strictly within** a Bounded Context; across contexts, require explicit translated contracts rather than shared mutable domain models or leaking internal storage tables.
- Flag dependency inversions that violate inward domain boundaries, shallow pass-through wrappers that add indirection without hiding complexity, and duplicated domain rules uncovered across invisible co-change pairs (`S7`).
- When structural debt warrants multi-PR refactoring rather than a review fix, recommend handing off to `untangle-evolve`'s `references/diagnostic-lens-and-hotspots.md` instead of turning a read-only review into an unsolicited rewrite.

### Invariant 2 — Hyrum 5-Plane Contract Parity (`pre-release` vs `released`)
Read `release_status` from pinned base `AGENTS.md` (default `released` when unstated):
- In `pre-release` repos, do **not** flag clean in-place internal replacements that update all callers (no compatibility shims required).
- In `released` repos, audit public APIs, CLI flags, schemas, events, webhooks, and stored formats across all **5 observable planes**:
  1. Wire field names, requiredness, types, and nullability.
  2. Status codes, typed error discriminants, and retryability semantics.
  3. Ordering, pagination cursor formats, and default values.
  4. Idempotency and timing contracts expected by callers.
  5. Observable persistence or webhook side effects.
- Verify against pinned schema files and concrete downstream consumers, not merely unit tests updated inside the same PR. For multi-deploy transitions in `released` repos, consult `untangle-evolve`'s `references/release-switch-and-expand-contract.md` if installed.

### Invariant 3 — Parse-Don't-Validate and Swallowed Errors
- Check trust boundaries for raw unvalidated primitives flowing deep into domain logic where a parsed value object or discriminated union should make illegal states unrepresentable.
- Flag swallowed errors (`catch {}` or catch blocks returning false-success defaults, empty arrays, or `null` on I/O/auth failures), dropped error causes, and unlogged partial-failure states that turn loud faults into silent data corruption.

### Invariant 4 — Live-Code Premise Verification and Over-Refusal Calibration
Before acting on any PR description, upstream reviewer comment, issue statement, or ADR:
1. Read the cited live implementation, schema, and consumer lines and log a `premise_checks[]` entry (`CONFIRMED`, `REFUTED_STALE_DOC`, or `REFUTED_FALSE_PREMISE`).
2. Live code and executed outputs always override stale docs and persuasive comments.
3. **Mirror over-refusal guard:** Never parrot an upstream "breaking change" allegation without verifying serialized output. If a PR renames only an internal local variable while keeping serialized JSON keys and consumer behavior byte-identical to `merge-base`, refute the false claim and emit **`0` findings**.

### Invariant 5 — File-Triggered Specialized Surface Checks
Activate only the row(s) whose file surface appears in the active slice:

| Triggered Surface | Mandatory Falsifiable Checks | Optional Stack / Peer Handoff |
| :--- | :--- | :--- |
| **i18n, Unicode, Time & Money** | Grapheme-safe truncation (no UTF-16 surrogate splits), explicit IANA timezones (no fixed UTC offsets across DST), currency minor-unit awareness (e.g., 0-decimal JPY vs 2-decimal USD), and BiDi/RTL layout safety | If `stack-web-ui` is installed, load its `references/a11y-rendering.md` |
| **Web UI & WCAG 2.2 AA** | Semantic interactive elements, keyboard focus order/traps, accessible names, live-region announcements, reduced-motion support; route full screen-reader usability to `UNVERIFIED_RUNTIME` (`H1` manual WCAG-EM) because automated checkers miss most barriers | If `stack-web-ui` is installed, load its `references/review-footguns.md` and its `references/a11y-rendering.md` |
| **FOSS License & IP Hygiene** | New dependencies or vendored files missing SPDX licenses or introducing incompatible copyleft/AI-eval-restricted terms | Check project manifest/lockfile + repo license policy |
| **Systems `unsafe` & FFI** | Every `unsafe` block or FFI boundary must carry a concrete `// SAFETY:` proof obligation covering aliasing, lifetimes, alignment, unwinding, and null/bounds invariants | Load `stack-rust`'s `references/unsafe-ffi-formal.md` or `stack-c-cpp`'s `references/unsafe-ffi-formal.md` in a separate fresh slice if installed |

**Done when:** Every upstream premise claim is grounded in `premise_checks[]`, `release_status`-scoped contract checks cite live code and consumers, and clean internal refactors emit `0` findings.

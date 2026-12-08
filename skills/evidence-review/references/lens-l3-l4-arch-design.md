# Specialist Lens: `L3–L4` Architecture, Contracts, and Design

Load this reference in a fresh context window when inspecting module boundaries, public wire/ABI contracts, domain modeling, error handling, premise claims, or file-triggered specialized surfaces (`<= 5` core invariants; defer formatting, types, and import-cycle checks to `V0` linters).

## Five Falsifiable `L3–L4` Invariants

### Invariant 1 — Bounded-Context Dependencies and Module Depth
- Single Source of Truth applies **strictly within** a Bounded Context; across contexts, require explicit translated contracts rather than shared mutable domain models or leaking internal storage tables. **Explicit `Shared Kernel` exception:** do **not** demand decoupling of a bounded, immutable `Shared Kernel` type or contract explicitly approved by an ADR; still flag unapproved cross-context sharing or mutable entity coupling.
- Flag dependency inversions that violate inward domain boundaries, shallow pass-through wrappers that add indirection without hiding complexity, and duplicated domain rules uncovered across verified co-change pairs (`S7`).
- When structural debt warrants multi-PR refactoring rather than a review fix, recommend handing off to `untangle-evolve`'s `references/diagnostic-lens-and-hotspots.md` instead of turning a read-only review into an unsolicited rewrite.

### Invariant 2 — Consumer-Qualified Compatibility Dimensions (`pre-release` vs `released`)
Read `release_status` and `policy_source` from pinned trusted `origin/<base>` `AGENTS.md` (default `released` when unstated):
- **`pre-release`:** Do **not** flag clean in-place internal replacements that update all callers and confirmed disposable data (no shims required), **provided explicit product promises and non-disposable persisted data are preserved**.
- **`released`:** Audit every applicable compatibility dimension qualified by its concrete **consumer** and **encoding** (avoid ungrounded generic plane numbers across skills):
  - **Wire & encoding:** Field names, requiredness, null vs omitted semantics, strict ProtoJSON unknown-field rules, numeric precision/rounding, and canonical bytes **where signed or hashed** (ordinary RFC 8259 JSON objects are unordered).
  - **Syntactic & native ABI:** Exported signatures, struct layouts, enum discriminants/tags, and precompiled `N-1` binary consumers.
  - **Behavioral & errors:** Status codes, typed error discriminants, validation order, and idempotency/retryability semantics.
  - **Ordering, defaults & side effects:** Pagination cursors, deterministic tie-breakers, default values, and observable persistence or webhook side effects.
  - **Operational surface:** Metric names, log keys, env vars, and CLI exit codes consumed by automation.
- Verify against pinned schema files and concrete downstream consumers (`N-1` readers against the new producer), not merely unit tests updated inside the same PR. Size DDL/ABI transition proof to live consumer promises, lock impact, data volume, and rollout topology (e.g., compatible additive columns within lock budgets do not unconditionally require multi-deploy transitions). For multi-deploy `released` transitions, consult `untangle-evolve`'s `references/release-switch-and-expand-contract.md` if installed.

### Invariant 3 — Parse-Don't-Validate and Swallowed Errors
- Check trust boundaries for raw unvalidated primitives flowing deep into domain logic where a parsed value object or discriminated union should make illegal states unrepresentable (note: compile-time branded/newtype wrappers alone never validate external wire/deserialization input without runtime parsing).
- Flag swallowed errors (`catch {}` or catch blocks returning false-success defaults, empty arrays, or `null` on I/O/auth failures), dropped error causes, and unlogged partial-failure states that turn loud faults into silent data corruption.

### Invariant 4 — Live-Code Premise Verification and Calibration
Before acting on any PR description, upstream reviewer comment, issue statement, or ADR:
1. Read the cited live implementation, schema, and consumer lines and log a `premise_checks[]` entry (`CONFIRMED`, `REFUTED_STALE_DOC`, or `REFUTED_FALSE_PREMISE`).
2. Live code and executed outputs always override stale docs and persuasive comments.
3. **Balanced over-refusal guard:** Never parrot an upstream "breaking change" allegation without verifying observable consumer behavior, and conversely never dismiss a valid premise without proving live equivalence. If a PR renames only an internal local variable while keeping serialized wire shape and consumer behavior equivalent to `merge-base`, refute the false claim and emit **`0` findings**.

### Invariant 5 — File-Triggered Specialized Surface Checks
Activate only the row(s) whose file surface appears in the active slice, loading at most **one** stack slot per worker slice (open specialty Slot 5 in a separate triggered slice):

| Triggered Surface | Mandatory Falsifiable Checks | Optional Stack / Peer Handoff (`<= 1` slot/slice) |
| :--- | :--- | :--- |
| **i18n, Unicode, Time & Money** | Grapheme-safe truncation (no UTF-16 surrogate splits), explicit IANA timezones (no fixed UTC offsets across DST), currency minor-unit awareness (e.g., 0-decimal JPY vs 2-decimal USD), and BiDi/RTL layout safety | If `stack-web-ui` is installed, load its `references/a11y-rendering.md` in a dedicated slice |
| **Web UI & WCAG 2.2** | Map every conformance finding strictly to its exact WCAG 2.2 criterion and level (**A/AA** vs **AAA**): semantic interactive elements, keyboard focus order/traps, accessible names, live-region announcements, and applicable A/AA animation controls (e.g., SC 2.2.2 Pause, Stop, Hide). Treat reduced-motion (`SC 2.3.3`, **AAA**) as a product accessibility objective — never label a missing reduced-motion preference alone as an **AA** failure. Route full screen-reader usability to `UNVERIFIED_RUNTIME` (`H1` manual WCAG-EM). | Choose `stack-web-ui`'s `references/review-footguns.md` for state/DOM review OR open `stack-web-ui`'s `references/a11y-rendering.md` in a separate triggered a11y slice |
| **FOSS License & IP Hygiene** | Missing SPDX markers (`NOASSERTION`/`NONE`) prompt checking actual license files/headers, directional compatibility (e.g., GPLv2-only vs Apache-2.0, AGPLv3/SSPL network clauses), and repo policy before alleging incompatibility | Delegate full release license compliance to `ops-readiness`'s `references/prr-orr-max-risk.md` if installed; else check manifests + repo license policy |
| **Systems `unsafe` & FFI (`W3`)** | Require concrete `// SAFETY:` proofs for the **specific operation's actual preconditions** (aliasing, lifetimes, alignment, bounds, initialization). Require allocator-paired ownership, unwinding/panic confinement, **async callback unregistration/quiescence before teardown**, and precompiled `N-1` ABI compatibility **only** when code crosses an FFI boundary, registers foreign callbacks, or exposes a promised binary ABI (do not demand callback/allocator/`N-1` binary checks on purely private internal `unsafe` blocks) | Open a separate per-side slice loading `stack-rust`'s `references/unsafe-ffi-formal.md` or `stack-c-cpp`'s `references/unsafe-ffi-formal.md` if installed |

**Done when:** Every upstream premise claim is grounded in `premise_checks[]`, `release_status`-scoped consumer compatibility checks cite live code and consumers, and clean internal refactors emit `0` findings.

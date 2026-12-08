# Scientific Debugging to Minimal RED Regression Test

When the `diagnosing-bugs` skill is installed, load it first for deep root-cause diagnosis and return to Section 5 below to convert its 1-minimal reproducer into a permanent Pack A `RED` regression test at the owning public seam. Follow Sections 1–4 below as the standalone fallback for single-skill installs when `diagnosing-bugs` is absent.

## 1. Duhem-Quine Falsification Discipline

Every failing observation tests a bundle: `(H ∧ A ∧ M) => P`, where `H` is the suspected defect hypothesis, `A` are auxiliary environment/data assumptions, and `M` is the measurement/test harness. A failing prediction can falsify `A` or `M` instead of `H` — never jump straight to leaf-patching production code on the first plausible guess.

1. **Establish a deterministic RED loop first:** Run the exact failing command and capture raw stdout, stderr, and exit code before forming a theory.
2. **Prove pre-existing vs. introduced (`merge-base` & `git bisect run`):** Never dismiss a failure as "pre-existing" from memory. Reproduce the exact command on `merge-base` (or clean baseline commit). When bisecting a regression with `git bisect run`:
   - Verify **monotonicity** first (clean good base, failing bad head, non-flaky predicate) and pass **`--first-parent`** on merge-heavy histories so non-green intermediate topic commits do not poison the search.
   - Return exit **`125`** to skip unbuildable or untriable commits — and explicitly **map exit `126` (not executable) and `127` (command not found) -> `125`** (otherwise `git bisect run` treats `126`/`127` as normal `bad` commits and pinpoints the wrong commit).
   - Guard unexpected **`exit > 127`** codes (which abort `git bisect run` immediately); reserve **`exit 255`** intentionally only for fatal harness/environment faults that must halt bisection.
3. **List at least two rival hypotheses (`Hyp-1`, `Hyp-2`, ...):** Competing-hypothesis framing prevents confirmation bias and leaf-patching (patching symptoms at one call site while the shared root cause remains broken).

## 2. Hypothesis -> Falsifier Loop

For each active hypothesis `Hyp-i`, state **before running any experiment**:

- **Prediction (`P`):** What specific, observable measurement MUST appear if `Hyp-i` is true.
- **Falsifier (`not P`):** What observation immediately refutes `Hyp-i` and eliminates it from contention.
- **Cheapest discriminating probe:** Choose the smallest read-only inspection, targeted log/assertion, or isolated replay that separates `Hyp-1` from `Hyp-2` in one step.

- **Positive control on the measurement path (`M`) before eliminating `Hyp-i`:** Per Duhem–Quine (`(H ∧ A ∧ M) => P`), a silent or miswired probe (`M` broken) produces a false `not P` and eliminates the true root cause. Before pruning `Hyp-i` on a negative observation, verify the measurement path with a **positive control** (confirming the logger, breakpoint, assertion, or metric actually fires on a known-triggered case or deliberate perturbation).

Stop guessing when a verified probe refutes `Hyp-i`: record the refuting evidence, prune `Hyp-i`, and refine the remaining hypotheses. Keep temporary diagnostic probes cleanly tagged (or outside committed files) and remove them before finalizing the fix.

## 3. Delta Debugging (`ddmin` / `HDD*`) to Minimal Reproducer

Once the bug reproduces reliably, shrink the failing input, fixture, or test sequence using **3-valued Delta Debugging** (`PASS` / `FAIL` / `UNRESOLVED`) before fixing:

1. **Classify outcomes strictly (`PASS` / `FAIL` / `UNRESOLVED`):** Treat a candidate as `FAIL` ONLY when it reproduces the **exact target failure signature** (same error type, stack/location, or wrong output). Classify malformed/unbuildable candidates or unrelated crashes as **`UNRESOLVED`** (discarding them rather than treating them as `PASS` or `FAIL`).
2. **Apply `ddmin` (or `HDD*` for hierarchical inputs):** Split into `n` subsets (starting at `n = 2`). First test each subset (`ddmin` reduces to subset and resets `n = 2` on `FAIL`); if no subset fails, test complements and on complement `FAIL` reduce to that complement with `n = max(n - 1, 2)`; otherwise double granularity (`min(2n, |c|)`) until `1-minimal`. For structured syntax trees (ASTs, JSON, SQL, HTML), prefer hierarchical reduction (`HDD*`) over raw line splitting to minimize `UNRESOLVED` probes.
3. **Separate 1-minimality from causal identity:** `1-minimality` proves only that removing any single remaining element stops triggering `FAIL` — it does **not** prove the reduced witness shares the original root cause if the failure predicate was too loose. Confirm the minimized reproducer preserves the exact root-cause signature of the unreduced failure.

## 4. Handling Order-Dependent or Timing Failures

Before assuming a failure is random or adding sleeps/retries:

- **Bidirectional isolated vs. suite-order check:**
  - **Passes alone / fails in-suite:** Hunt for leaked global state, shared DB rows, uncleared module singletons, or unawaited timers left behind by an earlier test.
  - **Fails alone / passes in-suite:** Distinguish **missing fixture/init state** (hidden dependence on state, env vars, or caches seeded by an earlier test — make the test self-contained) from a **cold-start JIT / connection-pool warmup flake** (failing alone only on a cold first run under a tight timeout or latency check while passing once warmed up in-suite — replace wall-clock thresholds with deterministic assertions or counted-work budgets).
- **Contention replay:** Run the minimal reproducer under deterministic scheduling or parallel worker load (`N` repeated runs) to expose races. For quarantine policy, retry caps (`retries = 0`), and host admission, load `harness-gating`'s `references/flakiness-and-ratchets.md` if installed (otherwise never mask a flake with unconditional retries or fixed `sleep` calls).

## 5. Promote Reproducer to Permanent RED Test & Post-Fix Falsification

1. Translate the 1-minimal reproducer into a focused regression test at the **owning public seam** (with independent expected values derived from the specification, not from the buggy code).
2. Run the test and confirm **RED** on the exact defect assertion (verify TOGA attribution — the assertion fails, not an unrelated setup crash).
3. Implement the smallest root-cause fix (never a leaf patch hiding the symptom), confirm **GREEN**, and verify a temporary revert of the fix turns the new test **RED** again.
4. **DBGBENCH post-fix falsification gate:** Do not stop once the minimized test passes — replay the **original unreduced failing witness** AND test **symmetric/sibling edge cases** (adjacent boundaries, dual inputs, alternate callers of the same defect class) to prove the root cause rather than only the shrunk witness is fixed.
5. Run `node <skill-dir>/scripts/weak-assert-scan.mjs --files <regression-test-file> --format json` and require **exit `0`** (`0` blocking findings; review any advisory heuristics manually).

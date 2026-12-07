# Scientific Debugging to Minimal RED Regression Test

When the `diagnosing-bugs` skill is installed, load it first for deep root-cause diagnosis and return to Section 5 below to convert its 1-minimal reproducer into a permanent Pack A `RED` regression test at the owning public seam. Follow Sections 1–4 below as the standalone fallback for single-skill installs when `diagnosing-bugs` is absent.

## 1. Duhem-Quine Falsification Discipline

Every failing observation tests a bundle: `(H ∧ A ∧ M) => P`, where `H` is the suspected defect hypothesis, `A` are auxiliary environment/data assumptions, and `M` is the measurement/test harness. A failing prediction can falsify `A` or `M` instead of `H` — never jump straight to leaf-patching production code on the first plausible guess.

1. **Establish a deterministic RED loop first:** Run the exact failing command and capture raw stdout, stderr, and exit code before forming a theory.
2. **Prove pre-existing vs. introduced (`merge-base` check):** Never dismiss a failure as "pre-existing" from memory. Reproduce the exact command on `merge-base` (or clean baseline commit) before attributing origin.
3. **List at least two rival hypotheses (`H1`, `H2`, ...):** Competing-hypothesis framing prevents confirmation bias and leaf-patching (patching symptoms at one call site while the shared root cause remains broken).

## 2. Hypothesis -> Falsifier Loop

For each active hypothesis `H_i`, state **before running any experiment**:

- **Prediction (`P`):** What specific, observable measurement MUST appear if `H_i` is true.
- **Falsifier (`not P`):** What observation immediately refutes `H_i` and eliminates it from contention.
- **Cheapest discriminating probe:** Choose the smallest read-only inspection, targeted log/assertion, or isolated replay that separates `H1` from `H2` in one step.

Stop guessing when a probe refutes `H_i`: record the refuting evidence, prune `H_i`, and refine the remaining hypotheses. Keep temporary diagnostic probes cleanly tagged (or outside committed files) and remove them before finalizing the fix.

## 3. Delta Debugging (Minimal Reproducer)

Once the bug reproduces reliably, shrink the failing input, fixture, or test sequence using binary-split **Delta Debugging (`ddmin`)** before fixing:

1. Split the failing input/steps in half; test each half independently.
2. If either half still reproduces the exact same failure signature, discard the other half and repeat.
3. If neither half reproduces alone, split into smaller subsets (`n = 4, 8, ...`) and test complements (removing one subset at a time) until removing *any* remaining piece makes the failure disappear.
4. Confirm the minimized reproducer is **1-minimal** and preserves the original root cause (verify the stack trace, error code, or wrong output matches the full bug — not a newly introduced syntax or fixture error).

## 4. Handling Order-Dependent or Timing Failures

Before assuming a failure is random or adding sleeps/retries:

- **Isolated vs. suite-order check:** Run the failing test alone vs. after its predecessor file; if it passes alone and fails in-suite, hunt for leaked global state, shared DB rows, uncleared module singletons, or unawaited timers.
- **Contention replay:** Run the minimal reproducer under deterministic scheduling or parallel worker load (`N` repeated runs) to expose races. For quarantine policy, retry caps (`retries = 0`), and host admission, load `harness-gating`'s `references/flakiness-and-ratchets.md` if installed (otherwise never mask a flake with unconditional retries or fixed `sleep` calls).

## 5. Promote Reproducer to Permanent RED Test

1. Translate the 1-minimal reproducer into a focused regression test at the **owning public seam** (with independent expected values derived from the specification, not from the buggy code).
2. Run the test and confirm **RED** on the exact defect assertion (verify TOGA attribution — the assertion fails, not an unrelated setup crash).
3. Implement the smallest root-cause fix (never a leaf patch hiding the symptom), confirm **GREEN**, and verify a temporary revert of the fix turns the new test **RED** again.
4. Run `node scripts/weak-assert-scan.mjs --files <regression-test-file> --format json` and confirm `0` findings.

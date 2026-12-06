# Volume 04 Charter — Theoretical CS, Programming Languages & Formal Methods

- **Target Directory:** `04-theoretical-cs-plt-and-formal-methods/`
- **Domain Mission:** Synthesize computability, complexity, algorithmics, programming language semantics, type & memory systems, compiler/runtime engineering, program synthesis, and formal verification — tying formal limits directly to software engineering practice.

## Core Questions
1. Which problems are undecidable or computationally intractable, and what practical algorithmic escapes (approximation, parameterization, sketching, cache-obliviousness) work?
2. How do type systems, ownership/GC memory management, and language-level memory models eliminate whole classes of concurrency and safety bugs?
3. How do modern IRs, incremental parsers, equality saturation, and JIT/Wasm runtimes trade compilation time, portability, and execution speed?
4. Where do static analysis, model checking, program synthesis, and mechanized theorem proving deliver verified ROI vs prohibitive maintenance cost?

## Anchor Problem Classes (Named Items Are Examples, Not Mandatory Checkboxes)
1. **Computability & Automata Theory:** Finite automata, regexes & ReDoS complexity traps, CFGs/PDAs, Chomsky hierarchy, Turing machines, undecidability, Halting problem, Rice's theorem.
2. **Computational Complexity & Hardness:** Time/space hierarchies, P/NP/co-NP/PSPACE/BPP/#P/PH, reductions, parameterized (FPT) & fine-grained complexity (SETH/3SUM), approximation hardness/PCP, communication/circuit complexity, smoothed analysis.
3. **Algorithms & Data Structures:** Asymptotic & amortized analysis, DP, greedy/matroids, graphs/flows, string/indexing algorithms, computational geometry, randomized/streaming/sketching (HLL, Count-Min, Bloom/Xor), cache-oblivious/external-memory & persistent structures.
4. **Programming Language Semantics, Paradigms & Metaprogramming:** Operational, denotational & axiomatic semantics; lambda calculi; imperative, OOP, FP, logic, dataflow, array & reactive paradigms; hygienic macros, staged metaprogramming & DSL semantics.
5. **Type Systems, Memory Management & Language Concurrency Semantics:** Soundness, Hindley-Milner, System F, subtyping/variance, ownership/linear/affine & borrow checking, session types, algebraic effects, refinement/dependent & gradual types; GC vs arenas/ownership; **language-level memory models & data races** (`C++11`/Rust/Java DRF-SC), actors, CSP, STM & structured concurrency semantics.
6. **Compilers, Incremental Parsers, Runtimes & WebAssembly:** Parsing (LL/LR/GLR/PEG, incremental Tree-sitter/red-green trees), LSP/DAP tooling internals, IRs (SSA, CPS, MLIR & e-graphs/equality saturation), optimizations, GPU kernel compilers (Triton), AOT/JIT tiering & `Wasm`/`WASI 0.3` Component Model.
7. **Static Analysis, Program Synthesis & Formal Verification:** Dataflow analysis, abstract interpretation, points-to/taint, symbolic/concolic execution; Hoare, separation & incorrectness logic; model checking (`TLA+`, SPIN), theorem proving (`Lean 4`, Rocq, Isabelle), deductive verifiers (Dafny, Verus, Kani), SyGuS/CEGIS & neuro-symbolic synthesis, formal-methods ROI.
8. **Quantum & Unconventional Computing Foundations:** Quantum circuit model, BQP, Shor/Grover/QPE with realistic resource/oracle caveats, quantum error correction (`qLDPC`/surface-code thresholds), neuromorphic/probabilistic computing boundaries.

## Open Frontier & Creative Mandate
Explore verified compilation (CompCert/Lean-MLIR), industrial formal methods ROI, e-graphs, and empirical evidence on static vs dynamic typing. Split or expand dossiers freely within budget.

## Out-of-Scope (Cross-Link Instead)
- Pure mathematical logic & category theory → **Vol 01**
- Hardware CPU memory consistency models, lock-free atomics/RCU, linkers & binary ABIs → **Vol 05**
- Build systems, package resolution & AST codemods → **Vol 06**
- Dynamic testing, fuzzing & deterministic simulation → **Vol 07**
- Security vulnerability triage (SAST/EPSS/KEV) → **Vol 12**

## Authoritative Ecosystems (Non-Exhaustive Leads)
ACM POPL / PLDI / OOPSLA / ICFP / STOC / FOCS · CAV · WebAssembly / LLVM / MLIR / Rust / Lean 4 official specs & repos · Harper PFPL (open PDF).

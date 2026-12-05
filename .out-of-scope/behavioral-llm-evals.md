# Out of Scope: Behavioral LLM Evaluation Harnesses

This repository does **not** implement LLM execution runners, multi-arm behavioral benchmarks, LLM-as-judge rubrics, Docker sandboxes, or statistical inference engines.

## Why

1. **Single clear boundary:** Sibling repository `../llm-eval` (`Jbmanllr/llm-eval`, Apache-2.0, Python >= 3.12) owns the complete scientific behavioral evaluation stack (Inspect AI 3-arm / 5-arm protocol, `eval-stats`, sealed Holdout, pure host graders, and Docker `--network=none` Gate 1 / Gate 3 security scanners).
2. **Zero-LLM guarantee here:** Keeping `Jbmanllr/skills` 100% deterministic, zero-LLM, and zero-network-by-default ensures `< 1 s` local feedback and zero API cost or credential requirements for contributors and CI.
3. **Clean seam:** `skill-doctor` aligns its rule metadata 1:1 with `../llm-eval`'s Gate 0 (`G0_*`) and Spec 04 portability diagnostic codes so static checks and behavioral evaluation share one canonical vocabulary.

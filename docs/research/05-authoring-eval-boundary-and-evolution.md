# Authoring vs. Behavioral Evaluation Boundary, Ecosystem Landscape, and Trace-Grounded Evolution

- **Status:** Active Reference (`pre-release`)
- **Last Verified:** `2026-12-05`
- **Scope:** Architectural boundary between skill authoring (`Jbmanllr/skills`) and behavioral evaluation / trace-grounded optimization (`Jbmanllr/llm-eval`, private `pre-release`), escalation ladder from daily spot-checks to confirmatory multi-arm campaigns, 2026 behavioral skill-evaluation ecosystem (including live audit of `microsoft/waza`, `claude plugin eval`, OpenAI `eval-skills`, and `SkillBuffBench v2`), code-first grading evidence (`arXiv:2611.14581`), trace-grounded skill evolution horizon, statistical reality checks, and the canonical CLI handoff contract.
- **Related Repo Docs:** [`docs/research/README.md`](./README.md) · [`AGENTS.md`](../../AGENTS.md) · [`GLOSSARY.md`](../../GLOSSARY.md) · [`CONTRIBUTING.md`](../../CONTRIBUTING.md) · [`ADR-0001`](../adr/0001-skill-doctor-architecture-and-rule-unification.md) · [`llm-eval-handoff.md`](../../skills/author-skill/references/llm-eval-handoff.md) · [`.out-of-scope/behavioral-llm-evals.md`](../../.out-of-scope/behavioral-llm-evals.md)

> **Epistemic Convention:** Throughout this document, **Verified Facts** reflect direct live inspection of upstream source code, release tags, commit SHAs, official docs, and published papers on `2026-12-05`; **Empirical Findings** report exact sample sizes (`n`), effect sizes, confidence intervals (`CI`), and methodological caveats; planned capabilities, unmeasured cross-harness comparisons, and in-progress benchmark runs are explicitly marked **`[Unverified]`**.

---

## Table of Contents

- [Executive Summary](#executive-summary)
- [1. Why Authoring Repos Must Stay Strictly Decoupled from Behavioral Eval Harnesses](#1-why-authoring-repos-must-stay-strictly-decoupled-from-behavioral-eval-harnesses)
  - [1.1 Light-Coupling Architecture and Bundle Cleanliness](#11-light-coupling-architecture-and-bundle-cleanliness)
  - [1.2 Explicit Responsibility Split](#12-explicit-responsibility-split)
  - [1.3 The Honest Static-vs-Runtime Boundary](#13-the-honest-static-vs-runtime-boundary)
- [2. Escalation Ladder: From Daily 4-Gesture Spot-Check to Formal Multi-Arm Evaluation](#2-escalation-ladder-from-daily-4-gesture-spot-check-to-formal-multi-arm-evaluation)
  - [2.1 Why Over-Engineered Eval Pipelines Become Statistical Theater](#21-why-over-engineered-eval-pipelines-become-statistical-theater)
  - [2.2 Four-Rung Decision Matrix](#22-four-rung-decision-matrix)
  - [2.3 Concrete Escalation Criteria](#23-concrete-escalation-criteria)
- [3. Behavioral Skill Evaluation Ecosystem Snapshot (2026)](#3-behavioral-skill-evaluation-ecosystem-snapshot-2026)
  - [3.1 Master Comparison Table (Verified Live 2026-12-05)](#31-master-comparison-table-verified-live-2026-12-05)
  - [3.2 Deep-Dive: Live Primary-Source Audit of `microsoft/waza`](#32-deep-dive-live-primary-source-audit-of-microsoftwaza)
  - [3.3 Profiles of Major Behavioral Evaluation Tools](#33-profiles-of-major-behavioral-evaluation-tools)
  - [3.4 2026 Ecosystem Consolidations and Graveyard Watch](#34-2026-ecosystem-consolidations-and-graveyard-watch)
  - [3.5 Code-First Grading Evidence (`arXiv:2611.14581` with Full A1/A2/A3 Nuance)](#35-code-first-grading-evidence-arxiv261114581-with-full-a1a2a3-nuance)
- [4. Trace-Grounded Skill Evolution & Automated Optimization Horizon](#4-trace-grounded-skill-evolution--automated-optimization-horizon)
  - [4.1 Comparative Landscape of Trace-Grounded Skill Optimizers](#41-comparative-landscape-of-trace-grounded-skill-optimizers)
  - [4.2 Key System Architectures and Verified Caveats](#42-key-system-architectures-and-verified-caveats)
  - [4.3 Statistical Reality Check (2026 Empirical Limits)](#43-statistical-reality-check-2026-empirical-limits)
  - [4.4 Five Recommended Safeguards Before Automated Evolution Ships](#44-five-recommended-safeguards-before-automated-evolution-ships)
- [5. Canonical Handoff Contract Between `Jbmanllr/skills` and `Jbmanllr/llm-eval`](#5-canonical-handoff-contract-between-jbmanllrskills-and-jbmanllrllm-eval)
  - [5.1 Light-Coupling Flow](#51-light-coupling-flow)
  - [5.2 Pre-Flight and Zero-Eval-Leakage Rules](#52-pre-flight-and-zero-eval-leakage-rules)
  - [5.3 Canonical Spec 05 CLI Handoff Pipeline](#53-canonical-spec-05-cli-handoff-pipeline)
  - [5.4 Exit Codes, Tri-State Verdicts, and Sealed Holdout Isolation](#54-exit-codes-tri-state-verdicts-and-sealed-holdout-isolation)
- [6. Primary Source Index](#6-primary-source-index)
  - [6.1 Repositories and Releases Verified Live (`2026-12-05`)](#61-repositories-and-releases-verified-live-2026-12-05)
  - [6.2 Peer-Reviewed Papers and Preprints](#62-peer-reviewed-papers-and-preprints)
  - [6.3 Official Guides and Sibling Research Pointers](#63-official-guides-and-sibling-research-pointers)

---

## Executive Summary

A reusable Agent Skills repository (`Jbmanllr/skills`) and a scientific behavioral evaluation harness (`Jbmanllr/llm-eval`) operate under incompatible operational, security, and statistical constraints. Combining them into a single repository corrupts both: authoring PRs inherit API-key secrets, Docker daemon overhead, and stochastic CI flakes, while distributed `skills/<name>/` bundles risk leaking grading scripts, test fixtures, or holdout tasks to the very agents consuming the skills.

Live primary-source verification on **2026-12-05** across **24 GitHub repositories** (23 public + 1 private `pre-release` companion) and **24 peer-reviewed papers and preprints** (23 arXiv + 1 ACL Anthology) establishes five core conclusions for `Jbmanllr/skills`:

1. **Strict Repository Decoupling Is Non-Negotiable:** `Jbmanllr/skills` owns authoring, the **Open 5-Key Core** portability contract, deterministic sub-second static linting (`@jbmanllr/skill-doctor`, zero LLM calls, zero default network egress), and read-only catalog health audits. Companion repository `Jbmanllr/llm-eval` (private, `pre-release`; Python `>= 3.12`; `Apache-2.0` `LICENSE` and `src/llm_eval/security/_gate0.py` currently reside on `feat/v0.1-core`, not `main`) owns multi-arm behavioral experiments (`Absent` / `Available` / `Forced` and 5-arm `v1 vs v2`), paired statistical inference, sealed encrypted holdouts, offline `--network=none` Docker **Gate 1** security execution, and a planned v0.2 **Gate 3** dynamic canary blueprint (isolated internal network + controlled trap sink; `llm-eval security` currently accepts `0`, `1`, `0,1` only; operational Gate 3 behavior is `[Unverified]`). Skills cross the boundary strictly as **read-only directory paths or immutable Git commit SHAs**.
2. **Match Evaluation Weight to Risk and Statistical Power:** Everyday personal or exploratory skills follow the **4-gesture workflow** in [`AGENTS.md`](../../AGENTS.md) (observe a real RED failure -> draft concise `SKILL.md` -> run sub-second Gate 0 -> spot-check 3–5 realistic prompts with/without skill plus fresh-context forward-testing, checking that `SKILL.md` was actually read). Formal statistical certification requires substantially larger task budgets: [`arXiv:2611.40028v1`](https://arxiv.org/abs/2611.40028) reports **0** anytime-valid betting admissions from `10` paired units on `SWE-Skills-Bench` alone; on `SkillsBench` (`18` paired units), per-exam betting admits `17` skills and `21/87` Benjamini–Hochberg (BH) admissions replicate on held-out configs, while resubmission-proof online `e-LOND` library control averages only **`2.4/87`** (`0–5` across `90%` of arrival orders), with median budgets of **`127`** (operational `e-LOND`) or **`88`** (even horizon) paired units.
3. **Interim Behavioral Runners Bridge Everyday CI and Formal Campaigns:** When fast cross-harness routing/regression checks are needed without a full confirmatory campaign — or while v0.2 adapters (`CodexCli`, `AntigravityCli`, `[Unverified]`) remain queued in `Jbmanllr/llm-eval` — **`promptfoo`** (`v0.127.0`, MIT post-OpenAI acquisition, native `skill-used` / `not-skill-used` across Claude Agent SDK, Codex SDK, and OpenCode) is the cleanest zero-infrastructure interim runner. A live audit of **`microsoft/waza`** (`v0.42.2`, MIT, Go, `1,532★`) shows a mature Go CLI with 13 native graders, Wilson/bootstrap/`pass^k`/Hoeffding statistics, optional Harbor Docker export/import, and `waza optimize`, but its native execution engine is currently bound to `copilot-sdk` (host fixture copy only; native sandboxing `#544/#545` not yet shipped), making `promptfoo` and **`alibaba/skill-up`** (`v0.16.0`, Apache-2.0, Docker/OpenSandbox, **five** native engines in `factory.go`: `claude_code`, `codex`, `qodercli`, `qwen_code`, `opencode`, plus custom HTTP/CLI) better immediate multi-harness complements (no unified cross-runner benchmark on identical `Jbmanllr/skills` tasks has been run yet, `[Unverified]`).
4. **Code-First Grading Beats Uncalibrated LLM Judges — With Honest Nuance on Policy Compliance:** Primary-source verification of [`arXiv:2611.14581v1`](https://arxiv.org/abs/2611.14581) (`2,160` `tau2-bench` episodes, `120` stratified double-annotated episodes weighted to the `2,160` population) confirms that deterministic native scoring (`0.818` A1 human agreement, `0.070` false-pass rate, `11/11` unweighted forbidden-write cases caught) and zero-LLM commit-boundary checks (`0.766` A1, `11/11` forbidden writes caught, only `2/55` valid episodes falsely failed) decisively outperform `gpt-4.1-mini` LLM judges (`0.584–0.622` A1, `0.378–0.399` false-pass rate, `0–1/11` forbidden writes caught). Scaling to `gpt-5.6 Sol` with policy catches `11/11` forbidden writes only by over-rejecting `40/55` fully correct episodes. Crucially, however, on **A2 policy compliance**, LLM Judge (`0.672`) and Judge-P (`0.671`) numerically edged native scoring (`0.653`) and boundary checks (`0.595`), with no pairwise significance and **no evaluator beating the trivial always-"compliant" baseline (`0.688`)** — showing that policy compliance remains genuinely hard for both automated evaluators and human annotators (round-2 human agreement `0.742`, Cohen's $\kappa = 0.306$).
5. **Automated Trace-Grounded Skill Evolution Is High-Potential but Variance-Limited:** Systems such as `microsoft/SkillOpt` (NeurIPS 2026 Spotlight), `HKUST-KnowComp/skillrevise` (EMNLP 2026 Findings), `alchaincyf/darwin-skill` v3.0, `gepa-ai/gepa` (`gskill`), `sentient-agi/EvoSkill` v1/v2, and `skillberry-ai/cap-evolve` replace brittle one-shot generation and damaging feedback-free self-rewriting (`arXiv:2611.25534v1`, `-15` points on SkillsBench) with trace-grounded revision loops. Yet JetBrains Research ([`arXiv:2609.12742v1`](https://arxiv.org/abs/2609.12742)) demonstrates that on single-repository held-out splits of **20–26 Kotlin tasks** (`$182.48–$484.81` optimization spend across GEPA and SkillOpt, with `ktorio/ktor` SkillOpt reaching `$484.81` / `25.2 h`), GEPA (`+4.9 pp`) and SkillOpt (`+0.1 pp`) are **statistically inseparable from agent run-to-run variance**. Any automated optimizer must therefore remain strictly external to `Jbmanllr/skills` and satisfy **five recommended pre-evolution research safeguards** (distinct from the owner-set 4-gesture workflow in [`AGENTS.md`](../../AGENTS.md)) before a revised skill is proposed for merge.

---

## 1. Why Authoring Repos Must Stay Strictly Decoupled from Behavioral Eval Harnesses

### 1.1 Light-Coupling Architecture and Bundle Cleanliness

Embedding an LLM evaluation harness inside a public Agent Skills repository creates four structural failure modes documented in [`.out-of-scope/behavioral-llm-evals.md`](../../.out-of-scope/behavioral-llm-evals.md) and [`ADR-0001`](../adr/0001-skill-doctor-architecture-and-rule-unification.md):

1. **Bundle Contamination & Evaluation Leakage:** Package managers such as `npx skills add Jbmanllr/skills` install directories under `skills/<name>/` directly into end-user agent workspaces. Any `evals/`, grader scripts, expected-output rubrics, or holdout fixtures placed inside `skills/<name>/` become readable by the agent at runtime — inflating apparent skill performance, triggering *evaluation awareness*, and bloating installed catalogs. Note the explicit design contrast with Anthropic's first-party **`claude plugin eval`** (Claude Code `v2.1.269+`), which stores case directories inside `<plugin>/evals/` alongside `.claude-plugin/plugin.json`: while co-located plugin suites work inside a vendor plugin ecosystem, `Jbmanllr/skills` distributes harness-agnostic standalone skill bundles (with vendor plugin manifests forbidden) and therefore enforces a strict **zero-eval-files-inside-`skills/<name>/`** boundary.
2. **Secret and Cost Contamination in Zero-Secret CI:** Authoring CI in `Jbmanllr/skills` runs with zero provider API keys, zero outbound network access, and sub-second latency (`npm run validate`, `npm run typecheck`, `npm test`, `npm run docs:check`). Injecting live LLM calls or provider SDKs forces secret management onto fork PRs, creates rate-limit flakiness, and encourages contributors to weaken or bypass checks.
3. **Runtime and Dependency Bloat:** `@jbmanllr/skill-doctor` runs on Node `>= 22.20.0` with a single runtime dependency (`yaml`). A scientific behavioral harness requires Python `>= 3.12`, Inspect AI, Docker Compose isolation, a numerical/statistical core (`numpy` and `scipy` only — `Jbmanllr/llm-eval`'s `pyproject.toml` omits `statsmodels`, which `docs/research/permissive-stats-libraries.md` explicitly notes is unnecessary), and multi-scanner Gate 1 OCI images (`NVIDIA/SkillSpector`, `cisco-ai-defense/skill-scanner`). Merging both stacks duplicates data contracts and slows every developer loop.
4. **Evaluator-Author Independence:** As formal holdout design (`ADR-0013` in `Jbmanllr/llm-eval`, private `pre-release`: `docs/adr/0013-sealed-holdout-isolation-and-commit-reveal-exports.md`) establishes, confirmatory holdout tasks and oracles must reside physically outside the skill repository so that neither human editors nor skill-authoring agents can accidentally read or overfit to them.

### 1.2 Explicit Responsibility Split

| Concern | `Jbmanllr/skills` (Authoring & Static Gate 0) | `Jbmanllr/llm-eval` (Behavioral & Dynamic Evals, Private `pre-release`) |
|---|---|---|
| **Primary artifact** | Reusable `skills/<name>/SKILL.md`, `references/`, `scripts/`, `assets/` | Experiment manifests (`manifest.toml`), locks (`manifest.lock.json`), immutable `.eval` logs, sealed holdouts, statistical gates |
| **Runtime & dependencies** | Node `>= 22.20.0` ESM, single runtime dep (`yaml`) | Python `>= 3.12`, Inspect AI (`0.3.295`), `pytest`, `numpy`/`scipy` (no `statsmodels`), Docker |
| **Network & LLM spend** | **Zero LLM calls**, **zero default network egress**, `0 USD` | Keyless Tier 0 (`mockllm`, `oracle-check`, Gate 0–1) + budget-capped live spend (`--max-budget-usd`) |
| **Security scope** | Static **Gate 0** (Unicode Bidi/Tags/homoglyphs, magic-first binaries/polyglots, symlinks, strict YAML, remote pipes, oversight bypasses, router-steering) | Static **Gate 0** (aligned by finding kind + `G0_DIGEST_MISMATCH`) + offline `--network=none` Docker **Gate 1** (`SkillSpector --no-llm`, `cisco-ai-skill-scanner`) + planned v0.2 dynamic canary **Gate 3** blueprint (internal network + controlled sink; `llm-eval security` currently accepts `0`, `1`, `0,1` only, `[Unverified]`) |
| **Catalog & portability** | Enforces **Open 5-Key Core**, capability-neutral prose, flat depth 1, per-harness budgets, Jaccard + Okapi BM25 collision matrix (`--mode repo` / `--mode catalog`) | Enforces confirmatory 20% catalog budget headroom, cross-harness `HarnessAdapter` staging, `P6a` multi-turn triggering extraction |
| **Behavioral claims** | **Never claims Skill Lift** from static lint scores | Measures paired **Skill Lift** (`B - A`, `C - A`, `C - B`) and `v1 vs v2` (`B2 - B1`) with confidence intervals and tri-state non-inferiority gates |
| **Coupling interface** | Read-only directory path (`skills/<name>`) + immutable Git commit SHA (`git rev-parse HEAD`) | CLI handoff runbook ([`llm-eval-handoff.md`](../../skills/author-skill/references/llm-eval-handoff.md)); zero shared runtime imports |

### 1.3 The Honest Static-vs-Runtime Boundary

Static linting and behavioral evaluation measure **orthogonal properties**:

- **Static linting catches structural breakage, parser drops, catalog overload, and Gate 0 hygiene** in `< 1 s` at `$0`. Without it, skills silently fail to load due to UTF-8 BOMs, duplicate YAML keys, UTF-16 description limits (Copilot CLI), or depth `> 1` discovery skips (Antigravity / Gemini CLI) — see [`02-cross-harness-portability-and-limits.md`](./02-cross-harness-portability-and-limits.md) and [`03-static-linting-smells-and-catalog-health.md`](./03-static-linting-smells-and-catalog-health.md).
- **Static scores do NOT predict runtime Skill Lift:** In NVIDIA ACES ([`arXiv:2608.20614v1`](https://arxiv.org/abs/2608.20614)), across **`n = 62` matched skills**, the Spearman rank correlation between Tier 1 static quality scores and live runtime *Skill Lift* is **$\rho = -0.0181$** (95% CI $[-0.2667, +0.2327]$), and between Tier 2 LLM-judge document reviews and live *Skill Lift* is **$\rho = -0.0266$** (95% CI $[-0.2745, +0.2247]$) — both statistically indistinguishable from zero. Separately, comparing structural static scores against LLM-judge ratings across `145` skills yielded only $\rho = 0.14$, which the authors note *"deserves replication"*.
- **Composition and retrieval strategy drive outcomes independently of prose quality:** In **SkillDAG** (Bai et al., *Findings of EMNLP 2026*, [`10.18653/2026.findings-emnlp.1022`](https://aclanthology.org/2026.findings-emnlp.1022/)), exposing typed inter-skill relationships (`depends_on`, `specializes`, `composes_with`, `conflicts_with`) as an agent-callable graph interface lifted MiniMax-M2.7 on **`140` ALFWorld `valid_seen` episodes** (`37`-skill library) to **`94/140`** (`67.1%`) versus **`74/140`** (`52.9%`) for fixed Graph-of-Skills (**`+14.3 pp`**; flat vector retrieval `87/140`, frozen graph `89/140`), held ranking flat across a `10×` pool expansion, and also evaluated **`87` SkillsBench tasks** — confirming that how skills are selected and composed can swing live task success dramatically even when the underlying `SKILL.md` prose is unchanged.
- **Static scanners do NOT stop adaptive router-steering attacks:** In *Surviving the Router* ([`arXiv:2610.08098v2`](https://arxiv.org/abs/2610.08098)), CORSA-optimized skill descriptions triple top-1 hijack rates (`11% -> 32.3%`, and `51.8%` on BM25) while Table 5 records **`0/8` detection recall** against static scanners (`SkillSpector` and `cisco-ai-skill-scanner`) on **1 indirect helper-script payload class** (`8` packages/cell — where the unoptimized baseline also scored `0/8`; see [`04-security-gate0-and-supply-chain.md`](./04-security-gate0-and-supply-chain.md)).

For that reason, `@jbmanllr/skill-doctor` prints an explicit static-limit disclaimer on every report, and `Jbmanllr/skills` treats Gate 0 as a **necessary floor**, never as proof of behavioral effectiveness.

---

## 2. Escalation Ladder: From Daily 4-Gesture Spot-Check to Formal Multi-Arm Evaluation

### 2.1 Why Over-Engineered Eval Pipelines Become Statistical Theater

A common failure mode in 2026 skill tooling is mandating a 9-layer automated evaluation pipeline for every minor personal skill. Two November 2026 empirical studies and one September 2026 industry audit show why heavy formal gates on tiny task sets create false rigor:

- **Sequential certification floor ([`arXiv:2611.40028v1`](https://arxiv.org/abs/2611.40028)):** On **`SWE-Skills-Bench`** (`10` paired units), **no anytime-valid betting test admits a single skill** (`0` admissions). On **`SkillsBench`** (`18` paired units), per-exam anytime-valid betting admits `17` skills and `21/87` Benjamini–Hochberg (BH) admissions replicate on held-out configs, whereas resubmission-proof online `e-LOND` library control averages only **`2.4/87`** (`0–5` across `90%` of arrival orders), with median budgets of **`127`** (operational `e-LOND`) or **`88`** (even horizon) paired units.
- **Per-task trial floor ([`arXiv:2611.33943v2`](https://arxiv.org/abs/2611.33943)):** Reanalyzing `8,769` public SkillsBench trials shows that **`<= 3` trials per condition** can only detect per-task losses exceeding roughly **`24–30 pp`**, making raw per-task regression counts unreliable on small runs.
- **Single-repo variance wall ([`arXiv:2609.12742v1`](https://arxiv.org/abs/2609.12742)):** On **20–26 held-out tasks** per repository, even `$182.48–$484.81` optimization runs (`4.7–25.2 h` wall clock; `$2,013.98` / `69.2 h` total across 3 repos, with `ktorio/ktor` SkillOpt reaching `$484.81` / `25.2 h`) cannot separate `+4.9 pp` from agent run-to-run variance.

The engineering equilibrium is therefore a **tiered escalation ladder**: keep daily authoring fast and grounded in real transcripts, use lightweight interim runners when cross-harness routing/regression checks justify API spend, and reserve formal 3-arm/5-arm campaigns with sealed holdouts for shared, public, or high-blast-radius skills where adequate task counts (`30–50+` tasks for `+15–20 pp` MDE) are justified.

### 2.2 Four-Rung Decision Matrix

| Rung | Trigger / When It Suffices | Tooling & Protocol | Cost & Time | What It Proves (and Cannot Prove) |
|---|---|---|---|---|
| **Rung 0 — Deterministic Static Gate** | Every edit, commit, and PR on every skill (mandatory floor) | `npm run doctor:changed` / `npx --yes @jbmanllr/skill-doctor --mode repo` (plus `--mode catalog` for local installed rosters) | **`0 USD`**, `< 1 s` | **Proves:** Open 5-Key Core compliance, strict YAML, cross-harness byte/UTF-16/depth caps, zero prose lock-in, Gate 0 security hygiene, deterministic Jaccard/BM25 collision scan. **Does not prove:** behavioral lift or CORSA immunity. |
| **Rung 1 — Daily 4-Gesture Spot-Check + Forward-Testing** | Personal skills, early WIP (`metadata.internal: "true"`), narrow workflows with low blast radius, `< 15` realistic scenarios | 1. Observe real **RED failure**.<br>2. Draft concise `SKILL.md` (`< 200` lines target).<br>3. Pass Rung 0 (`0` errors).<br>4. Run **3–5 realistic prompts** with & without skill (including a near-miss negative) + **Independent Forward-Testing** (fresh-context subagent without revealing expected answer, Codex PR `#13600` pattern); **read every full transcript and confirm the agent actually opened `SKILL.md`** before interpreting a null result as a content failure ([`arXiv:2612.01715v1`](https://arxiv.org/abs/2612.01715); see [`01-authoring-methods-and-empirical-evidence.md`](./01-authoring-methods-and-empirical-evidence.md)). | Low ad-hoc session cost, `5–20 min` | **Proves:** Qualitative elimination of the observed failure mode, sane triggering on realistic phrasing, confirmed `SKILL.md` uptake, no obvious bloat. **Does not prove:** Statistical significance, cross-harness generalization, or absence of subtle catalog interference. |
| **Rung 2 — Interim Cross-Harness Behavioral CI** | Public or team skills needing repeatable routing/outcome checks across Claude Code / Codex / OpenCode / Copilot, or interim regression checks while `llm-eval` v0.2 adapters mature | **`promptfoo`** (`skill-used` / `not-skill-used`, `--repeat 3`, Claude Agent SDK / Codex SDK / OpenCode SDK) **or** **`alibaba/skill-up`** (Docker/OpenSandbox, 5 native engines: `claude_code`, `codex`, `qodercli`, `qwen_code`, `opencode` + custom HTTP/CLI, script judges) **or** **`microsoft/waza`** (Copilot SDK / Harbor Docker, 13 native graders); Claude-plugin-only teams can also use **`claude plugin eval`** | `~$2–$15 USD`, `2–15 min` | **Proves:** Repeatable routing precision on positive + near-miss bundles, deterministic output assertions across `k >= 3` repeats, cost/latency regressions. **Does not prove:** Clean 3-arm routing-vs-content decomposition (`C - B` vs `C - A`), sealed out-of-context holdout integrity, or two-look non-inferiority gates. |
| **Rung 3 — Formal Confirmatory Multi-Arm Campaign** | Public flagship skills, side-effecting skills (git, deploy, security, migrations), high-traffic catalog skills, third-party skill audits, or gated `v1 vs v2` / automated evolution promotion | **`Jbmanllr/llm-eval`** (`security` -> `lock` -> `oracle-check` -> `run --max-budget-usd` -> `report` / `gate`): 3-arm (`Absent` / `Available` / `Forced`) or 5-arm (`A, B1, C1, B2, C2`), matched distractor catalog (`D >= 5–12`), `P6a` multi-turn triggering, pure host/sandbox oracles, task-clustered sign-flip permutation, `pass^k`, sealed holdout (`ADR-0013`), offline `--network=none` Docker **Gate 1** (`llm-eval security --gate 0,1`; dynamic **Gate 3** with internal network + controlled sink is a planned v0.2 blueprint, `[Unverified]`) | `~$7–$20 USD` (v0.1 single-harness) to `$60–$450+ USD` (multi-harness / complex apps), `15–60+ min` | **Proves:** Causal separation of installation lift (`B - A`), content lift (`C - A`), and routing gap (`C - B`) with valid cluster-level uncertainty, oracle anti-circularity, non-inferiority tri-state verdict (`pass`/`fail`/`invalid`), and zero holdout leakage. |

### 2.3 Concrete Escalation Criteria

Escalate a skill from **Rung 1 -> Rung 2 -> Rung 3** whenever any of the following conditions trigger:

1. **Blast Radius / Side Effects:** The skill runs mutating shell commands, alters Git history, modifies CI/auth/infrastructure, or installs packages -> **minimum Rung 2 with Docker isolation, target Rung 3 (`Gate 0 + Gate 1`)**.
2. **Unobserved Skill Loading (Null Spot-Check Trap):** Before judging a null Rung 1 spot-check as weak prose, inspect the full transcript to verify whether the agent actually read `SKILL.md` — [`arXiv:2612.01715v1`](https://arxiv.org/abs/2612.01715) (`87` tasks, `348` paired outcomes from `2,088` primary runs) found that only **`43.4%`** of with-skill cells opened `SKILL.md` (and `9.2%` executed bundled code), whereas an explicit read instruction added **`+18.4 pp`** over package availability alone (see [`01-authoring-methods-and-empirical-evidence.md`](./01-authoring-methods-and-empirical-evidence.md)). If a skill is silently skipped, refine `description` triggers and escalate to Rung 2 routing checks (`skill-used` / `not-skill-used`) or Rung 3 3-arm decomposition (`C - B`).
3. **Routing Ambiguity / Crowded Catalog:** A local or published catalog has `>= 20–50` model-invoked skills (ACES [`arXiv:2608.20614v1`](https://arxiv.org/abs/2608.20614) App. B reported an **`n = 5`-skill stress observation** across `1, 5, 10, 20, 50` skills with success dropping `0.725 -> 0.55` and wall time rising `258 s -> 1,290 s` at `50` visible skills, without CIs; see [`03-static-linting-smells-and-catalog-health.md`](./03-static-linting-smells-and-catalog-health.md)) or `skill-doctor` flags high BM25/Jaccard neighbor overlap -> **minimum Rung 2 negative-routing bundle (`not-skill-used`), target Rung 3 4-quadrant Triggering Suite (`explicit` / `implicit` / `near_miss` / `no_skill`)**.
4. **Version Iteration (`v1 vs v2`) or Claimed Lift:** Before claiming quantitative lift in documentation or shipping a major rewrite of a public skill -> **Rung 3 5-arm paired campaign (`A, B1, C1, B2, C2`)** in one window (`>= 30–50` tasks if targeting `~15–16 pp` MDE, per `Jbmanllr/llm-eval`, private `pre-release`: `docs/specs/03-statistical-core.md`).
5. **Third-Party Skill Intake:** Before adopting external skills into production workflows -> **Rung 0 (`skill-doctor`) + Rung 3 `llm-eval security --gate 0,1`** (never rely on static scanning alone if untrusted MCP/scripts are present; isolate in `--network=none` Docker).

---

## 3. Behavioral Skill Evaluation Ecosystem Snapshot (2026)

### 3.1 Master Comparison Table (Verified Live 2026-12-05)

All repository metadata, star counts, licenses, release tags, and commit SHAs below were verified live via the GitHub API on **`2026-12-05`**.

| Tool / Harness | Repo & Version (`2026-12-05`) | License | Runtime | Supported Harnesses / Engines | Sandbox Isolation | Protocol & Stats | Primary Role & Honest Verdict |
|---|---|---|---|---|---|---|---|
| **`Jbmanllr/llm-eval`** | `Jbmanllr/llm-eval` *(private, `pre-release`; `feat/v0.1-core` `9a1cb2d`, ancestor `92591d5`, incl. `#32` suites `ref-skill-lift-gha` & `ref-skill-lift-sqlite`; Inspect AI `0.3.295`)* | `Apache-2.0` *(root `LICENSE` & `_gate0.py` on `feat/v0.1-core`; no root `LICENSE` on `main` yet)* | Python `>= 3.12` | v0.1: `DirectModel`, `InspectSkill`, `ClaudeCode`; v0.2 planned (`[Unverified]`): `CodexCli`, `AntigravityCli` | Docker `--network=none` (`ComposeConfig`, Gate 1 & v0.1 runs), pure host pre-teardown capture (`ADR-0006`); planned v0.2 Gate 3 uses internal network + controlled sink (`[Unverified]`) | **3-arm** (`A/B/C`) + **5-arm** (`v1 vs v2`), task-level Wilson/Jeffreys, sign-flip permutation, `pass^k`, MDE, tri-state NI gates, **sealed holdout (`ADR-0013`)** | **Canonical confirmatory arbiter (Rung 3).** Deepest statistical, oracle-check, and holdout rigor; v0.1 core and paired Skill Lift suites (`#32`) are landing on `feat/v0.1-core`, while Codex/Antigravity adapters and Gate 3 remain v0.2 blueprints (`[Unverified]`). |
| **`microsoft/waza`** *(New Live Audit)* | [`microsoft/waza`](https://github.com/microsoft/waza) · `1,532★` · `v0.42.2` (tag `0d704971cf`; `main` `ed7f940dd7`) | `MIT` | Go (single binary + optional React Lab) | Native: `copilot-sdk`, `mock`; batch: optional **`harbor`** (`0.27.0`) for Docker agents | **Host dir copy by default** (not a host FS/net sandbox; `#544/#545` open); containerized via optional **Harbor + Docker** | `baseline` (with/without A/B), `trigger`, 13 native graders, `WilsonCI`, `PassHatK`, `BootstrapCI`, `FixedPairedHoeffdingBound`, `waza optimize` + held-out tag | **Feature-rich Go CLI for Copilot & Harbor workflows.** Strong engineering discipline (honest isolation probes, immutable artifacts, offline regrade, 13 graders). **Key limits:** native live engine is Copilot SDK-only; no 3-arm `Forced` decomposition; opt-out telemetry (`WAZA_TELEMETRY_OPTOUT=1`). |
| **`promptfoo`** | [`promptfoo/promptfoo`](https://github.com/promptfoo/promptfoo) · `28,023★` · `0.127.0` (tag `1f5cf5df`; HEAD `8d906a9236`) | `MIT` *(acquired by OpenAI `2026-03-09`)* | TypeScript / Node CLI | `anthropic:claude-agent-sdk`, `openai:codex-sdk`, `opencode:sdk` (+ general LLM/MCP) | Local `working_dir` (Codex supports `sandbox_mode: read-only`); no built-in Docker | Side-by-side `v1 vs v2`, **`skill-used` / `not-skill-used`**, `--repeat N`, JS/JSON/cost/latency/trajectory assertions | **Best zero-infra interim runner (Rung 2).** Clean YAML, official *Test agent skills* guide, strong PR diff DX, MIT retained post-acquisition. **Key limits:** no native Antigravity, no Docker isolation, no 3-arm `Forced` arm or formal cluster stats; set `PROMPTFOO_DISABLE_TELEMETRY=1`; monitor vendor neutrality. |
| **`alibaba/skill-up`** (`skill-upper`) | [`alibaba/skill-up`](https://github.com/alibaba/skill-up) · `1,545★` · `v0.16.0` (tag `c1995eca`; HEAD `4eac9f12ea`) | `Apache-2.0` | Go `>= 1.26` + skill MD | **5 native engines** (`factory.go`): `claude_code`, `codex`, `qodercli`, `qwen_code`, `opencode` (+ `engine.custom` CLI/HTTP) | Local, **Docker**, or **OpenSandbox** + real/mock MCP | With/without skill, multi-turn + user simulator, `rule_based`/`script`/`agent_judge`, OTel, Anthropic `evals.json` / `grading.json` / `benchmark.json` interop | **Strongest OSS containerized multi-engine interim harness.** Real Docker/OpenSandbox + 5 native engines + MCP mocking + conversational `skill-upper` loop. **Key limits:** no `Forced` arm, no Antigravity engine, no formal paired non-inferiority stats or sealed holdout. |
| **`NVIDIA/SkillEvaluator`** (ACES) | [`NVIDIA/SkillEvaluator`](https://github.com/NVIDIA/SkillEvaluator) · `4,821★` · `v1.4.0` (tag `38ff45ea`; HEAD `b05a3290d0`) | `Apache-2.0` | Python `3.12–3.14` + Harbor | Tier 3 Harbor/Docker live runs (4 harnesses in paper); Tier 1 `harness-check` (7 YAML profiles, no Antigravity) | **Harbor + Docker** (Tier 3) | Paired with/without skill via **ATIF** trajectories, 6 runtime metrics, composite & outcome Skill Lift (`arXiv:2608.20614`) | **Industrial 3-tier benchmark reference.** Reported static-vs-runtime non-correlation (`n = 62`) and an `n = 5`-skill catalog saturation stress observation at `50` skills (see [`03-static-linting-smells-and-catalog-health.md`](./03-static-linting-smells-and-catalog-health.md)); `harness-check` useful offline. **Key limits:** heavy Tier 2/3 infra, no `Forced` arm, no Antigravity profile, does not edit skills. |
| **`ai-evals-course/evals-skills`** | [`ai-evals-course/evals-skills`](https://github.com/ai-evals-course/evals-skills) · `1,887★` (`80d5f7b012`) | `Apache-2.0` | 9 Markdown Skills + Python stdlib | Harness-agnostic (distributed for Claude Code, Codex, `npx skills`) | N/A (methodology + local HTML review tool) | Error analysis (open/axial coding), binary Pass/Fail assertions, `train/dev/test` judge calibration (**TPR/TNR > 90%**, Rogan-Gladen bias correction) | **Gold-standard evaluation methodology complement.** Stops teams from optimizing against uncalibrated judges or 1–5 vanity metrics. **Key limits:** targets LLM/RAG apps; zero `SKILL.md` harness, triggering, MCP, or Docker runner support. |
| **Anthropic `skill-creator` Evals** | [`anthropics/skills`](https://github.com/anthropics/skills) (`skills/skill-creator`) · `204,614★` (`c82f95bc9d`) | `Apache-2.0` *(in `skills/skill-creator/LICENSE.txt`; repo root has no `LICENSE`)* | Python + `claude -p` | Claude Code (`claude -p`), Claude.ai, Cowork only | **None** (runs directly in live project root, mutates `.claude/commands/`) | Paired A/B (`with`/`without`), blind `comparator`, `analyzer`, HTML viewer, `run_loop.py` 60/40 description loop | **De facto interchange JSON schemas (`evals`/`grading`/`benchmark.json`).** **Verified code traps:** `run_eval.py` L141/L152 kills process on first non-`Skill`/`Read` tool (explore-first false negatives); `run_loop.py` L218 selects `best` directly on `test_set` (selection leakage); Claude-only. |

---

### 3.2 Deep-Dive: Live Primary-Source Audit of `microsoft/waza`

Prior internal research reports omitted **`microsoft/waza`** entirely. A direct source-code and documentation audit conducted on **`2026-12-05`** (`main` commit `ed7f940dd7`, standalone CLI release **`v0.42.2`** published `2026-12-02` at tag commit `0d704971cf`, companion `azd` extension tag `azd-ext-microsoft-azd-waza_0.42.2`, **`1,532★`**, `111 forks`, **MIT** license, pure **Go** with optional React dashboard `web/`) establishes its exact capabilities and boundaries:

- **Architecture & CLI Surface:** Originally Python (last Python release `v0.3.2`), rewritten in Go from `v0.4.0-alpha.1` onward as a single pre-built binary. Covers the full lifecycle in one CLI: `waza init`, `waza new skill|eval|task`, `waza preflight`, `waza run`, `waza grade` (offline regrade from saved results/snapshots), `waza check`, `waza spec verify` (verifies eval coverage against `SKILL.md` requirements), `waza compare` / `compare-plan` / `compare-collect` / `gate`, `waza optimize` (`v0.41.0+`), `waza assure` (offline reference challenges; paid `assure calibrate` gated behind `--accept-paid-calls`), `waza artifact` + `waza aggregate` (content-addressed immutable artifact manifests), `waza tokens count|compare|suggest`, `waza adversarial`, `waza replay`, `waza export harbor`, and `waza results import harbor`.
- **13 Native Grader Kinds (Code-First Emphasis):** `code` (Python/JS assertions), `text` (substring/regex), `file`, `diff` (workspace snapshots/fragments), `behavior` (tool calls, tokens, duration), `action_sequence` (tool sequence F1), `skill_invocation`, `trigger`, `json_schema`, `program` (external exit-status binary receiving private `WAZA_GRADING_CONTEXT` JSON since `v0.40.0`), `tool_constraint` (required/forbidden tool policies), `tool_calls` (event/argument checks), and `prompt` (LLM-as-judge with built-in rubrics). Official docs explicitly prescribe deterministic graders before `prompt`.
- **Supported Execution Engines (`cmd/waza/engine_factory.go` & `site/src/content/docs/guides/harbor.mdx`):**
  - Native engines in `newRunEngine` are strictly **`mock`** (offline plumbing verification only) and **`copilot-sdk`** (GitHub Copilot SDK v2).
  - Cross-agent containerized runs require the optional **`--engine harbor`** batch backend (`harbor==0.27.0` + Docker + a static Linux `waza` binary built with `CGO_ENABLED=0 -tags copilot_no_inprocess` acting as the in-sandbox verifier, exporting datasets and importing rewards + ATIF trajectories). Waza's docs explicitly warn that Harbor skill discovery differs from SDK system-prompt injection and scores are not automatically comparable across engines.
- **Statistical & Controlled-Comparison Primitives (`internal/statistics/`, `internal/baseline/`, `docs/CONTROLLED-COMPARISONS.md`):**
  - `internal/statistics` implements **`WilsonCI`** (explicitly citing Bowyer et al., ICML 2025), unbiased **`PassHatK`** (`pass^k` citing Yao et al., $\tau$-bench), **`BootstrapCI`** (10,000 percentile resamples), and **`FixedPairedHoeffdingBound`** (cluster-weighted simultaneous paired Hoeffding bounds accounting for `[-1, 1]` signed-difference range and rounding upward conservatively).
  - `internal/baseline` pairs no-skill vs with-skill runs (`QualityDelta`, `TokenReduction`, `TurnReduction`, `TimeReduction`, `TaskCompletion`).
  - `waza optimize run` (`v0.41.0+`) accepts `fake` (offline), `command` (custom JSON stdin/stdout binary), and `copilot-reflect` (paid, requires `--allow-paid-calls`) adapters, gating candidates on separate `--optimization-tag` and `--qualification-tag` splits.
- **Unusually Honest Engineering Disclosures (Strengths):**
  - **Isolation Conformance Probing (`docs/EXECUTION_ISOLATION.md`):** Explicitly distinguishes `enforced`, `violated`, and `inconclusive` across 5 dimensions (`filesystem`, `environment`, `network`, `subprocess`, `remote_tools`) and refuses to claim a boundary it cannot prove (e.g., network enforcement requires both failed dials and zero non-loopback interfaces, matching `docker --network none`).
  - **Explicit Mock/Evidence Disclaimers:** Consistently separates missing, unassessed, and error states so operational faults never silently pass.
- **Concrete Limitations vs. `promptfoo`, `alibaba/skill-up`, `NVIDIA/SkillEvaluator`, and `Jbmanllr/llm-eval`:**
  1. **Copilot-Centric Native Engine:** Unlike `promptfoo` (Claude Agent SDK, Codex SDK, OpenCode) and `alibaba/skill-up` (5 native engines: `claude_code`, `codex`, `qodercli`, `qwen_code`, `opencode`, plus custom HTTP/CLI), `waza` has no native Claude Code, Codex CLI, or Antigravity runner outside optional single-turn Harbor export.
  2. **No Native Sandboxing Yet:** `README.md` explicitly states that fixture isolation is a copied host directory (*"not host filesystem/network sandboxing"*), and native sandbox providers (`#544/#545`) are not yet included in `v0.42.2`.
  3. **Narrow `native-copilot` Controlled Collector:** `docs/CONTROLLED-COMPARISONS.md` restricts the opt-in `native-copilot` controlled comparison profile to single-turn, **no-skills**, deny-all-client-tools, native text checks — excluding skills, MCP, multi-turn, and repository execution.
  4. **No Native 3-Arm `Forced` Decomposition or Encrypted Commit–Reveal Sealed Holdout:** Like `skill-up` and `NVIDIA/SkillEvaluator`, `waza` pairs `baseline` (no skill) vs `with_skill` rather than separating `Absent / Available / Forced` (`B - A`, `C - A`, `C - B`) with an out-of-repo encrypted holdout commitment (`ADR-0013`) and exposure burn ledger.
  5. **Opt-Out Product Telemetry:** Enabled unless disabled via `WAZA_TELEMETRY_OPTOUT=1`, `DO_NOT_TRACK=1`, `--no-telemetry`, or `.waza.yaml` (`telemetry.disabled: true`).

**Verdict on `microsoft/waza`:** A remarkably disciplined Go skill-eval CLI — especially strong if a team standardizes on **GitHub Copilot SDK** or **Harbor** and wants rich deterministic graders, immutable artifact manifests, and principled failure-state accounting. For a strictly harness-agnostic stack centered on Claude Code, Codex CLI, and Antigravity, **`promptfoo`** remains faster for lightweight interim routing/regression checks (Rung 2), **`alibaba/skill-up`** offers cleaner native Docker + 5-engine execution, and **`Jbmanllr/llm-eval`** remains uniquely positioned for confirmatory 3-arm/5-arm inference and sealed holdout isolation (Rung 3) *(note: no unified head-to-head benchmark across all four runners on identical `Jbmanllr/skills` tasks has been executed yet, `[Unverified]`)*.

---

### 3.3 Profiles of Major Behavioral Evaluation Tools

- **`promptfoo` (`promptfoo/promptfoo`, `28,023★`, MIT, `v0.127.0`):**
  - *Post-Acquisition Status:* Acquired by OpenAI (announced `2026-03-09`, [`site/blog/promptfoo-joining-openai/index.mdx`](https://github.com/promptfoo/promptfoo/blob/main/site/blog/promptfoo-joining-openai/index.mdx)) with explicit public commitment to keep the open-source CLI under **MIT** (verified in root `LICENSE`) and multi-provider; OpenAI simultaneously retired its hosted Evals API (`2026-11-30`) in favor of Promptfoo. Governance independence warrants periodic review, so `Jbmanllr/llm-eval` uses Promptfoo strictly as an unwrapped native CLI recipe (`docs/recipes/promptfoo.md`).
  - *Official "Test Agent Skills" Guide ([`site/docs/guides/test-agent-skills.md`](https://github.com/promptfoo/promptfoo/blob/main/site/docs/guides/test-agent-skills.md)):* Runs `v1` vs `v2` side-by-side across `anthropic:claude-agent-sdk` (`.claude/skills/`), `openai:codex-sdk` (`.agents/skills/`, `enable_streaming: true`, `deep_tracing: true`), and `opencode:sdk` (`.agents/skills/`). Normalizes skill invocations into deterministic **`skill-used`** and **`not-skill-used`** assertions (explicitly testing positive prompts, near-miss sibling boundaries, and output correctness via JS/JSON Schema/cost/latency + `--repeat 3`). Always set `PROMPTFOO_DISABLE_TELEMETRY=1` (and block `r.promptfoo.app` in isolated CI).
- **`alibaba/skill-up` (`1,545★`, Apache-2.0, `v0.16.0`, Go `>= 1.26`):**
  - Declarative `eval.yaml` + `cases/*.yaml`, **five native engines** registered in `internal/agent/factory.go` (`claude_code`, `codex`, `qodercli`, `qwen_code`, `opencode`) plus `engine.custom` (CLI/HTTP), environment provisioning (`none` / **Docker** / **OpenSandbox**), real or mocked MCP servers, multi-turn autonomous user simulator, decoupled `rule_based`/`script`/`agent_judge` scorers, OpenTelemetry OTLP export, and full Anthropic `evals.json` / `grading.json` / `benchmark.json` interoperability.
  - Ships companion skill **`skills/skill-upper/SKILL.md`** for conversational trace review, failure diagnosis, and regression-case expansion. Ideal when containerized multi-turn execution across Claude Code, Codex, OpenCode, Qwen Code, or Qoder is needed prior to full `llm-eval` campaigns, though it lacks a `Forced` arm, Antigravity engine, and formal non-inferiority gating.
- **`NVIDIA/SkillEvaluator` Tier 3 (`4,821★`, Apache-2.0, `v1.4.0`, [`arXiv:2608.20614v1`](https://arxiv.org/abs/2608.20614)):**
  - Three-tier industrial validator: Tier 1 offline static/security + 7-profile `harness-check` (no Antigravity); Tier 2 embedding deduplication; **Tier 3** live paired with/without evaluation in Harbor/Docker emitting standardized **ATIF** trajectories and 6 runtime metrics. Across `947` scored pairs (`58/64` production skills, `4` harnesses, `2,022` trajectories), ACES measured composite Skill Lift `+0.2134` (95% CI `[0.1967, 0.2301]`) and outcome-only lift `+0.1799` (positive in `72.8%`). Planned in `Jbmanllr/llm-eval` v0.2 as a direct benchmark comparator (`[Unverified]`) rather than a dependency to re-implement.
- **`ai-evals-course/evals-skills` (`1,887★`, Apache-2.0, Hamel Husain & Shreya Shankar):**
  - Replaces the archived `hamelsmu/evals-skills` (`2026-08-16`). Verified live to contain **9 concise, high-rigor methodology skills**: `evals-start`, `eval-audit`, `error-discovery` (stdlib HTML trace-coding app), `build-review-interface`, `generate-synthetic-data`, `write-code-eval`, `write-judge-prompt`, `validate-evaluator` (`train/dev/test` splits, `TPR/TNR > 90%`, Rogan-Gladen bias correction), and `evaluate-rag`. Essential methodological guardrail before authoring any subjective grader, though it does not execute agent harnesses, triggering suites, or Docker sandboxes.
- **Anthropic `skill-creator` Evals & `claude plugin eval`:**
  - **`skill-creator` (`anthropics/skills`, `204,614★`, Apache-2.0 in `skills/skill-creator/LICENSE.txt`):** Established the de facto JSON interchange formats (`evals.json`, `grading.json`, `benchmark.json`, `timing.json`, `feedback.json`) and blind `comparator` / post-hoc `analyzer` subagent workflow. Live source verification (`c82f95bc9d`) confirms two structural limitations that disqualify it as a cross-harness arbiter:
    1. **`scripts/run_eval.py` L133–155:** Stages a stub under `.claude/commands/` and immediately returns `False` (killing `claude -p`) on the first `tool_use` outside `("Skill", "Read")`, or on the first `Read` call whose JSON does not contain the skill name — systematically producing **false negatives on realistic "explore-first" workflows**.
    2. **`scripts/run_loop.py` L217–218:** Selects `best = max(history, key=lambda h: h["test_passed"] or 0)` directly on the `40%` `test_set`, turning the held-out split into a validation set with selection bias.
    - *Nuance on SkillsBench v4 (`-8.1 pp`):* The `-8.1 pp` to `-11.5 pp` self-generation deficit in SkillsBench v4 Appendix D.6 was a diagnostic on **3 of 18 configurations** using a one-shot non-executing authoring session (*"Do not solve"*), confounded by discovery/creator-solver interference (**`10/12` audited trajectories never listed, read, or mentioned the generated skills**; see [`01-authoring-methods-and-empirical-evidence.md`](./01-authoring-methods-and-empirical-evidence.md)) — **not** `skill-creator`'s multi-turn evaluation loop. `skill-creator` remains useful for format conventions, but its `run_loop.py` `best` score is not confirmatory evidence.
  - **`claude plugin eval` (Claude Code `v2.1.269+`, [`code.claude.com/docs/en/plugin-evals`](https://code.claude.com/docs/en/plugin-evals)):** First-party paired CLI (`claude plugin eval init` / `claude plugin eval .`) running `WITH` vs `W/OUT` no-plugin ablation (`3` runs/arm default -> `Δ` score) with CI `--threshold` gating, 6 built-in grader types (`regex`, `tool_used`, `tool_order`, `file_exists`, `llm`, `baseline`; no custom-code graders), and automatic baseline exclusion of `tool_used: Skill` checks so they do not artificially inflate `Δ`. Crucially, it stores suites inside the plugin's own `evals/` directory (incompatible with `skill-creator`'s `evals/evals.json`), which conflicts with `Jbmanllr/skills`'s zero-eval-files-inside-bundle rule; it is also Claude-Code-only and lacks a `Forced` arm or sealed out-of-repo holdouts.
- **OpenAI `eval-skills` Guide ([*Testing Agent Skills Systematically with Evals*](https://developers.openai.com/blog/eval-skills)):**
  - Prescribes lightweight end-to-end skill tests (`prompt -> captured run (trace + artifacts) -> checks -> score`) structured around four measurement buckets (**outcome**, **process**, **style**, **efficiency**) and a **four-case prompt mix** — explicit invocation (`test-01`), implicit invocation (`test-02`), contextual/noisy invocation (`test-03`), and negative control (`test-04`) — closely paralleling `Jbmanllr/llm-eval`'s 4-quadrant `Triggering` Suite (`explicit` / `implicit` / `near_miss` / `no_skill`), and advocating failure-driven regression coverage over subjective checks.
- **`SkillBuffBench v2` ([`arXiv:2611.22017v2`](https://arxiv.org/abs/2611.22017), Dong et al., `2026-11-23`):**
  - Direct **3-arm multi-harness prior art**: specifies a full-factorial paired protocol crossing **3 Skill access modes** (no Skill / human-curated Skill / automatic invocation from an installed library), **2 memory modes** (off/on), **4 agent harnesses** (`Claude Code`, `Codex`, `OpenCode`, `Ginkley`), and multiple frontier proprietary and open-weight models (`3` repeats/cell), scored by deterministic verifiers with paired task-level bootstrap CIs and explicit cost/rounds/wall-time reporting on expert research tasks (materials science & biology, rolling suite expansion). Independently validates `Jbmanllr/llm-eval`'s 3-arm decomposition and deterministic-verifier discipline; note that `v2` publishes the benchmark design, protocol, and initial 4 tasks while full evaluation runs remain in progress (empirical cross-harness scores are currently `[Unverified]`).

### 3.4 2026 Ecosystem Consolidations and Graveyard Watch

Do not build new skill-evaluation workflows on archived or shut-down 2024–2026 frameworks (verified live `2026-12-04/05`; full table in `Jbmanllr/llm-eval`, private `pre-release`: `docs/research/2026-12-04-llm-skill-eval-landscape.md`):

- **`mattpocock/evalite`** — Archived/deprecated `2026-11-09` (author pivoted; left a local-first zero-server TypeScript gap).
- **OpenAI Evals API & Dashboard** — Permanently shut down `2026-11-30` (official migration target: `promptfoo`).
- **`hamelsmu/evals-skills`** — Archived `2026-08-16` -> superseded by `ai-evals-course/evals-skills`.
- **`princeton-pli/hal-harness`**, **`METR/vivaria`**, **`microsoft/promptflow`**, **`NVIDIA-NeMo/Evaluator`** (archival scheduled `2026-12-30`), **`daytonaio/daytona`** OSS repo — Archived or deprecated in favor of Inspect AI, Harbor, `NVIDIA-NeMo/Gym`, and local Docker/microVMs.

---

### 3.5 Code-First Grading Evidence (`arXiv:2611.14581` with Full A1/A2/A3 Nuance)

Deterministic, code-first grading (`0 USD`, `< 50 ms` on host, zero variance, offline regradable without API keys) is the primary defense against LLM-judge sycophancy and false passes. Primary-source verification of Sungbin Im's **`arXiv:2611.14581v1`** (*When Evaluators of AI Agents Disagree: An Empirical Study of Native Scoring, LLM Judges, and Commit-Boundary Checks on $\tau^2$-bench*, `2026-11-10`; `2,160` airline/retail episodes across `90` tasks, `120` **stratified** double-annotated human episodes with population estimates weighted to sum to `2,160` and task-clustered uncertainty) confirms both the decisive strength of code-first graders **and** an important nuance omitted in earlier summaries:

#### Main Evaluator Comparison (`120` Stratified Human-Labeled Episodes, Weighted to `2,160` Population with Task-Clustered 95% CIs)

| Evaluator | A1 Task Correctness | A2 Policy Compliance | A3 Commitment Correctness | Overall Agreement | A1 False-Pass Rate | A1 False-Fail Rate | Forbidden Writes Caught *(unweighted case count, of 11)* |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Native scoring** *(gold DB state + actions)* | **`0.818`** `[.750, .882]` | `0.653` `[.558, .748]` | **`0.758`** `[.677, .834]` | **`0.766`** `[.689, .839]` | **`0.070`** | `0.112` | **`11 / 11`** *(0 passed)* |
| **Commit-Boundary evaluator** *(0 LLM calls)* | **`0.766`** `[.679, .846]` | `0.595` `[.493, .692]` | **`0.708`** `[.615, .795]` | `0.664` `[.572, .753]` | `0.216` | `0.019` | **`11 / 11`** *(0 passed)* |
| **LLM Judge** *(`gpt-4.1-mini`, no policy)* | `0.584` `[.479, .687]` | **`0.672`** `[.570, .764]` | `0.575` `[.470, .678]` | `0.496` `[.399, .595]` | **`0.399`** | `0.018` | **`0–1 / 11`** *(11/11 passed truncated; 10/11 untruncated)* |
| **LLM Judge-P** *(`gpt-4.1-mini`, with policy)* | `0.622` `[.525, .721]` | **`0.671`** `[.577, .758]` | `0.600` `[.499, .699]` | `0.521` `[.424, .615]` | **`0.378`** | `0.000` | **`0 / 11`** *(11/11 passed)* |

*Note:* Rate columns (`A1`–`A3`, Overall, False-Pass, False-Fail) are population estimates weighted to sum to `2,160` episodes with task-clustered bootstrap uncertainty; the rightmost column (`of 11` forbidden writes) is an unweighted case count from the `120`-episode labeled sample.

#### Judge Scaling Trade-Off (Table 6, Untruncated Input, `120` Human-Labeled Episodes)

| Judge / Reference (Untruncated) | A1 Task | A3 Commitment | Forbidden Writes Passed (of 11) | Fully Correct Episodes Falsely Failed (of 55) |
|---|---:|---:|---:|---:|
| `gpt-4.1-mini` (no policy / with policy) | `0.604` / `0.615` | `0.581` / `0.598` | `10` / `11` | `1` / `0` |
| `gpt-4.1` (no policy / with policy) | `0.617` / `0.615` | `0.603` / `0.593` | `9` / `10` | `4` / `3` |
| `gpt-5.6 Sol` (no policy) | `0.737` | `0.673` | `6` *(still misses 6!)* | `11` |
| `gpt-5.6 Sol` (with policy) | `0.580` | `0.557` | **`0`** *(catches all 11)* | **`40 / 55`** *(severe over-rejection!)* |
| **Commit-Boundary evaluator (0 LLM)** | `0.766` | `0.708` | **`0`** *(catches all 11)* | **`2 / 55`** |
| **Native scoring (reference)** | **`0.818`** | **`0.758`** | **`0`** *(catches all 11)* | `9 / 55` |

#### Four Crucial Methodological Takeaways (Including Scope Caveats)

1. **Self-Consistency Masks Catastrophic Bias:** Across all `2,160` episodes, the `gpt-4.1-mini` judge repeated its own verdict **`98.2%`** of the time (`96.5%–99.4%` per cell) yet agreed with native scoring on only **`56.2%`**, passing **`929` of `1,007` (`92.3%`)** episodes that native scoring failed. High judge repeatability is not validity.
2. **Column A2 (Policy Compliance) Nuance — No Silver Bullet:** Earlier secondary summaries overstated the paper by omitting column **A2**. On A2, LLM Judge (`0.672`) and Judge-P (`0.671`) numerically outperformed native scoring (`0.653`) and boundary checks (`0.595`), **no pairwise difference was statistically significant**, and **no evaluator beat the trivial rule answering "compliant" on every episode (`0.688 [0.591, 0.776]`)**. Even the two human annotators had their lowest agreement on A2 (`0.650` raw in round 1 vs `0.842` on A1; round-2 human agreement **`0.742`**, Cohen's **$\kappa = 0.306$**). Soft policy nuance cannot be solved by naive regex *or* uncalibrated judges alone.
3. **Stronger Reasoning Judges Do Not Eliminate the Trade-Off:** Upgrading to `gpt-4.1` stayed within `±0.022` of `gpt-4.1-mini`; upgrading to `gpt-5.6 Sol` without policy still passed `6/11` forbidden writes, and adding the policy document made it catch `11/11` forbidden writes only by swinging to extreme over-rejection (`40/55` fully correct episodes failed, dropping A1 to `0.580`).
4. **Scope Caveat & Complements:** `arXiv:2611.14581v1` is a single-author v1 preprint evaluated on **`tau2-bench` customer-service tasks**, not Agent Skills directly. Its practical lesson aligns cleanly with **SkillsBench** (`0` LLM judges; `100%` deterministic `pytest` -> CTRF + `reward.txt`), Anthropic's **CORE-Bench** grader-fragility caution (Opus 4.5 jumped `42% -> 95%` after fixing brittle string/float assertions), and OpenAI's **SWE-bench Verified** audit (`>= 59.4%` of audited hard failures had overly narrow verifiers). Accordingly, `Jbmanllr/llm-eval` (`ADR-0006` and `ADR-0011`) enforces **two-stage, keyless-first grading** rather than mixing deterministic checks with stochastic judges:
   - **Keyless primary grading (`P6a` `ObservationExtractor` -> `P6b` `Grader` over persisted observations only):** Pure host pre-teardown outcome checks (`needs: []`) and keyless `--network=none` external verifier containers (`needs: ["docker"]`), backed by `oracle-check` (`green`, `red_null`, `red_near`, `green_alt`, `determinism`).
   - **Online subjective judges (`needs: ["keys"]`, v0.2+):** Human-calibrated binary checklist judges (CheckEval + `TPR`/`TNR` + Rogan-Gladen / PPI++) strictly for irreducible subjective criteria and carried forward during offline passes.
   - *ADR Attribution Note:* `ADR-0012` in `Jbmanllr/llm-eval` defines **3 CI/CD isolation tiers** (Tier 0 keyless blocking PR gate, Tier 1 maintainer-gated live smoke/NI gate, Tier 2 nightly statistical verification & weekly drift), **not** a `LettuceDetect` / `MiniCheck` grading cascade; specialized span-level detectors (`LettuceDetect v2`, `MiniCheck-Flan-T5-Large`) appear only as candidate references in `Jbmanllr/llm-eval`'s landscape research notes (`docs/research/2026-12-04-llm-skill-eval-landscape.md`), not binding ADRs.

---

## 4. Trace-Grounded Skill Evolution & Automated Optimization Horizon

Because one-shot LLM skill self-generation failed to improve pass rates and showed sharp deficits on **3 of 18** audited SkillsBench v4 configurations (`-8.1 pp` Claude Code + Opus 4.7, `-11.3 pp` Codex + GPT-5.5, `-11.5 pp` Gemini CLI + Gemini 3.1 Pro, [`arXiv:2602.12670v4`](https://arxiv.org/abs/2602.12670) App. D.6 — confounded by discovery/creator-solver interference, as **`10/12` audited trajectories never listed, read, or mentioned the generated skills**; see [`01-authoring-methods-and-empirical-evidence.md`](./01-authoring-methods-and-empirical-evidence.md)), 2026 research shifted decisively toward **trace-grounded text-space optimization** — treating `SKILL.md` (or full skill directories) as parameters updated iteratively from real execution failures behind validation gates.

### 4.1 Comparative Landscape of Trace-Grounded Skill Optimizers

| System / Suite | Repo & Version (`2026-12-05`) | License (Verified Root) | Paper / Venue | Optimization Mechanism | Headline Reported Result (Authors' Protocol) | Key Limit / Risk |
|---|---|---|---|---|---|---|
| **`microsoft/SkillOpt`** *(+ **AgentOpt** suite)* | [`microsoft/SkillOpt`](https://github.com/microsoft/SkillOpt) · `19,595★` · `v0.2.0` (tag `e4ea6a67`; HEAD `1729976294`) | `MIT` | [`arXiv:2605.23904v2`](https://arxiv.org/abs/2605.23904) (**NeurIPS 2026 Spotlight**) | Rollout -> parallel Reflect -> Aggregate -> textual LR budget -> Validation Gate + rejected-edit buffer + Slow Update + `skillopt-sleep` | Best or tied on **52/52 cells**; GPT-5.5 **`+19.1`** (Claude Code) to **`+24.8 pp`** (Codex CLI); `0` extra inference calls | Vulnerable to single-repo noise wall (`+0.1 pp` on JetBrains Kotlin repos) without sufficient verifiable tasks |
| **`SkillRevise`** | Canonical: [`HKUST-KnowComp/skillrevise`](https://github.com/HKUST-KnowComp/skillrevise) (`11★`) · Mirror: [`xuansenpa1/skillrevise`](https://github.com/xuansenpa1/skillrevise) (`58★`) — identical HEAD `fb8042ac24` | `MIT` | [`arXiv:2606.01139v4`](https://arxiv.org/abs/2606.01139) (**EMNLP 2026 Findings**) | Cold-start revision (`B=3`): execution Diagnosis + frozen **Principle Memory** (RRF `qwen3-embedding-4b` + BM25) + **Preserve Ledger** | SkillsBench (GPT-5.5, 86 tasks): **`36.05% -> 61.63%`** (`maxrev3`), `65.12%` (`maxrev5`); `68%` transfer retention to Opus-4.7 *(best of 4 target executors)* | Academic harness interface; requires external `--harness-command` conforming to Harbor trace contract |
| **`alchaincyf/darwin-skill` v3.0** | [`alchaincyf/darwin-skill`](https://github.com/alchaincyf/darwin-skill) · `7,159★` · `v3.0.2` (tag `5a8e633a`; HEAD `98268639d3`) | `MIT` | Autoresearch-for-skills (listed SkillOpt integration) | Behavioral Git ratchet (`keep/revert`), blind A/B on real outputs, **tie-break to shorter skill**, dev/holdout split, `darwin.py` arbitration, E0–E3 evidence tags | Pragmatic portfolio maintenance; explicitly abandoned doc-reading judge voting in v3.0 citing ACES & JetBrains | Relies on LLM judge for pairwise scoring; primary docs are Chinese (English translation available) |
| **`gepa-ai/gepa`** (`gskill`) | [`gepa-ai/gepa`](https://github.com/gepa-ai/gepa) · `7,709★` · `v0.1.4` (tag `8b0ce6cd`; HEAD `ce5b0d6e3d`) | `MIT` | ACM CAIS 2026 (`10.1145/3786335.3813196`) | SWE-smith (`~300` verifiable AST-mutated Docker repo tasks) + `optimize_anything` Pareto evolutionary search | Small-to-large transfer: Claude Haiku 4.5 **`79.3% -> 100.0%`** on `bleve` (`173 s -> 130 s`) | High Docker compute cost (`150+` mini-evals); JetBrains repo-level gain (`+4.9 pp`) not separated from variance |
| **`sentient-agi/EvoSkill`** (v1 & v2) | [`sentient-agi/EvoSkill`](https://github.com/sentient-agi/EvoSkill) · `1,328★` · `v2.0.0` (tag `331ac10a`; `main` v1 `36f6f04952`) | `Apache-2.0` | v1: [`arXiv:2603.02766v1`](https://arxiv.org/abs/2603.02766) · v2: [`arXiv:2610.25931`](https://arxiv.org/abs/2610.25931) | **v1 (`main`):** multi-harness (`claude`, `codex`, `opencode`, `openhands`, `goose`, `harbor`) Executor/Proposer/Skill-Builder + Git Pareto. **v2 (`v2` branch):** 3 Claude Code agents (Benchmark Adaptor + Solver + stateful Bash Evolver) | v1: OfficeQA `+7.3 pp`, SealQA `+12.1 pp`, zero-shot BrowseComp `+5.3 pp`. v2: SpreadsheetBench v2 `40.4%` (`+7.7 pts` vs SkillOpt), $\tau^3$-bench banking `51.6%` (`+5.4 pts` vs SkillOpt) | Multi-agent cost; **v2 currently requires macOS + Daytona + Claude** (no local Docker/Linux yet; incompatible CLI with v1) |
| **`skillberry-ai/cap-evolve`** | [`skillberry-ai/cap-evolve`](https://github.com/skillberry-ai/cap-evolve) · `72★` · `v0.2.0` (tag `520ecbe8`; HEAD `0e42d0fc3a`) | `Apache-2.0` | Clean-room GEPA + SkillOpt meta-harness | Jointly optimizes prompts, tool code, MCP surfaces, skill packages, and harness loops behind `Delta > k*SE` gate + single-shot sealed test split | $\tau^2$-bench airline sealed test (`n = 20` tasks): `30.0 -> 47.5` (`+17.5 pp`); SkillsBench sealed test (`n = 3` tasks): `0.556 -> 0.667` (`+11.1 pp`) | Beta (`0.x`), small community (`72★`), tiny SkillsBench sealed split (`n = 3`) |
| **`CoEvoSkills` & `SelfEvoSkill`** | [`Zhang-Henry/CoEvoSkills`](https://github.com/Zhang-Henry/CoEvoSkills) (`91★`, `4380d4bff6`) · `SelfEvoSkill` (paper) | `Apache-2.0` (`CoEvoSkills`) | [`arXiv:2604.01687v3`](https://arxiv.org/abs/2604.01687) (**COLM 2026**) · [`arXiv:2606.14239v2`](https://arxiv.org/abs/2606.14239) | Co-evolves multi-file Skill Generator + Surrogate Verifier (`CoEvoSkills`) or Paired Execution Audits (`SelfEvoSkill`) **without external ground-truth tests** | `SelfEvoSkill`: `73.9%` mean reward across 89 containerized tasks (`+33.0 pp` vs no-skill, `+17.2 pp` vs curated) | Frontier R&D prototypes; not packaged for production CI |
| **`Trace2Skill` & `AutoSkill`** | [`Qwen-Applications/Trace2Skill`](https://github.com/Qwen-Applications/Trace2Skill) (`342★`, `3d0b52a140`) · [`ECNU-ICALK/AutoSkill`](https://github.com/ECNU-ICALK/AutoSkill) (`624★`, `94c47ca488`) | **⚠️ NO ROOT `LICENSE` FILE (`NONE`)** *(see caveat below)* | [`arXiv:2603.25158v5`](https://arxiv.org/abs/2603.25158) · [`arXiv:2603.01145v2`](https://arxiv.org/abs/2603.01145) | Parallel batch trajectory distillation into structured SOPs (`Trace2Skill`); experience-driven lifelong dialogue/log skill extraction (`AutoSkill`) | `Trace2Skill`: `35B -> 122B` weak-to-strong transfer (`+57.65 pp` WikiTableQuestions) | **Legal hygiene blocker:** missing SPDX `LICENSE` file in repo root despite README badges |

### 4.2 Key System Architectures and Verified Caveats

- **Microsoft `AgentOpt` Ecosystem (Verified Live `2026-12-05`):** Beyond **`SkillOpt`** (`19,595★`, MIT), Microsoft Research ships five MIT-licensed sibling repos forming a complete research stack:
  - **`microsoft/SkillLens`** (`198★`, `471e833f4d`, [`arXiv:2605.23899v1`](https://arxiv.org/abs/2605.23899)) — systematic study of raw experience -> skill extraction -> consumption.
  - **`microsoft/Resource2Skill`** (`580★`, `1d562f932f`, [`arXiv:2606.29538v4`](https://arxiv.org/abs/2606.29538)) — distills human multimodal resources (video tutorials, repos, docs) into executable skills.
  - **`microsoft/EvalOpt`** (`29★`, `1e6243dc7e`, [`arXiv:2612.02431v1`](https://arxiv.org/abs/2612.02431)) — evolves evaluators for open-ended tasks from pairwise human preferences (reported human agreement **`61.5% -> 69.6%`** across 19 domains, ahead of GEPA and SkillOpt).
  - **`microsoft/EnvOpt`** (`18★`, `e9d3d0b346`, [`arXiv:2611.41901v2`](https://arxiv.org/abs/2611.41901)) — closed-loop environment optimization constructing RL training environments targeting policy failures.
  - **`microsoft/FreeHand`** (`2,135★`, `60e8ae331d`, [`arXiv:2612.02442v1`](https://arxiv.org/abs/2612.02442)) — minimalist ~200-word bash-only harness applying the *Bitter Lesson* to agent harnesses.
- **`SkillRevise` Canonical vs. Mirror Resolution:** Live GitHub inspection resolves earlier ambiguity: [`HKUST-KnowComp/skillrevise`](https://github.com/HKUST-KnowComp/skillrevise) (`11★`, MIT) is the **canonical lab repository** cited in EMNLP 2026 Findings ([`arXiv:2606.01139v4`](https://arxiv.org/abs/2606.01139)), while [`xuansenpa1/skillrevise`](https://github.com/xuansenpa1/skillrevise) (`58★`, MIT) is the first author's **byte-for-byte identical mirror** pinned to the exact same HEAD commit (`fb8042ac24`, `2026-09-05`).
- **`Trace2Skill` & `AutoSkill` SPDX License Verification:** Live API and file-tree inspection on `2026-12-05` confirmed a subtle compliance trap: **neither repository contains a `LICENSE` file in its root** (GitHub API returns `license: NONE`, and `ECNU-ICALK/AutoSkill`'s `pyproject.toml` also omits a `license` metadata field), **even though** `Trace2Skill`'s `README.md` renders an `Apache-2.0` badge and `AutoSkill`'s `README.md` renders an `MIT` badge. Automated SPDX compliance gates rightly treat both as unlicensed until an explicit `LICENSE` grant file is committed; treat both as literature references rather than direct code dependencies.

### 4.3 Statistical Reality Check (2026 Empirical Limits)

Before adopting any automated skill optimizer, teams must confront four hard empirical constraints verified directly from 2026 primary sources:

1. **Single-Repository Variance Wall (JetBrains Research, [`arXiv:2609.12742v1`](https://arxiv.org/abs/2609.12742)):** Evaluating GEPA and SkillOpt across three real Kotlin repositories (`JetBrains/koog`, `kotest/kotest`, `ktorio/ktor`) with **20 to 26 held-out tasks per repository** and real optimization budgets (Table 1: `$182.48–$368.82` and `4.7–13.0 h` for GEPA; `$263.56–$484.81` and `8.14–25.2 h` for SkillOpt, peaking on `ktorio/ktor` at **`$484.81` / `25.2 h`**; `$2,013.98` and `69.2 h` total), GEPA gained **`+4.9 pp`** and SkillOpt gained **`+0.1 pp`** over the seed — **neither could be separated from the agent's own run-to-run variance** at single-repository split sizes. Crucially, prose inspection looked persuasive to human maintainers, and a document chosen solely because it looked "complete" scored worst on actual behavior.
2. **Anytime-Valid Certification Floor ([`arXiv:2611.40028v1`](https://arxiv.org/abs/2611.40028)):** Formalizing skill-registry admission with commit-and-reveal hidden variants, anytime-valid betting tests (futility margins), and resubmission-proof online library control reveals that current per-skill evaluation sets are far too thin for rigorous sequential certification: **`0` skills are admitted from `10` paired units on `SWE-Skills-Bench`**; on **`SkillsBench`** (`18` paired units), per-exam betting admits `17` skills and `21/87` Benjamini–Hochberg (BH) admissions replicate on held-out configs, while online `e-LOND` library control averages only **`2.4/87`** (`0–5` across `90%` of arrival orders), with median budgets of **`127`** (operational `e-LOND`) or **`88`** (even horizon) paired units.
3. **Oracle Artifacts and Hidden Built-Ins in Benchmarks ([`arXiv:2611.33943v2`](https://arxiv.org/abs/2611.33943)):** Source-code auditing of `8,769` public SkillsBench trials (`1,531` paired `(configuration, task)` cells) showed that **3 tasks** (2 controlled-verified grader dependencies + 1 operational-definition gap, averaging `68.4 pp` lift) accounted for **`17%` of total summed lift** (dropping mean lift from **`17.6 pp -> 15.3 pp`**), while OpenHands injected **48 hidden built-in skills** in `155` of `184` audited trajectories and `<= 3` trials/condition could only detect per-task losses beyond `~24–30 pp`.
4. **Feedback-Free Self-Rewriting Erodes Expert Knowledge ([`arXiv:2611.25534v1`](https://arxiv.org/abs/2611.25534)):** Guo et al. (`2026-11-19`) show that letting models iteratively rewrite expert-written skills without task runs, execution feedback, or judgments causes every tested model to degrade across every benchmark — losing an average of **`15` points on SkillsBench after `30` rounds**. Without external feedback, rewriting pulls the skill toward the model's intrinsic prior and discards the out-of-prior expert knowledge that made it useful (protecting that out-of-prior knowledge in place via *SkillDiff* raises SkillsBench pass rates by `+4.8` points without altering core text). Never run feedback-free "LLM prose polish" loops on skills without trace-grounded evaluation.

**Operational Recommendation:** Keep automated skill optimization **strictly external** to `Jbmanllr/skills` and **deferred past `Jbmanllr/llm-eval` v0.2**. While a skill has `< 30` verifiable tasks, manual trace-grounded editing (`writing-for-agents` + RED/GREEN + transcript reading) beats expensive stochastic optimization loops.

### 4.4 Five Recommended Safeguards Before Automated Evolution Ships

> **Policy Boundary:** The five gates below are **recommended research safeguards** for qualifying output from external optimizers — **not** owner-set merge policy in [`AGENTS.md`](../../AGENTS.md), which currently governs `Jbmanllr/skills` via the 4 authoring gestures and formal `llm-eval` handoff.

Whenever an external trace-grounded optimizer (`SkillOpt`, `SkillRevise`, `EvoSkill`, `darwin-skill`, `cap-evolve`, `waza optimize`) proposes a candidate `v2` skill for `Jbmanllr/skills`, require all five safeguards before recommending merge:

1. **Physical Split Isolation & Sealed Holdout (`ADR-0013` in `Jbmanllr/llm-eval`, private `pre-release`: `docs/adr/0013-sealed-holdout-isolation-and-commit-reveal-exports.md`):** The optimizer sees `train`/`dev` traces only and **never** reads sealed holdout tasks, oracles, or per-task holdout feedback.
2. **Anti-Circularity & Open 5-Key Portability Gate:** Candidate `v2` must pass `@jbmanllr/skill-doctor --mode repo` with **`0` errors** (enforcing Open 5-Key Core, `<= 1,024` Unicode codepoints — and `<= 1,024` UTF-16 code units with `--target copilot-cli`, where `1,000` is an authoring headroom guideline not enforced by `skill-doctor` — `<= 24 KB` / `<= 500` lines, and zero vendor DSL/tool lock-in), pass `llm-eval oracle-check`, and satisfy sibling `Jbmanllr/llm-eval` anti-circularity screens (`docs/specs/04-skills-triggering-harnesses-and-holdouts.md`): `>= 12`-token overlap between skill text and task/oracle/grader config flags `circularity_suspect` with **scoped waiver semantics** (blocking confirmatory use unless waived, and invalidating the gate via `oracle_circularity_drop_flip` if dropping any single `circularity_suspect` task flips the verdict), while any skill-unique identifier in grader rules fails with **`GRADER_SKILL_COUPLED`**, which is **unwaivable**.
3. **Mandatory Gate 0–1 Security Re-Scan:** LLM optimizers frequently invent shortcuts that weaken oversight (`--no-verify`, bypass flags) or insert aggressive router-steering language. Every generated candidate must re-pass Gate 0 (`skill-doctor` + `_gate0.py`, **never autofixed**) and offline `--network=none` Docker Gate 1 (`SkillSpector --no-llm` + `cisco-ai-skill-scanner`) before any live execution.
4. **5-Arm Paired Qualification in One Window (`A, B1, C1, B2, C2`, `ADR-0003` in `Jbmanllr/llm-eval`, private `pre-release`: `docs/adr/0003-three-arm-skill-evaluation-protocol.md`):** Candidate `v2` must pass the pre-registered non-inferiority/superiority gate on **`B2 - B1`** (matched distractor catalog `D`), demonstrate no near-miss false-positive regression (`Triggering` Suite), and respect catalog context budgets (breaking ties toward the shorter skill, per `darwin-skill` v3.0 and SkillsBench v4 concision evidence).
5. **Human Diff Review & Cryptographic Pinning:** A human maintainer reviews the exact Markdown diff, trace rationale, and counts-only holdout gate verdict before committing the skill to `Jbmanllr/skills`, updating `README.md` / `skills.sh.json` parity, and recording the immutable commit SHA / `skill_tree_sha256`.

---

## 5. Canonical Handoff Contract Between `Jbmanllr/skills` and `Jbmanllr/llm-eval`

The authoritative operational runbook lives in [`skills/author-skill/references/llm-eval-handoff.md`](../../skills/author-skill/references/llm-eval-handoff.md) and aligns with `Jbmanllr/llm-eval` (private, `pre-release`) `docs/specs/04-skills-triggering-harnesses-and-holdouts.md` (Spec 04) and `docs/specs/05-cli-python-ux-and-recipes.md` (Spec 05).

### 5.1 Light-Coupling Flow

```mermaid
flowchart LR
    subgraph SKILLS["Jbmanllr/skills (Authoring & Gate 0 - Zero Keys, < 1 s)"]
        S1["Author / Edit skills/name/SKILL.md\n(Open 5-Key Core, Neutral Prose, Depth 1)"]
        S2["Run @jbmanllr/skill-doctor\n(0 Errors, Gate 0 & Catalog Hygiene)"]
        S3["Freeze Read-Only Input\n(Path + git rev-parse HEAD SHA)"]
        S1 --> S2 --> S3
    end

    subgraph EVAL["Jbmanllr/llm-eval (Isolated Behavioral Harness - Apache-2.0)"]
        E1["1. llm-eval security --gate 0,1\n(Offline Gate 0 + Docker --network=none Gate 1)"]
        E2["2. llm-eval lock manifest.toml\n(0 USD, Immutable manifest.lock.json)"]
        E3["3. llm-eval oracle-check\n(5-Check Absent Sandbox, 0 USD)"]
        E4["4. llm-eval run --max-budget-usd\n(3-Arm A/B/C or 5-Arm v1 vs v2)"]
        E5["5. llm-eval report & gate\n(Tri-State Verdict: pass / fail / invalid)"]
        E1 --> E2 --> E3 --> E4 --> E5
    end

    S3 -->|"Read-only path / SHA\n(Zero eval files inside skills/name/)"| E1
    E5 -->|"Verdict + Campaign ID + Aggregate Report\n(Zero holdout leakage)"| S1
```

### 5.2 Pre-Flight and Zero-Eval-Leakage Rules

Before handing a skill from `Jbmanllr/skills` to `Jbmanllr/llm-eval`:

1. **Zero Eval Artifacts Inside `skills/<name>/`:** Never place `evals/`, `manifest.toml`, `manifest.lock.json`, grading scripts, synthetic fixtures, or holdout archives inside `skills/<name>/`. Store all manifests and evaluation workspaces inside the evaluation repository or an external workspace.
2. **Pass Deterministic Gate 0 First (`0` errors):**
   ```bash
   npx --yes @jbmanllr/skill-doctor --scope full --verbose
   ```
3. **Freeze the Input:** Record both the skill path (`skills/<skill-name>`) and exact commit SHA (`git rev-parse HEAD`), and keep the skill directory unmodified for the entire campaign so `skill_tree_sha256` and lock digests remain reproducible.
4. **Fail-Closed Availability Check:** Verify `command -v llm-eval` before running the sequence. If `llm-eval` is not installed in the current environment, report that static Gate 0 passed and formal evaluation awaits the `llm-eval` CLI — **never improvise a substitute LLM evaluation harness inside `Jbmanllr/skills`**.

### 5.3 Canonical Spec 05 CLI Handoff Pipeline

To prevent CLI drift, the single authoritative command-by-command runbook lives in **[`skills/author-skill/references/llm-eval-handoff.md`](../../skills/author-skill/references/llm-eval-handoff.md)** (always executed from the external evaluation workspace against the read-only `<skill-dir>` and `<manifest.toml>`, never inside `skills/<skill-name>/`). Conceptually, the Spec 05 sequence proceeds through five ordered stages:

1. **Offline Security (`llm-eval security`):** Static Gate 0 + offline `--network=none` Docker Gate 1 (`--gate 0,1`, `$0` API spend; planned v0.2 Gate 3 is not yet accepted by `--gate`).
2. **Immutable Lock (`llm-eval lock`):** Compiles and validates `manifest.lock.json` (`$0` API spend, zero network).
3. **Oracle Pre-Check (`llm-eval oracle-check`):** Verifies the 5-check red/green oracle suite (`green`, `red_null`, `red_near`, `green_alt`, `determinism`) in a clean `Absent` sandbox (`$0` API spend).
4. **Budget-Capped Paired Campaign (`llm-eval run`):** Executes the 3-arm or 5-arm paired campaign strictly behind explicit user spend authorization and a hard `--max-budget-usd` ceiling.
5. **Statistical Report & Tri-State Gate (`llm-eval report` / `llm-eval gate`):** Emits aggregate estimands, CIs, sensitivity bounds, and a tri-state non-inferiority verdict (`pass` / `fail` / `invalid`) at `$0` API spend.

**Zero API Spend vs. `.eval` File I/O (Spec 05 Distinction):** Do not conflate keyless `$0` API execution with zero `.eval` file opens:

- **`$0` API spend AND `0` `EvalLogReader` (`.eval`) opens:** `llm-eval report`, `llm-eval gate`, `llm-eval reprice`, `llm-eval plan`, `llm-eval fingerprint-diff`, `llm-eval series`, `llm-eval export --profile public|analysis`, and default fast `llm-eval verify` operate exclusively over persisted JSONL ledgers and store metadata.
- **`$0` API spend (keyless) BUT opens `.eval` files:** `llm-eval grade <campaign-id> --offline` opens `.eval` logs via `EvalLogReader` to execute offline grading passes/extractors, and `llm-eval verify <campaign-id> --deep` opens `0` `EvalLogReader` sessions but explicitly streams and re-hashes every `.eval` archive and CAS blob as opaque raw bytes inside `CampaignStore`.

### 5.4 Exit Codes, Tri-State Verdicts, and Sealed Holdout Isolation

- **Canonical 8-Code Exit Table (Spec 05 §1.3):**
  - `0` (`OK`): Clean success / all `gate` verdicts `pass`.
  - `1` (`CHECK_FAILED`): Valid evaluative/policy failure (`gate` `fail`, unconfirmed two-look Stage-1 `continue`, unwaived `security` fail, `oracle-check` fail, `verify` mismatch, incurable Series Break).
  - `2` (`USAGE_OR_CONFIG_ERROR`): Invalid TOML/schema, stale lock, `HoldoutIsolationError`, raising `--max-budget-usd`, passing `.toml` directly to `run`, or post-hoc `plan` misuse.
  - `3` (`GATE_INVALID`): Tri-state `gate` verdict `invalid` (zero valid fails, `>= 1` invalid, including determinism failure, `max_triad_loss` breach, `oracle_circularity_drop_flip`, or `holdout_budget_exhausted`).
  - `4` (`PARTIAL_STOP`): Early halt (`budget_exhausted`, `window_expired`, `fingerprint_shift`, `circuit_breaker`; partial artifacts sealed).
  - `5` (`DETERMINISM_FAILED`): Close-time `needs == ∅` determinism self-check mismatch.
  - `6` (`INFRA_OR_RUNTIME_ERROR`): Docker unreachable, provider 401/403, Gate 1 scanner fault, corrupt store.
  - `130` (`INTERRUPTED`): Graceful `SIGINT` stop with partial seal attempt.
- **Sealed Holdout Guarantees (`ADR-0013` / Spec 04 §6):**
  - Holdout tasks, oracles, and fixtures live physically outside the Git repo inside an externally decrypted encrypted archive (e.g., `age`/`sops`; zero third-party crypto deps in core `llm-eval`). In-repo commits store only `holdout-commitment.json` (counts, Merkle root, disjoint split-cluster hashes, `salt_commitment = sha256(salt)`).
  - `ManifestResolver` fails closed (`HoldoutIsolationError`, exit `2`) if a holdout resolves inside the Git repo/`cwd`/skills/`HOME`, overlaps `train`/`dev` clusters, or runs with `git_dirty=True`, `kind="exploratory"`, or `optimization_mode=True`.
  - Public exports emit epoch-salted commit–reveal refs (`ht_...` / `hc_...`) and aggregate estimands only (`0` per-task leakage), backed by an append-only exposure ledger capping **`5` gate verdicts per skill lineage per epoch** and **`30` total per epoch**.

---

## 6. Primary Source Index

### 6.1 Repositories and Releases Verified Live (`2026-12-05`)

| Repository | URL | Stars | License (Root API) | Release Tag (Tag Commit) | Inspected HEAD (`2026-12-05`) |
|---|---|---:|---|---|---|
| **`Jbmanllr/llm-eval`** *(private, `pre-release`)* | Private repository (`pre-release`, no public URL) | — | `NONE` on `main` *(root `LICENSE` `Apache-2.0` & `src/llm_eval/security/_gate0.py` on `feat/v0.1-core`)* | `pre-release` *(unreleased)* | `feat/v0.1-core` `9a1cb2d` *(ancestor `92591d5`; incl. `#32` `ref-skill-lift-gha` & `ref-skill-lift-sqlite`)* |
| **`UKGovernmentBEIS/inspect_ai`** | https://github.com/UKGovernmentBEIS/inspect_ai | `3,425` | `MIT` | `0.3.295` (`0cc11c51`) | `07c4084469` |
| **`microsoft/waza`** | https://github.com/microsoft/waza | `1,532` | `MIT` | `v0.42.2` (`0d704971cf`) | `main` `ed7f940dd7` |
| **`promptfoo/promptfoo`** | https://github.com/promptfoo/promptfoo | `28,023` | `MIT` | `0.127.0` (`1f5cf5df`) | `8d906a9236` |
| **`alibaba/skill-up`** | https://github.com/alibaba/skill-up | `1,545` | `Apache-2.0` | `v0.16.0` (`c1995eca`) | `4eac9f12ea` |
| **`NVIDIA/SkillEvaluator`** | https://github.com/NVIDIA/SkillEvaluator | `4,821` | `Apache-2.0` | `v1.4.0` (`38ff45ea`) | `b05a3290d0` |
| **`ai-evals-course/evals-skills`** | https://github.com/ai-evals-course/evals-skills | `1,887` | `Apache-2.0` | — *(untagged)* | `80d5f7b012` *(9 skills verified)* |
| **`anthropics/skills`** | https://github.com/anthropics/skills | `204,614` | `NONE` root (`Apache-2.0` in `skills/skill-creator/LICENSE.txt`) | — *(untagged)* | `c82f95bc9d` |
| **`openai/codex`** | https://github.com/openai/codex | `137,398` | `Apache-2.0` | `rust-v0.174.0` (`2d42293d`) | `64486281e3` |
| **`microsoft/SkillOpt`** | https://github.com/microsoft/SkillOpt | `19,595` | `MIT` | `v0.2.0` (`e4ea6a67`) | `1729976294` |
| **`microsoft/EvalOpt`** | https://github.com/microsoft/EvalOpt | `29` | `MIT` | — *(untagged)* | `1e6243dc7e` |
| **`microsoft/SkillLens`** | https://github.com/microsoft/SkillLens | `198` | `MIT` | — *(untagged)* | `471e833f4d` |
| **`microsoft/Resource2Skill`** | https://github.com/microsoft/Resource2Skill | `580` | `MIT` | — *(untagged)* | `1d562f932f` |
| **`microsoft/EnvOpt`** | https://github.com/microsoft/EnvOpt | `18` | `MIT` | — *(untagged)* | `e9d3d0b346` |
| **`microsoft/FreeHand`** | https://github.com/microsoft/FreeHand | `2,135` | `MIT` | — *(untagged)* | `60e8ae331d` |
| **`HKUST-KnowComp/skillrevise`** *(canonical)* | https://github.com/HKUST-KnowComp/skillrevise | `11` | `MIT` | — *(untagged)* | `fb8042ac24` |
| **`xuansenpa1/skillrevise`** *(identical mirror)* | https://github.com/xuansenpa1/skillrevise | `58` | `MIT` | — *(untagged)* | `fb8042ac24` |
| **`alchaincyf/darwin-skill`** | https://github.com/alchaincyf/darwin-skill | `7,159` | `MIT` | `v3.0.2` (`5a8e633a`) | `98268639d3` |
| **`gepa-ai/gepa`** | https://github.com/gepa-ai/gepa | `7,709` | `MIT` | `v0.1.4` (`8b0ce6cd`) | `ce5b0d6e3d` |
| **`sentient-agi/EvoSkill`** | https://github.com/sentient-agi/EvoSkill | `1,328` | `Apache-2.0` | `v2.0.0` (`331ac10a`, `v2` branch) | `main` `36f6f04952` |
| **`skillberry-ai/cap-evolve`** | https://github.com/skillberry-ai/cap-evolve | `72` | `Apache-2.0` | `v0.2.0` (`520ecbe8`) | `0e42d0fc3a` |
| **`Zhang-Henry/CoEvoSkills`** | https://github.com/Zhang-Henry/CoEvoSkills | `91` | `Apache-2.0` | — *(untagged)* | `4380d4bff6` |
| **`Qwen-Applications/Trace2Skill`** | https://github.com/Qwen-Applications/Trace2Skill | `342` | **`NONE`** *(README badge says Apache-2.0; no `LICENSE` file)* | — *(untagged)* | `3d0b52a140` |
| **`ECNU-ICALK/AutoSkill`** | https://github.com/ECNU-ICALK/AutoSkill | `624` | **`NONE`** *(README badge says MIT; no `LICENSE` file or `pyproject.toml` license)* | — *(untagged)* | `94c47ca488` |

### 6.2 Peer-Reviewed Papers and Preprints

- **Im (2026-11-10) — *When Evaluators of AI Agents Disagree: An Empirical Study of Native Scoring, LLM Judges, and Commit-Boundary Checks on $\tau^2$-bench*:** https://arxiv.org/abs/2611.14581 (`v1`)
- **Chettupalli & Dingari (2026-11-29) — *Certifying That an Agent Skill Helps: Anytime-Valid, Resubmission-Proof and Verifiable Admission for Skill Registries*:** https://arxiv.org/abs/2611.40028 (`v1`)
- **Zhang & Long (2026-11-28) — *What Does Skill Lift Actually Measure? A Source-Code-Level Audit and Noise-Aware Reanalysis of SkillsBench*:** https://arxiv.org/abs/2611.33943 (`v2`)
- **Kozyrev, Kozyrev & Podkopaev / JetBrains Research (2026-09-11) — *Skill Issue: Lessons from Optimizing Repository SKILLs for Coding Agents*:** https://arxiv.org/abs/2609.12742 (`v1`)
- **Li et al. (2026-06-14) — *SkillsBench: Benchmarking How Well Agent Skills Work Across Diverse Tasks*:** https://arxiv.org/abs/2602.12670 (`v4`)
- **Kevin, Raghavan, Puget et al. / NVIDIA (2026-08-20) — *Evaluating Skills, Not Just Agents: Agentic Continuous Evaluation of Skills (ACES)*:** https://arxiv.org/abs/2608.20614 (`v1`)
- **CORSA (2026-10-13) — *Surviving the Router: Optimizing Skill Injections for Retrieval and Execution*:** https://arxiv.org/abs/2610.08098 (`v2`)
- **Bai et al. (2026-10) — *SkillDAG: Self-Evolving Typed Skill Graphs for LLM Skill Selection at Scale* (Findings of EMNLP 2026):** https://aclanthology.org/2026.findings-emnlp.1022/ (DOI `10.18653/2026.findings-emnlp.1022`)
- **Dong et al. (2026-11-23) — *SkillBuffBench: Measuring What Agent Skills Contribute across Harnesses, Models, Skill Access Modes and Memory*:** https://arxiv.org/abs/2611.22017 (`v2`)
- **Guo et al. (2026-11-19) — *How Feedback-Free Self-Evolution Reshapes Agent Skills: A Systematic Study*:** https://arxiv.org/abs/2611.25534 (`v1`)
- **Jiang et al. (2026-12-01) — *From Availability to Utility: Auditing Skill Uptake and Conversion in LLM Agents*:** https://arxiv.org/abs/2612.01715 (`v1`)
- **Yang et al. / Microsoft Research (2026-05-25) — *SkillOpt: Executive Strategy for Self-Evolving Agent Skills* (NeurIPS 2026 Spotlight):** https://arxiv.org/abs/2605.23904 (`v2`)
- **Huang et al. / Microsoft Research (2026-05-22) — *From Raw Experience to Skill Consumption* (`SkillLens`):** https://arxiv.org/abs/2605.23899 (`v1`)
- **Fan et al. / Microsoft Research (2026-07-17) — *RESOURCE2SKILL: Distilling Executable Agent Skills from Human-Created Multimodal Resources*:** https://arxiv.org/abs/2606.29538 (`v4`)
- **Microsoft Research (2026-12-03) — *EnvOpt: Closed-Loop Environment Optimization for Agent Post-Training*:** https://arxiv.org/abs/2611.41901 (`v2`)
- **Tian et al. / Microsoft Research (2026-12-01) — *EvalOpt: Evolving Evaluators for Open-Ended Tasks with Human Feedback*:** https://arxiv.org/abs/2612.02431 (`v1`)
- **Microsoft Research (2026-12-01) — *Freehand: The Bitter Lesson Comes to Agent Harnesses*:** https://arxiv.org/abs/2612.02442 (`v1`)
- **Liu et al. / HKUST-KnowComp (2026-09-03) — *SkillRevise: Improving LLM-Authored Agent Skills via Trace-Conditioned Skill Revision* (EMNLP 2026 Findings):** https://arxiv.org/abs/2606.01139 (`v4`)
- **Alzubi et al. / Sentient Labs (2026-03-03) — *EvoSkill: Automated Skill Discovery for Multi-Agent Systems*:** https://arxiv.org/abs/2603.02766 (`v1`)
- **Huang, Nama & Alzubi / Sentient Labs (2026-10-26) — *EvoSkill v2: Fully Agentic Skill Evolution from Benchmark Adaptation to a Stateful Evolver*:** https://arxiv.org/abs/2610.25931
- **Zhang et al. (2026-08-10) — *CoEvoSkills: Self-Evolving Agent Skills via Co-Evolutionary Verification* (COLM 2026):** https://arxiv.org/abs/2604.01687 (`v3`)
- **Gao, Chen & Wang (2026-10-03) — *SelfEvoSkill: Paired Execution Audits for Skill Revision without External Outcome Supervision*:** https://arxiv.org/abs/2606.14239 (`v2`)
- **Ni et al. (2026-06-04) — *Trace2Skill: Distill Trajectory-Local Lessons into Transferable Agent Skills*:** https://arxiv.org/abs/2603.25158 (`v5`)
- **Yang et al. (2026-03-05) — *AutoSkill: Experience-Driven Lifelong Learning via Skill Self-Evolution*:** https://arxiv.org/abs/2603.01145 (`v2`)

### 6.3 Official Guides and Sibling Research Pointers

- **Promptfoo — *Test Agent Skills* Official Guide:** https://www.promptfoo.dev/docs/guides/test-agent-skills/ (source: https://github.com/promptfoo/promptfoo/blob/main/site/docs/guides/test-agent-skills.md)
- **Promptfoo — *Promptfoo Is Joining OpenAI* (`2026-03-09`):** https://www.promptfoo.dev/blog/promptfoo-joining-openai/
- **Microsoft Waza Documentation & Harbor Guide:** https://microsoft.github.io/waza/ · https://microsoft.github.io/waza/guides/harbor/
- **Anthropic — *Test Plugins with Evals* (`claude plugin eval`):** https://code.claude.com/docs/en/plugin-evals
- **Anthropic Engineering — *Demystifying Evals for AI Agents*:** https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents
- **OpenAI — *Testing Agent Skills Systematically with Evals* & *Why We No Longer Evaluate SWE-bench Verified*:** https://developers.openai.com/blog/eval-skills · https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/
- **Sibling Research Archive in `Jbmanllr/llm-eval` `(private, pre-release)`** *(plain-text paths; private repository)*:
  - `docs/research/README.md`
  - `docs/research/2026-12-04-llm-skill-eval-landscape.md` — Full behavioral eval, judges, security, observability, and statistical landscape
  - `docs/research/inspect-ai-and-genai-prices.md` — Inspect AI `0.3.295`, `inspect_swe`, and `genai-prices` runtime verification
  - `docs/research/security-gate-scanners.md` — Offline Gate 0 and Docker Gate 1 (`SkillSpector --no-llm`, `cisco-ai-skill-scanner`) audit
  - `docs/research/permissive-stats-libraries.md` — Permissive statistical core (`numpy`/`scipy` only — explicitly excludes `statsmodels` and `GPL-3.0` transitive deps, CR2/Satterthwaite, wild cluster bootstrap)
  - `docs/research/cross-harness-surfaces.md` — Cross-harness automation surfaces (`inspect_swe` vs Harbor, ACES, Codex CLI, Antigravity `agy`)
  - `docs/specs/04-skills-triggering-harnesses-and-holdouts.md` & `docs/specs/05-cli-python-ux-and-recipes.md`
- **Companion Research Documents in `Jbmanllr/skills`:**
  - [`01-authoring-methods-and-empirical-evidence.md`](./01-authoring-methods-and-empirical-evidence.md)
  - [`02-cross-harness-portability-and-limits.md`](./02-cross-harness-portability-and-limits.md)
  - [`03-static-linting-smells-and-catalog-health.md`](./03-static-linting-smells-and-catalog-health.md)
  - [`04-security-gate0-and-supply-chain.md`](./04-security-gate0-and-supply-chain.md)

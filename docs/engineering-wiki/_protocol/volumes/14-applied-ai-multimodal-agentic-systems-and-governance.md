# Volume 14 Charter — Applied AI, Multimodal, Agentic Systems & Governance

- **Target Directory:** `14-applied-ai-multimodal-agentic-systems-and-governance/`
- **Domain Mission:** Establish empirically grounded engineering practices for LLM applications, prompt/instruction & agent-skill authoring, real-time multimodal/VLA systems, autonomous agent harnesses, foundation-model/agent evaluation, alignment/interpretability, and AI governance.

## Core Questions
1. How do context rot, instruction-density ceilings, progressive disclosure, and format constraints govern real LLM and agent-skill reliability?
2. Which multi-agent orchestration, tool-protocol, and external-verifier patterns actually beat single-agent baselines without token amplification or conformity collapse?
3. How do full-duplex multimodal voice/vision/VLA applications meet strict latency and grounding budgets?
4. What statistical and grading rigor is required to evaluate stochastic foundation-model applications honestly and govern their risks?

## Anchor Problem Classes (Named Items Are Examples, Not Mandatory Checkboxes)
*(Note: Paywalled ISO standards are cited for existence/scope; ground technical claims in NIST AI RMF, EU AI Act official text, and open peer-reviewed literature.)*
1. **LLM Applications, RAG & Context Engineering:** Constrained/structured decoding & format-tax trade-offs, RAG architectures (hybrid, agentic, GraphRAG) & failure taxonomy, citation grounding, context-window degradation (context rot, lost-in-the-middle), working/episodic/semantic/procedural memory & compiled wiki patterns.
2. **Prompt, Instruction & Agent-Skill Authoring:** Instruction-density cliffs, progressive disclosure vs ambient context (`AGENTS.md`), risk-calibrated specificity, negative vs positive constraint trade-offs, trigger pointer engineering, skill catalog routing/saturation, and trace-grounded skill iteration.
3. **Real-Time Multimodal, Voice/Audio, Vision & VLA Systems:** Full-duplex speech-to-speech vs cascaded ASR→LLM→TTS, VAD/turn-taking/barge-in cancellation, sub-300ms voice-agent tool-calling; vision/video frame budgeting; dual-system Vision-Language-Action (VLA) policy architectures.
4. **Agentic Systems, Tool Protocols & Harness Engineering:** Agent control loops (ReAct, plan-execute, tree search, durable workflows), tool interfaces & protocols (function calling, MCP), multi-agent orchestration (hierarchies, swarms, verification loops, anti-telephone-game handoffs), model-routing cost-quality curves, determinism vs open agency.
5. **Foundation-Model & Agent Evaluation & Red-Teaming:** `ISO/IEC/IEEE 29119-11`; eval-driven development, benchmark contamination & construct validity, deterministic/code-first grading vs LLM-as-judge biases & calibration, stochastic inference (paired designs, clustered CIs, pass@k vs pass^k, online e-value gating), trajectory debugging & red-teaming.
6. **AI Safety, Interpretability & Oversight:** Specification gaming, reward hacking, sycophancy & deceptive alignment risks, uncertainty calibration & hallucination bounds, mechanistic & behavioral interpretability, scalable oversight & AI control protocols.
7. **AI Quality & Governance Standards:** `ISO/IEC 25059:2023` & `ISO/IEC 42001` (existence/scope), `NIST AI RMF` (open PDF), `EU AI Act` official text & machine-readable provenance/marking obligations.

## Open Frontier & Creative Mandate
Separate empirically verified agentic gains from hype (unguided debate conformity collapse, static doc scores failing to predict runtime lift, eval sample-size walls). Split or expand dossiers freely within budget.

## Out-of-Scope (Cross-Link Instead)
- General experimental statistics & sequential e-value theory → **Vol 00**
- Agent-ready software architecture & coding-agent PR review → **Vol 06 / Vol 07**
- Classical lexical/vector IR & RecSys ranking → **Vol 11**
- Adversarial AI/agent security (prompt injection, poisoning, confinement) → **Vol 12**
- Training, RLVR data pipelines, quantization, edge runtimes & classical ML validation → **Vol 13**
- Human-Agent Interaction (HAX) UX & approval-fatigue UI → **Vol 15**
- Underlying WebRTC SFU/SVC/codec media pipelines & robotics actuation safety → **Vol 16**
- Human-AI team throughput, code churn & ethics/liability → **Vol 17**

## Authoritative Ecosystems (Non-Exhaustive Leads)
NeurIPS / ICLR / ACL / EMNLP / ICML · NIST AI RMF · EU Official Journal (AI Act) · Anthropic / OpenAI / Google DeepMind primary research reports.

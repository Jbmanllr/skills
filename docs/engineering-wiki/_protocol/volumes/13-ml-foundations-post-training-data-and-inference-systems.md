# Volume 13 Charter — ML Foundations, Post-Training Data & Inference Systems

- **Target Directory:** `13-ml-foundations-post-training-data-and-inference-systems/`
- **Domain Mission:** Establish the statistical, data-centric, distributed-training, inference-optimization, edge-runtime, predictive-validation, and MLOps foundations for building, validating, compressing, and serving ML and foundation models at scale.

## Core Questions
1. How do generalization bounds, classical leakage-safe validation, and neural scaling laws govern when more data, parameters, or test-time compute actually help?
2. Which post-training curation, verifier-authoring (RLVR), and synthetic-data controls prevent reward hacking and cross-generational model collapse?
3. How do distributed parallelism, KV-cache management, quantization, and on-device runtimes trade latency, memory bandwidth, thermal limits, and accuracy?
4. What architectural patterns prevent data drift, training-serving skew, and hidden ML technical debt in production?

## Anchor Problem Classes (Named Items Are Examples, Not Mandatory Checkboxes)
1. **Statistical Learning, RL & Classical Predictive Validation:** Empirical risk minimization, bias-variance & double descent, PAC/VC bounds, supervised/unsupervised/self-supervised learning, PGMs, RL (MDPs, policy gradients, RLHF/RLAIF/DPO/GRPO), symbolic AI/search; **classical predictive model validation, calibration, operating-point selection & leakage-safe longitudinal splits**.
2. **Deep Learning & Foundation Model Architectures:** CNNs, RNNs, Transformers & attention variants, SSMs/Mamba, Mixture-of-Experts (MoE), diffusion & flow matching, neural scaling laws (Kaplan, Chinchilla, inference-time compute scaling), pretraining dynamics, compression (quantization, pruning, distillation, LoRA/PEFT).
3. **Post-Training Data Engineering, RLVR & Synthetic Data Pipelines:** Pre/mid-training curation, filtering & decontamination; RLVR sandboxed task & verifier authoring; synthetic data flywheels & cross-generational model collapse/diversity narrowing; hybrid human–AI annotation pipelines (rubrics, inter-annotator agreement κ/α, reward curation).
4. **Distributed Training & Cloud Inference Systems:** Parallelism topologies (DP, TP, PP, CP, ZeRO/FSDP), kernel & serving optimizations (FlashAttention, KV-cache management, PagedAttention, continuous batching, speculative decoding, prefix/disaggregated prefill-decode caching).
5. **On-Device & Edge AI Engineering:** Mobile/local runtimes (CoreML/ANE, LiteRT, ExecuTorch, `llama.cpp`/GGUF, WebGPU/WebNN), NPU/memory-bandwidth & KV-cache RAM budgets, thermal throttling, hybrid local+cloud fallback routing, delta model-weight distribution.
6. **MLOps, Reproducibility & ML Technical Debt:** Feature stores, training/data lineage & reproducibility, data/concept/label drift monitoring, shadow deployments, *Hidden Technical Debt in Machine Learning Systems* (Sculley et al.).

## Open Frontier & Creative Mandate
Audit scaling and optimization claims against real hardware/data limits (quantization accuracy cliffs, synthetic data collapse thresholds, disaggregated serving cost-latency curves, RLVR verifier gaming). Split or expand dossiers freely within budget.

## Out-of-Scope (Cross-Link Instead)
- Pure convex optimization, linear algebra & OCP MX numeric formats → **Vol 01**
- GPU hardware microarchitecture & Ultra Ethernet/NVLink fabrics → **Vol 05**
- 10k-GPU fleet reliability, stragglers & SRE overload → **Vol 09**
- Foundation-model/agent evaluations, RAG, voice/VLA apps, skill authoring & AI safety/governance → **Vol 14**
- Embedded firmware A/B OTA slot recovery → **Vol 16**

## Authoritative Ecosystems (Non-Exhaustive Leads)
NeurIPS / ICML / ICLR / MLSys · arXiv `cs.LG`/`cs.AI`/`cs.DC` · Hastie/Tibshirani/Friedman (*ESL* open PDF) · Sutton & Barto (open PDF) · vLLM / PyTorch / ExecuTorch / `llama.cpp` primary specs & papers.

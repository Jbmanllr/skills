# Engineering Wiki Research Protocol — Router Index

- **Version:** `4.0` (19 Balanced Volumes · Read-Only Validator · Two-Pass Decoupling · 4 Modes)
- **Status Enum:** `pending | drafted | repair | verified | blocked | stale` (resume all non-terminal; terminal = `verified`, `blocked`).
- **Sole Writer:** Only Tier 0 (or `refresher`/`adjudicator`) writes top-level `_meta/` ledgers. Workers write only assigned dossiers, Evidence Packs, and ID-keyed `_meta/{plans,briefs,units,audits}/` files.
- **Validator:** `scripts/verify-wiki.mjs` (read-only; `--generate` emits `_meta/GAPS.md`, `CONCEPTS.md`, `BIBLIOGRAPHY.md`, `_meta/SKILLS.tsv`; `--dependents <ID>` lists inbound readers).

## Modes & Subagent Roles
| Mode / Role | File | Scope Loaded |
| --- | --- | --- |
| `build` · Tier 0 | `roles/orchestrator.md` | `_meta/` ledgers + `INDEX.md` |
| `build` · Tier 1 | `roles/volume-lead.md` | 1 assigned `volumes/<NN>-*.md`; plans & exits |
| `build` · Tier 2 | `roles/researcher.md` | 1 brief + Atlas slice; `dossier-contract.md` in Step 2 only |
| `build` · Tier 4 | `roles/auditor.md` | 1 dossier + Evidence Pack; re-fetches primary sources |
| `build` · Phase 5 | `roles/synthesizer.md` | Vol `18` atlases citing `[<ID>:S<n>]` + `_meta/SKILLS.tsv` |
| `refresh`/`expand` | `roles/refresher.md` | Delta update since `Last Verified`/`Last Refreshed` or add topic |
| `adjudicate` | `roles/adjudicator.md` | Blind cross-model audit & merge into `CANONICAL_ROOT` |

## Conditional Playbooks (1-Hop — Load Only When Triggered)
- `_meta/` schemas & status transitions → `playbooks/state-schemas.md`
- Step 2 Format-Last dossier synthesis → `playbooks/dossier-contract.md`
- Source inspection, Evidence Cards & Atlas updates → `playbooks/source-verification.md`
- Source conflicts, folklore audits & cross-volume disputes → `playbooks/conflict-resolution.md`

## Volume Charters (`volumes/` — `00–18`)
- `00` `volumes/00-epistemology-and-methodology.md` | Scientific method, causal inference, stats, ESE/DSR, ontologies, debiasing
- `01` `volumes/01-math-logic-and-formal-foundations.md` | Discrete math, logic, algebra/categories, numerical/MX, queueing, coding, optimization, control
- `02` `volumes/02-physical-electrical-hardware-and-classical-engineering.md` | Mechanics/fatigue, materials, thermo/fluids/process, electrical/EMC/RF/power, silicon/EDA, DFX, LCA
- `03` `volumes/03-systems-engineering-dependability-safety-and-operations.md` | SEBoK/ISO 15288/MBSE, Dependability/RAMS, STPA safety, SoS, Lean/SPC, accident science/HSI, tech risk/disposal
- `04` `volumes/04-theoretical-cs-plt-and-formal-methods.md` | Computability, complexity, algorithms, PL semantics, types/memory/data races, compilers/MLIR/Wasm/LSP, verification, quantum
- `05` `volumes/05-architecture-os-networking-and-wire-protocols.md` | CPU/CXL, GPUs/Ultra Ethernet, OS/`sched_ext`/eBPF, virtualization, hardware sync, networking/WebSocket-SSE/wireless, storage/`fsync`, wire serialization/ABI
- `06` `volumes/06-software-architecture-design-and-construction.md` | Modularity/agent-ready codebases, styles/ATAM, DDD/MDE/SPLE, API/SDK/deprecation, construction/errors, refactoring/legacy, SCM/Git/builds/codemods, ADRs
- `07` `volumes/07-lifecycle-requirements-verification-and-testing.md` | Requirements/ISO 25010:2023/spec-driven, behavioral testing/doubles, TDD/BDD, PBT/fuzz/mutation, DST/oracles, debugging/flakiness, code review/forecasting
- `08` `volumes/08-distributed-systems-consensus-and-coordination.md` | Clocks/FLP/CAP, consensus/replication/DAG-BFT, consistency/2PC/Calvin/Sagas/CRDTs, object-store-native & caching, messaging/queues/webhooks/workflows
- `09` `volumes/09-sre-observability-performance-and-delivery-platforms.md` | SRE/SLOs/rate-limiting/metastability/AI clusters, Incident Command System/DR/chaos, OTel/profiles, perf qualification/profiling, CI/CD/flags/config-push, cloud/K8s/IDP, FinOps
- `10` `volumes/10-applied-saas-multi-tenant-and-product-platforms.md` | Multi-tenant/RLS/cells, billing/metering/entitlements, B2B SSO/SCIM, scheduling & email/push deliverability, media uploads/quarantine, A/B experimentation (SRM/CUPED)
- `11` `volumes/11-data-engineering-databases-search-and-ranking.md` | Relational/query opt, MVCC/SSI/Adya, online OLTP DDL/tuning/pooling, B+/LSM/NewSQL/branchable DBs, streaming/Iceberg v3/Lance/IVM, governance, IR/ANN/graphs, RecSys/ranking
- `12` `volumes/12-security-cryptography-privacy-and-anti-abuse.md` | Security arch/Zero Trust, applied & PQC crypto/RFC 10024/MLS, web/API/DPoP/DBSC/ReBAC, memory/firmware/TEE, cloud IAM/SPIFFE & OT/ICS cyber, supply chain/SLSA/EPSS, privacy/OSCAL, anti-abuse & AI security
- `13` `volumes/13-ml-foundations-post-training-data-and-inference-systems.md` | Statistical learning/RL/classical validation, deep learning/scaling, post-training/RLVR/synthetic data, distributed training & LLM inference, on-device/edge AI, MLOps/ML debt
- `14` `volumes/14-applied-ai-multimodal-agentic-systems-and-governance.md` | LLM/RAG/context/memory, prompt/instruction & agent-skill authoring, multimodal/voice/VLA, agentic systems/MCP/harnesses, foundation/agent evals, AI safety/interpretability, AI governance
- `15` `volumes/15-hci-visualization-client-systems-and-dx.md` | HCI/ergonomics/usability, visual UI & Data Visualization, a11y (WCAG 2.2/EAA/ADA), i18n/Unicode, browsers/web perf, frontend/design systems/CSCW, mobile, DX/CLI & HAX
- `16` `volumes/16-specialized-cyber-physical-media-scientific-and-regulated.md` | Embedded/RTOS/WCET/OTA slots, robotics/SLAM, graphics/games/ECS/netcode/XR, codecs/DSP/MoQ, HPC/ASME V&V, geospatial/routing/OR, financial ledgers/payments, biomedical/bioinformatics
- `17` `volumes/17-socio-technical-economics-leadership-and-history.md` | SE economics/TCO/real options, Conway/Team Topologies/Westrum, leadership/DORA-SPACE/vendor governance, Human-AI workflows & pedagogy, ethics/liability/OSS licensing, computing history
- `18` `volumes/18-synthesis-and-skill-atlas.md` | 4 Master Atlases (`roles/synthesizer.md`): Laws & Myths · Postmortems · Unifying Invariants · Grounded Skill Roadmap

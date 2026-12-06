# Volume 16 Charter — Specialized Cyber-Physical, Media, Scientific & Regulated Domains

- **Target Directory:** `16-specialized-cyber-physical-media-scientific-and-regulated/`
- **Domain Mission:** Establish the specialized engineering invariants, real-time constraints, numerical/media pipelines, geospatial/OR solvers, financial ledgers, and biomedical systems engineering for domains with strict physical, deterministic, or regulatory envelopes.

## Core Questions
1. How do hard real-time scheduling, WCET analysis, atomic OTA slot recovery, and runtime safety envelopes guarantee bounded cyber-physical behavior?
2. Which data-oriented, fixed-timestep, codec, and adaptive transport techniques meet strict frame, audio, and multiplayer determinism budgets?
3. How do HPC parallelism, simulation V&V (`ASME V&V`), geodesy/routing, and applied OR solvers maintain numerical reproducibility at scale?
4. Which immutable-ledger, exact-arithmetic, and clinical/genomic invariants prevent irreversible financial or patient-safety failures?

## Anchor Problem Classes (Named Items Are Examples, Not Mandatory Checkboxes)
1. **Embedded, Firmware, RTOS & Edge IoT Protocols:** Bare-metal vs RTOS (FreeRTOS, Zephyr), hard vs soft real-time scheduling (RMS, EDF, priority ceiling/inheritance), Worst-Case Execution Time (WCET), hardware buses/DMA/ISR latency (SPI, I2C, UART, CAN, TSN), wireless IoT edge (BLE, Thread/Matter, LoRaWAN), power/watchdogs, **atomic A/B OTA slot selection & power-loss recovery**.
2. **Robotics, Autonomous & Cyber-Physical Systems:** Perception-planning-control loops, ROS2/DDS middleware, state estimation & sensor fusion (Kalman/EKF/UKF, particle filters), SLAM, motion planning (`RRT*`, trajectory optimization), sim-to-real transfer, Control Barrier Functions & runtime actuation safety envelopes; aerospace/automotive/Industrial Control Systems software constraints.
3. **Graphics, Game Engines & Real-Time Simulation:** Rasterization, ray/path tracing, PBR, shaders, Vulkan/Metal/DX12/WebGPU; Data-Oriented Design & ECS; fixed-timestep deterministic physics; multiplayer netcode (prediction, lag compensation, lockstep, rollback); XR spatial latency budgets.
4. **Multimedia, Codecs, Practical DSP & Real-Time Streaming:** Practical DSP (FIR/IIR, STFT/wavelets, resampling, SDR), video/audio codec architecture (`H.264`/`HEVC`/`AV1`/`VVC`, Opus, hardware encode/decode), adaptive streaming (`CMAF`/`HLS`/`DASH` + ABR control), WebRTC SFU/SVC media pipelines & Media over QUIC (`MoQ`).
5. **Scientific Computing, HPC & Simulation V&V:** MPI, OpenMP, GPU cluster parallelism, parallel I/O & load balancing; cross-architecture numerical reproducibility; PDE/FEM/FVM/Monte Carlo software engineering; digital twins & `ASME V&V 10/20/40` (existence/scope; ground in open V&V literature).
6. **Geospatial, Routing & Applied Operations Research:** Geodesy, CRS/datum & antimeridian traps, discrete global grids (`H3`, `S2`), `GeoParquet 2.0`/spatial indexing, road & transit routing (Contraction Hierarchies, OSRM/Valhalla, RAPTOR), applied OR systems (VRP, scheduling, bin-packing, column generation, HiGHS/OR-Tools).
7. **Financial Ledgers, Payments & Ultra-Low-Latency Systems:** Double-entry immutable accounting & reconciliation, exact decimal/minor-unit arithmetic, idempotent payment & clearing state machines, ultra-low-latency market engineering (kernel bypass, mechanical sympathy).
8. **Biomedical & Bioinformatics Systems Engineering:** Clinical interoperability (`HL7`/`FHIR`), medical-device software risk (`ISO 14971` existence/scope; FDA open software guidance), genomic/bioinformatics data & reproducibility pipelines.

## Open Frontier & Creative Mandate
Highlight cross-pollination wins mainstream software can adopt (rollback netcode, ECS cache locality, double-entry ledger invariants, WCET determinism, simulation V&V). Split or expand dossiers freely within budget.

## Out-of-Scope (Cross-Link Instead)
- Pure math (numerical analysis, LP/MILP, signal/control theory) → **Vol 01**
- Silicon RTL/EDA, RF physical-layer physics & materials → **Vol 02**
- Functional safety standards (`DO-178C`, `ISO 26262`, `IEC 62304`) → **Vol 03**
- Compiler/LSP/package-manager tooling → **Vol 04 / Vol 06**
- SaaS subscription/entitlement billing & generic file upload pipelines → **Vol 10**
- Cryptographic Secure Boot trust, rollback protection & Industrial Control Systems cyber (`IEC 62443`) → **Vol 12**
- VLA policy training, edge ML runtimes & voice-agent turn-taking UX → **Vol 13 / Vol 14**
- Mobile consumer app lifecycles & 2D InfoVis → **Vol 15**

## Authoritative Ecosystems (Non-Exhaustive Leads)
IEEE RTSS / ICRA / IROS / SIGGRAPH / SC · FreeRTOS / Zephyr / ROS2 / Vulkan / WebGPU / HL7 FHIR / IETF MoQ specs · FDA Software Guidance · *Physically Based Rendering* (PBRT open online) · *Game Programming Patterns*.

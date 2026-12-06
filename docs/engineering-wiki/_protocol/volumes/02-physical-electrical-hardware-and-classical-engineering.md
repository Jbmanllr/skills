# Volume 02 Charter — Physical, Electrical, Hardware & Classical Engineering Sciences

- **Target Directory:** `02-physical-electrical-hardware-and-classical-engineering/`
- **Domain Mission:** Establish the durable physical, mechanical, materials, thermal/process, electrical/RF, digital-silicon, manufacturing, and environmental engineering sciences — both in their own right and as physical boundary conditions for computing.

## Core Questions
1. Which physical failure mechanisms (fatigue, fracture, degradation, thermal runaway, metastability) govern structural, electrical, and silicon design margins?
2. How do safe-life, fail-safe, and damage-tolerant design philosophies trade weight, cost, inspectability, and catastrophic risk?
3. How do physical transport, electromagnetic, power, and RTL/timing limits bound real computing and communications hardware?
4. How do DFX, tolerance stack-up, metrology uncertainty, and cradle-to-grave Life Cycle Assessment govern engineering trade-offs?

## Anchor Problem Classes (Named Items Are Examples, Not Mandatory Checkboxes)
1. **Solid, Structural Mechanics & Damage-Tolerant Failure Science:** Statics, dynamics, stress–strain, vibration/damping, fatigue (`S-N`/Miner), fracture mechanics, tolerances & safety factors; safe-life vs fail-safe vs damage-tolerant design.
2. **Materials Science & Degradation Mechanics:** Structure–properties–processing–performance links, phase behavior, corrosion, wear, thermal/radiation aging, semiconductor material limits, multi-objective Ashby selection.
3. **Thermodynamics, Fluid Mechanics, Heat/Mass Transfer & Process Engineering:** Conservation laws, exergy & physical computing limits (Landauer, thermal envelopes), dimensional analysis (Buckingham π), transport phenomena, reaction/unit operations, electronics/datacenter cooling physics.
4. **Electrical, Analog/Mixed-Signal, EMC/EMI, RF PHY & Power Systems:** Circuit & signal integrity, ADC/DAC noise floors, shielding & EMC/EMI compliance, RF link budgets & physical-layer modulation (OFDM/MIMO, optical/WDM, cellular/Wi-Fi/satellite PHY), power electronics, batteries/BMS & grid stability.
5. **Digital Silicon Design, RTL/HDL, EDA & Hardware Verification:** Synchronous/asynchronous logic & metastability, RTL/HDL & HLS (SystemVerilog, Chisel, MLIR `CIRCT`), synthesis, static timing analysis (STA), clock-domain crossing (CDC), formal equivalence/UVM/Verilator, DFT, PCB SI/PI, chiplets (`UCIe`).
6. **Manufacturing, DFX, Metrology & Industrial Operations:** Design for Manufacturability/Assembly/Test/Service (DFX), GD&T & tolerance stack-up (worst-case vs RSS), metrology uncertainty (`GUM`), supply-chain bullwhip & discrete-event simulation.
7. **Environmental Engineering & Lifecycle Sustainability:** Cradle-to-grave Life Cycle Assessment (`ISO 14040/14044` — existence/scope; verify methods via open guides), embodied vs operational carbon/water footprints, circularity, environmental fate/transport & Jevons paradox.

## Open Frontier & Creative Mandate
Clarify which physical engineering laws transfer cleanly to software vs which analogies mislead (wear-out vs logic faults, thermal/power walls in AI datacenters, open silicon/chiplets). Split or expand dossiers freely within budget.

## Out-of-Scope (Cross-Link Instead)
- Pure differential equations, numerical analysis & control math → **Vol 01**
- Systems engineering lifecycle, RAMS, STPA safety & Lean flow → **Vol 03**
- CPU/GPU ISA microarchitecture, OS kernels & L2–L7 networking → **Vol 05**
- Cloud FinOps & software energy efficiency → **Vol 09**
- Embedded firmware/RTOS, robotics & Industrial Control Systems software → **Vol 16**

## Authoritative Ecosystems (Non-Exhaustive Leads)
ABET / NCEES / NSPE engineering bodies · SEBoK Part 6 · JCGM GUM metrology (open PDF) · IEEE Solid-State / Power / EDA (DAC/ICCAD) · NASA NTRS · ASME / ASHRAE.

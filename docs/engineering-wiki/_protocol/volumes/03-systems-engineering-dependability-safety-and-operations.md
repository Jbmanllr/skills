# Volume 03 Charter — Systems Engineering, Dependability, Safety & Operations Science

- **Target Directory:** `03-systems-engineering-dependability-safety-and-operations/`
- **Domain Mission:** Establish the interdisciplinary science of architecting, assuring, integrating, and safely evolving complex socio-technical and engineered systems across their lifecycle.

## Core Questions
1. How do systems engineering lifecycles, interface contracts, and trade studies manage integration risk across multi-disciplinary boundaries?
2. Why do component-reliability models (MTBF, FTA) miss emergent systems-level accidents, and how do STAMP/STPA and Safety-II fill the gap?
3. How do queueing/batch flow physics, statistical process control, and human-automation teaming govern quality and operational drift?
4. What technical qualification, risk, sustainment, and disposal evidence is required to accept external or COTS subsystems safely?

## Anchor Problem Classes (Named Items Are Examples, Not Mandatory Checkboxes)
*(Note: Paywalled ISO/IEC/DO standards are cited for existence/scope only; ground technical claims in open primary sources such as NASA handbooks, SEBoK, and peer-reviewed safety papers.)*
1. **Systems Engineering Lifecycle, Architecture & MBSE:** `ISO/IEC/IEEE 15288:2023`, SEBoK, INCOSE Handbook v5, NASA `SP-2016-6105`; ConOps, V-model/spiral/incremental lifecycles, MBSE/SysML, Interface Control Documents (ICDs), trade studies/MCDA, IV&V & assurance cases (`ISO 15026`, GSN).
2. **Formal Dependability & RAMS Engineering:** Avižienis–Laprie dependability taxonomy (fault–error–failure chains), reliability block diagrams, redundancy & voting (TMR, k-out-of-n), Weibull modeling, bathtub-curve caveats, MTBF/MTTF/MTTR misconceptions & graceful degradation.
3. **Safety-Critical & Systems Safety Engineering:** FTA, FMEA/FMECA, HAZOP, STAMP/STPA (Leveson), Bow-Tie; functional safety regimes (`IEC 61508`, `ISO 26262`, `DO-178C`, `IEC 62304`, `EN 50128`), SIL/ASIL/DAL assurance, fail-safe vs fail-operational architectures.
4. **Systems of Systems (SoS) & Complex Systems Science:** `ISO/IEC/IEEE 21839–21841`, Maier's SoS taxonomy (operational & managerial independence), emergence, cybernetics (Ashby's Law of Requisite Variety), System Dynamics & adaptive feedback.
5. **Quality Engineering, Industrial DoE, Lean & Flow Physics:** Shewhart/Deming Statistical Process Control (SPC), common vs special cause variation, industrial Design of Experiments (DoE) & Taguchi robust design, Lean/TPS, Theory of Constraints, Reinertsen flow physics (queues, batch size, WIP limits).
6. **Accident Science & Human Systems Integration (HSI):** Reason Swiss Cheese, Rasmussen drift into failure, Perrow Normal Accidents vs HRO, Hollnagel Safety-I vs Safety-II & FRAM, Cook *How Complex Systems Fail*, Bainbridge's ironies of automation & human-automation teaming, limits of 5 Whys.
7. **Technical Risk, Supplier Qualification Evidence, Sustainment & Disposal:** Quantitative technical risk (`ISO 16085`, `ISO 31000`), COTS/supplier technical qualification & readiness evidence, obsolescence (DMSMS), lifecycle sustainment & safe decommissioning.

## Open Frontier & Creative Mandate
Investigate loss-driven systems engineering, safety–security co-engineering, and applying STPA/Safety-II to autonomous AI and hyperscale software. Split or expand dossiers freely within budget.

## Out-of-Scope (Cross-Link Instead)
- Physical mechanics, materials, thermodynamics & silicon design → **Vol 02**
- Software lifecycle (`ISO 12207`) & software testing → **Vol 07**
- Production SRE, Incident Command System execution & cloud DR → **Vol 09**
- Adversarial security, threat modeling & cyber standards → **Vol 12**
- Financial Cost of Delay prioritization, commercial vendor governance & Westrum culture → **Vol 17**

## Authoritative Ecosystems (Non-Exhaustive Leads)
SEBoK (`sebokwiki.org`) · NASA NTRS (`SP-2016-6105`) · Leveson STPA Handbook (open PDF) · NIST/SEMATECH e-Handbook · Safety Science / IEEE Reliability.

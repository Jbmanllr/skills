# Volume 12 Charter — Security, Cryptography, Privacy & Anti-Abuse

- **Target Directory:** `12-security-cryptography-privacy-and-anti-abuse/`
- **Domain Mission:** Establish adversarial-first engineering principles across threat modeling, applied & post-quantum cryptography, web/API/systems/firmware/cloud security, supply-chain integrity, privacy & Compliance-as-Code, Trust & Safety, and AI/agentic security.

## Core Questions
1. How do threat modeling, least privilege, capability confinement, and TCB minimization reduce real attack surface rather than adding compliance theater?
2. Which cryptographic constructions, protocol handshakes, and post-quantum migrations prevent implementation misuse and downgrade attacks?
3. How do memory-safety mitigations, firmware/TEE attestation, cloud IAM boundaries, and supply-chain provenance defeat modern compromise chains?
4. Why do static filters fail against automated abuse, privacy re-identification, and indirect prompt injection, and what architectural defenses hold?

## Anchor Problem Classes (Named Items Are Examples, Not Mandatory Checkboxes)
1. **Security Architecture & Threat Modeling:** CIA/Parkerian Hexad, Saltzer & Schroeder principles, threat modeling (STRIDE, PASTA, Attack Trees, LINDDUN), defense in depth, least privilege, Zero Trust (`NIST SP 800-207`), capability/ocap security, TCB minimization & `ISO 15408` (existence/scope).
2. **Applied Cryptography & Post-Quantum Transition:** AEAD (AES-GCM, ChaCha20-Poly1305, nonce-misuse resistance), ECC/Ed25519 vs RSA pitfalls, hashes/MACs/KDFs (BLAKE3, HKDF, Argon2id), cryptographic KMS/HSM & key-rotation policy, PKI/CT, protocols (`TLS 1.3`, `RFC 10024` hybrid PQ TLS, `IETF MLS` RFC 9420, Noise/Signal), `NIST PQC` (ML-KEM, ML-DSA, SLH-DSA, HQC), ZKP/MPC/FHE, constant-time engineering.
3. **Application, Web & API Security:** OWASP Top 10/ASVS, browser security (SOP, CORS, CSP, `W3C DBSC` cookie binding, SameSite), injection/XSS/CSRF/SSRF/deserialization/TOCTOU, AuthN/AuthZ (`OAuth 2.1`, `DPoP` RFC 9449, OIDC, Passkeys/WebAuthn, RBAC/ABAC/ReBAC/Zanzibar, policy engines OPA/Cedar), API security.
4. **Systems, Memory, Firmware & Hardware Security:** Memory corruption classes & mitigations (ASLR, CFI, PAC, MTE, CHERI, empirical case for memory-safe languages), Secure Boot cryptographic trust, rollback protection & TPM 2.0 measured boot, CPU-GPU Confidential Computing attestation (TDX, SEV-SNP, Arm CCA, GPU TEEs), microarchitectural & physical side-channels (Spectre, Rowhammer, EM/fault injection).
5. **Cloud IAM, Workload Identity & Industrial Control Systems Cyber:** Cloud IAM least privilege & escalation paths, IMDS/SSRF, Kubernetes RBAC/network policies, workload identity (`SPIFFE`/`SPIRE`), multi-account boundaries; Industrial Control Systems (OT/ICS, `IEC 62443`) & automotive cybersecurity (`ISO/SAE 21434`).
6. **Software Supply-Chain Security & DevSecOps:** SBOM (SPDX, CycloneDX), `SLSA` provenance, Sigstore, reproducible builds, registry/maintainer attacks (dependency confusion, XZ-class backdoors), secret scanning, SAST/DAST/SCA triage (CVE, CVSS limits, `EPSS`, `CISA KEV`, VEX), coordinated disclosure, IR & forensics.
7. **Privacy Engineering & Compliance-as-Code:** Privacy by Design, re-identification attacks, Differential Privacy (epsilon-delta & composition), PETs; Compliance-as-Code (`NIST OSCAL`, continuous audit evidence) across GDPR, HIPAA, SOC 2, `ISO 27001`, PCI-DSS, `NIST SSDF`, `EU CRA`.
8. **Trust & Safety, Anti-Abuse & AI/Agentic Security:** Bot/scraper defense (`JA4`, `Privacy Pass` RFC 9576), ATO/payment fraud graphs & Sybil/spam defense, `C2PA` cryptographic provenance; OWASP LLM/Agentic Top 10, direct/indirect prompt injection, poisoning, tool/MCP/skill privilege escalation, capability-confined dual-LLM/CaMeL architectures & sandboxed dynamic gates.

## Open Frontier & Creative Mandate
Separate genuine exploitability from security theater (CVSS vs EPSS/KEV, why regex filters fail indirect prompt injection, GPU-TEE attestation overhead, post-quantum migration realities). Split or expand dossiers freely within budget.

## Out-of-Scope (Cross-Link Instead)
- Functional safety & formal dependability (STPA, RAMS, `IEC 61508`) → **Vol 03**
- OS virtualization/container/kernel mechanics → **Vol 05**
- Rate-limiting algorithms & operational zero-downtime secret rollout → **Vol 09**
- Enterprise B2B SSO/SCIM provisioning workflows → **Vol 10**
- AI alignment, mechanistic interpretability & AI risk/quality standards → **Vol 14**
- Embedded firmware A/B OTA slot selection & power-loss recovery → **Vol 16**

## Authoritative Ecosystems (Non-Exhaustive Leads)
USENIX Security / IEEE S&P / ACM CCS / NDSS · NIST CSRC (SP 800-series, FIPS 203–205, OSCAL) · OWASP ASVS / Agentic Top 10 · IETF RFCs · SLSA / Sigstore / SPIFFE · CISA KEV / FIRST EPSS · Dwork & Roth (open PDF).

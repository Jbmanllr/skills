# Playbook: Primary-Source Verification, Evidence Cards & Source Atlas

- **Trigger:** Read before inspecting sources, writing `_meta/evidence/<ID>.md`, or proposing `SOURCE-ATLAS.tsv` rows.

---

## 1. Primary-Source Priority Ladder
Follow every substantive claim back to its owning source:
- **Tier A — Normative & Formal:** Mathematical proofs, official standards & living specs (ISO, IEC, IEEE, IETF RFC, W3C/WHATWG, NIST, POSIX, ASME, OWASP, Unicode, NASA).
  - *Paywalled Standards Rule:* Paywalled ISO/IEC/IEEE/DO standards may be cited for **existence and scope only** unless an open primary draft, official summary, or public normative mirror is inspected in-session; never cite paywalled clause details from memory.
- **Tier B — Archival & Canonical:** Peer-reviewed conferences/journals (ACM/IEEE Trans., ICSE, FSE, OOPSLA, PLDI, POPL, SOSP, OSDI, NSDI, SIGMOD, VLDB, SIGCOMM, CCS, IEEE S&P, USENIX Security, CHI, NeurIPS, ICML, ICLR, EMNLP, ACL, Nature/Science) and canonical engineering monographs/handbooks (SWEBOK v4, SEBoK, INCOSE).
- **Tier C — Authoritative Code & Operations:** Official language/runtime specs, pinned open-source repositories (release tag or commit SHA + verification date), and first-party engineering postmortems/RFCs.
- **Tier D — Qualified Preprints & Industry Reports:** arXiv preprints and vendor empirical studies — always labeled explicitly as preprint/industry, never promoted to peer-reviewed universal law.
- **Disallowed as Sole Evidence:** Secondary blogs, SEO tutorials, aggregator summaries, or pretraining memory.

---

## 2. Clean Separation: Source Tags vs. Inline Claim Qualifiers
- **Inline in Dossier Prose:** Use `[S#]` ONLY, plus claim-level qualifiers where needed: `[Contested]`, `[Folklore/Debunked]`, `[Heuristic/Consensus]` (preconditions & breakdown regimes required), or `[Unverified]` (claim cannot be backed by an inspected primary source).
- **In Evidence Cards & Section 9 ONLY — Provenance Class:**
  `[Formal/Math]` (state exact model assumptions) · `[Standard/Spec]` · `[Empirical: Peer-Reviewed]` / `[Empirical: Preprint]` / `[Empirical: Industry]` (state study design, `n`, population, effect/CI, replication caveats) · `[Source/Runtime]` · `[Canonical Monograph]`.
- **In Evidence Cards & Section 9 ONLY — Inspection Depth:**
  - `[Full-Text]` — Complete primary text opened and read in-session (requires `Locator` + `Verbatim Quote`).
  - `[Partial-Text: <sections read>]` — Only specific sections/pages/excerpts retrieved due to tool truncation or length (requires `Locator` + `Verbatim Quote` from the passage actually read).
  - `[Abstract-Only]` — Only title/abstract/metadata retrieved; never cite uninspected body statistics.
  - `[Not-Retrieved]` — Paywalled, physical monograph, or unreachable in-session; cite for existence/scope only, never invent clause text, page numbers, or numbers.

---

## 3. Single-Document Evidence Card Format (`_meta/evidence/<ID>.md`)
Write each card **immediately after inspecting that source** (never batch all cards at the end of a full context window). Cache downloaded raw texts/PDF extracts under `_meta/cache/<ID>/` when helpful.

```markdown
### [S<N>] <Author/Org Year — Short Title>
- **Identifier / URL:** <Verified URL, DOI, arXiv ID, RFC/ISO ID, or Git repo + tag/SHA>
- **Provenance:** `<Provenance Class>` | **Inspection Depth:** `<Depth Tag>`
- **Locator:** <Exact section, table, page, RFC clause, or file:line — required for Full-Text/Partial-Text>
- **Verbatim Quote:** "<Short exact passage proving the load-bearing claim — required for Full-Text/Partial-Text>"
- **Grounded Extracts:**
  - <Atomic fact, assumption, denominator `n`, CI, or normative rule>
  - <Scope limit, caveat, or threat to validity stated by the source>
```

---

## 4. Source Atlas Contribution Rules
In `_meta/units/<ID>.json`, add `new_atlas_rows` ONLY for genuinely reusable primary hubs, open-access PDF archives, standards specs, or pinned reference repos (zero is fine). Record per-URL failures (`paywalled`, `transient_error`, `blocked_spam`) with exact URL, retrieval route, and system date — never block an entire publisher host over a single paywalled URL.

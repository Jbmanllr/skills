# Playbook: Conflict Resolution, Dissent & Folklore Auditing

- **Trigger:** Read when primary sources contradict each other, when empirical evidence challenges mainstream folklore, or when two wiki volumes conflict.

---

## 1. Resolving Contradictions Between Primary Sources
1. **Check Scope & Assumptions First:** Apparent contradictions often dissolve once model assumptions, populations, hardware generations, or versions are exposed. State the exact regime under which each source holds.
2. **Apply the Authority Ladder:**
   - Live inspected spec, proof, or pinned source code (`Tier A/C [Full-Text]`) overrides stale notes or secondary summaries.
   - Replicated peer-reviewed experiments and meta-analyses outweigh single un-replicated case studies or vendor whitepapers.
   - Never silently discard dissenting primary evidence to manufacture consensus.
3. **Preserve Genuine Disagreement (`[Contested]`):** When credible primary evidence conflicts under comparable conditions, document both positions with their strongest primary citations, `n`, and validity threats in Section 7.

---

## 2. Auditing Engineering Folklore (`[Folklore/Debunked]`)
When evaluating a widely repeated industry slogan ("10x engineer", "100x production bug cost curve", "7±2 working memory", "100% test coverage prevents bugs"):
1. Trace the claim back to its **originating primary paper or book** (not a secondary write-up).
2. Compare the popular slogan against the original study's sample size, methodology, date, and subsequent replications.
3. State whether the popular form is confirmed, narrowed by strict preconditions, or refuted/unsubstantiated, citing both origin and audit/replication.

---

## 3. Resolving Cross-Volume Conflicts (Durable Dispute Route)
- Every concept has ONE canonical owner in `_meta/CROSS-LINKS.tsv`.
- If a researcher or auditor finds primary evidence contradicting a claim owned by another dossier:
  1. Do **NOT** edit the other dossier directly (outside your write scope) and do **NOT** silently publish a contradicting claim in your own dossier.
  2. Record the conflict in your durable unit file's `cross_volume_conflicts` array (`{ "owner_id", "claim_summary", "source_a", "source_b" }`).
  3. Tier 0 records it in `_meta/DISPUTES.tsv`, transitions the owning dossier to `stale`, assigns a fresh researcher to reconcile the single owner, re-audits it independently, and logs the resolution in `_meta/LOG.md`.

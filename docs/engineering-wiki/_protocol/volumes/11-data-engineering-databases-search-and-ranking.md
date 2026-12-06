# Volume 11 Charter — Data Engineering, Databases, Search & Ranking

- **Target Directory:** `11-data-engineering-databases-search-and-ranking/`
- **Domain Mission:** Establish the theoretical and operational foundations of storing, isolating, tuning, migrating, streaming, governing, indexing, searching, and ranking structured, analytical, vector, and multimodal data at scale.

## Core Questions
1. How do relational algebra, cost-based query optimization, indexing, and MVCC/SSI isolation govern correctness and query performance?
2. Which lock-safe online DDL, chunked backfill, connection-pooling, and vacuum patterns prevent OLTP migration outages?
3. How do B+ trees, LSM-trees, columnar vectorized engines, lakehouse formats, and incremental view maintenance trade read, update, and memory amplification?
4. How do lexical, filtered-ANN vector, knowledge-graph, and multi-stage recommender/ranking systems handle selectivity cliffs and feedback loops?

## Anchor Problem Classes (Named Items Are Examples, Not Mandatory Checkboxes)
1. **Relational Theory & Query Engine Internals:** Codd's relational model & algebra, normalization (`1NF–5NF`) vs intentional denormalization; cost-based query optimization (System R, Volcano/Cascades), join algorithms, indexing (B+ tree, GiST, GIN, BRIN, bitmap), buffer pools, WAL & ARIES recovery.
2. **Concurrency Control & SQL Isolation Levels:** Locking (`2PL`/`S2PL`), MVCC, OCC, Serializable Snapshot Isolation (SSI); ANSI SQL anomalies vs Adya's formalization & Hermitage (lost update, write skew, read-only anomaly); distributed SQL isolation semantics.
3. **Online OLTP Schema Evolution, Query Tuning & Connection Hygiene:** Lock-safe online DDL (`lock_timeout` retry loops, `CONCURRENTLY`, `NOT VALID`, shadow-table `gh-ost` patterns), replication-lag-throttled chunked backfills, `N/N-1` deploy compatibility; `EXPLAIN ANALYZE` tuning, connection pooling, vacuum/bloat & ORM N+1 traps.
4. **Storage Engines & Modern Database Paradigms:** B+ trees vs LSM-trees & compaction (RUM conjecture), OLTP row vs OLAP columnar/vectorized engines (DuckDB, Velox, ClickHouse), distributed SQL/NewSQL (Spanner, CockroachDB, FoundationDB), branchable/zero-copy DBs (Neon), KV/document/graph/time-series/embedded DBs.
5. **Streaming, Batch, Lakehouse & Incremental View Maintenance:** Dataflow model (event vs processing time, watermarks, windows, late data), log brokers (Kafka/Pulsar), CDC, open columnar/table formats (Arrow, Parquet, `Iceberg v3`, Delta, multimodal `Lance`/Vortex), Incremental View Maintenance (`DBSP`/Differential Dataflow), ETL vs ELT.
6. **Data Modeling, Contracts & Governance:** Analytical modeling (Kimball, Inmon, Data Vault, OBT), schema registries & compatibility evolution, data contracts, end-to-end lineage, `ISO/IEC 25012` (existence/scope) data quality dimensions & automated data observability.
7. **Information Retrieval, Vector Search & Graph Databases:** Inverted indexes, lexical ranking (TF-IDF, BM25), dense/sparse/late-interaction & filtered-ANN vector search (`HNSW`, `DiskANN`, `RaBitQ`, hybrid RRF), IR evaluation (NDCG, MRR, Recall@k), Lucene internals, RDF/SPARQL & property-graph query engines.
8. **Recommender Systems, Large-Scale Ranking & Marketplace Retrieval:** Multi-stage candidate generation & ranking (two-tower, DLRM, generative recommendation), position/feedback-loop bias, contextual bandits & off-policy evaluation, real-time feature serving & auction/pacing mechanics.

## Open Frontier & Creative Mandate
Connect deep DB/IR internals directly to operational failures (DDL lock-queue outages, MVCC bloat, filtered-ANN selectivity cliffs, IVM vs batch staleness, RecSys feedback loops). Split or expand dossiers freely within budget.

## Out-of-Scope (Cross-Link Instead)
- Formal knowledge-representation ontology theory → **Vol 00**
- Disk/NVMe physics & POSIX filesystem `fsync` → **Vol 05**
- Distributed consensus, CAP/FLP & generic caching → **Vol 08**
- Multi-tenant RLS app patterns & product A/B platforms → **Vol 10**
- LLM RAG prompting, chunking & agent memory → **Vol 14**
- Geospatial CRS/geodesy & road/transit routing algorithms → **Vol 16**

## Authoritative Ecosystems (Non-Exhaustive Leads)
ACM SIGMOD / VLDB / CIDR / SIGIR / RecSys · CMU 15-445 / 15-721 open materials · *Readings in Database Systems* · Kleppmann `hermitage` · PostgreSQL / DuckDB / Apache Arrow & Iceberg specs · Manning et al. *IIR* (open PDF).

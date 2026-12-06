# Volume 05 Charter — Computer Architecture, OS, Networking & Wire Protocols

- **Target Directory:** `05-architecture-os-networking-and-wire-protocols/`
- **Domain Mission:** Expose how silicon, accelerators, operating systems, isolation boundaries, hardware concurrency, networks, storage devices, and binary wire formats behave mechanically — grounding low-level performance, durability, and systems debugging.

## Core Questions
1. How do CPU caches, NUMA, hardware memory consistency, and GPU/cluster interconnects dominate real throughput and tail latency?
2. Which kernel scheduling, virtual memory, async I/O, and container/microVM isolation invariants fail silently under load?
3. How do congestion control, routing security, real-time transports, and storage/filesystem crash semantics govern reliability across failure boundaries?
4. What performance, schema-evolution, and parsing-safety trade-offs separate binary wire serialization formats and ABIs?

## Anchor Problem Classes (Named Items Are Examples, Not Mandatory Checkboxes)
1. **CPU Microarchitecture & Hardware Memory Models:** ISAs (x86-64, ARM64, RISC-V), pipelining, OoO/speculation, SIMD; caches, TLB, MESI/MOESI coherence, NUMA, false sharing, `CXL` memory pooling; hardware memory consistency (SC, TSO, ARM relaxed).
2. **Accelerators, GPUs & Collective Cluster Fabrics:** GPU microarchitecture (SIMT, warps, coalescing, occupancy, tensor cores), TPUs/NPUs/FPGAs, Roofline model, interconnects & AI fabrics (PCIe, NVLink, RDMA/InfiniBand, `Ultra Ethernet`, `UALink`).
3. **Operating Systems, Kernels, I/O & Single-Node Profiling:** Kernel designs, processes/threads/fibers, CPU scheduling (CFS, EEVDF, `sched_ext`), virtual memory/paging, syscalls/IPC, POSIX shell/signal hygiene, high-perf I/O (`epoll`/`kqueue`/`io_uring`, zero-copy, DPDK), eBPF & single-node OS/CPU profiling (USE, flame graphs, off-CPU).
4. **Virtualization, Containers & Runtime Isolation:** VT-x/AMD-V, KVM, microVMs (Firecracker), Linux containers (namespaces, cgroups v2, seccomp, OverlayFS), gVisor/Kata, host WASI sandboxing, live-update VM preservation.
5. **Hardware Concurrency, Atomics & OS Synchronization:** Mutexes, spinlocks, futexes, lock-free/wait-free atomics, CAS/LL-SC, ABA, RCU, hazard pointers, epoch reclamation, work-stealing OS executors, deadlocks & priority inversion.
6. **Networking, Transport Engineering & Real-Time Transports:** L2–L7 stack, BGP/Anycast & `RPKI ASPA`, TCP congestion control (`CUBIC`, `BBRv3`, `L4S`/ECN, bufferbloat), `QUIC`/HTTP/3, `MASQUE`, **real-time client transports (WebSocket, SSE)**, DNS/DNSSEC, L4/L7 load balancing (Maglev, DSR), SDN/P4 & wireless/telecom link-layer constraints (5G NR, Wi-Fi 7, LEO/NTN).
7. **Storage Hardware, NVMe & Filesystem Crash Consistency:** HDD vs SSD/NVMe internals (FTL, write amplification, trim, power-loss protection), RAID/erasure coding; POSIX filesystems (ext4, XFS, ZFS, Btrfs, APFS), page cache, `fsync`/rename durability traps, block vs file vs object storage.
8. **Binary Wire Formats, Serialization & ABI Engineering:** TLV vs zero-copy vs self-describing serialization (Protobuf, CBOR `RFC 8949`, FlatBuffers, Cap'n Proto, ASN.1/DER canonical traps), SIMD parsing; ELF/Mach-O/PE, ABIs, linking, FFI safety, DWARF & binary instrumentation/RE.

## Open Frontier & Creative Mandate
Hunt low-level mechanical truths that break high-level abstractions (`fsyncgate`, silent data corruption, `io_uring` trade-offs, serialization malleability, `Ultra Ethernet` vs RoCEv2, `sched_ext`). Split or expand dossiers freely within budget.

## Out-of-Scope (Cross-Link Instead)
- RTL/HDL silicon design, EDA & RF physical-layer physics → **Vol 02**
- Language-level memory models, GC, STM & concurrency semantics → **Vol 04**
- API contract evolution & HTTP application semantics → **Vol 06**
- Distributed consensus, fleet observability & capacity planning → **Vol 08 / Vol 09**
- Database B+/LSM storage engines → **Vol 11**
- Exploit mitigations, TLS cryptography & TEE threat models → **Vol 12**
- Media codecs, ABR streaming & WebRTC SFU/SVC pipelines → **Vol 16**

## Authoritative Ecosystems (Non-Exhaustive Leads)
USENIX OSDI / NSDI / FAST / ATC · ACM SOSP / SIGCOMM / ASPLOS / ISCA · IETF RFC Editor · `docs.kernel.org` · OSTEP (open PDF) · Intel/ARM/RISC-V & Ultra Ethernet specs.

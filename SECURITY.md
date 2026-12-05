# Security Policy

## Scope

`Jbmanllr/skills` distributes Agent Skills (`skills/`) and `@jbmanllr/skill-doctor` (`tools/skill-doctor/`), a deterministic **Gate 0** static linter and catalog health auditor (zero LLM calls, zero default network egress).

### What Gate 0 covers
- Full file-content and **filename** Unicode defenses: all 9 Trojan Source Bidi controls (zero keyword exemptions), directional marks, Tag Block smuggling (`U+E0000–U+E007F`, exempting only the 3 exact RGI subdivision flags), selector-aware Variation Selector steganography, zero-width invisibles (including Sneaky Bits `U+2062`/`U+2064` and mid-file `U+FEFF`) in code/YAML/filenames, and line-1 mixed-script homoglyphs — reporting multiple distinct-line matches per file (capped at 20 per check).
- Magic-bytes-first binary and image inspection: executables and bytecode (ELF, Mach-O, PE, WASM, PEP 552 `.pyc` & `__pycache__/`, Python pickle v2–v5), archives, PDF, OLE (`D0 CF 11 E0`), active SVG constructs, and **fail-closed PNG/JPEG/GIF structural validation** (PNG `IHDR`/`IEND` + `tEXt`/`iTXt`/bounded-inflate `zTXt` + post-`IEND` polyglots; JPEG `SOI`/`SOS`/`EOI` + `COM` + post-`EOI`; GIF screen descriptor/sub-blocks/`0x3B` trailer + comments + post-trailer; malformed or truncated raster streams fail closed and still undergo downstream text scanning).
- Coercive router-steering directives, remote download-and-execute pipes, dynamic loader injection, oversight-bypass flags, hidden imperative HTML comments, and cross-service credential exfiltration heuristics across `SKILL.md`, `references/`, and `scripts/`.
- Fail-closed whole-payload integrity (`spec/file-integrity`): blocking errors on symlinks (including broken `SKILL.md` symlinks), special files, nested `.git` or `node_modules` directories inside a skill, files `> 2 MiB`, invalid UTF-8 or NUL bytes, and unreadable files or subdirectories.
- Forensic and baseline safeguards: `autofix: "never"` on 100% of `security/*` rules; `--allow-security-baseline` guards **both `security/*` and `spec/file-integrity`** and requires exact **content-hashed `subject`** matches (no broad file-level suppression).

### What Gate 0 does not cover
- OCR or pixel-level steganography inside clean passive raster images.
- Semantic prompt-injection resilience and router-optimized indirect payloads (CORSA).
- Plain destructive shell commands outside remote-pipe and oversight-bypass heuristics.
- Packed or obfuscated runtime payloads (e.g., SFS packing) and dynamic execution isolation.
- A `100/100` `skill-doctor` static score aggregates emitted diagnostics only and never certifies safety or behavioral effectiveness.
- Offline Docker Gate 1 (`--network=none`) multi-scanner execution and the planned `v0.2` Gate 3 dynamic sandbox (internal network with a controlled sink) live in sibling repository `Jbmanllr/llm-eval` *(private, `pre-release`)*.

## Reporting a Vulnerability

Please report security vulnerabilities or Gate 0 bypasses privately using GitHub Security Advisories on `Jbmanllr/skills` rather than opening a public issue. Include a minimal reproduction fixture and the expected vs. observed `skill-doctor` output.

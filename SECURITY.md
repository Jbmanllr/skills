# Security Policy

## Scope

`Jbmanllr/skills` distributes Agent Skills (`skills/`) and `@jbmanllr/skill-doctor` (`tools/skill-doctor/`), a deterministic **Gate 0** static linter and catalog health auditor (zero LLM calls, zero default network egress).

### What Gate 0 covers
- Regular-file Unicode Trojan Source Bidi controls, Tag Block smuggling, Variation Selector steganography, zero-width characters in code/YAML, and mixed-script homoglyphs (filename checks currently cover Bidi, directional marks, and mixed-script homoglyphs).
- Magic-first binary detection (ELF, Mach-O, PE, WASM, archives, PDF, Python pickle), active SVG constructs, PNG `tEXt`/`zTXt`/`iTXt` chunks (bounded inflate), and JPEG/GIF comments and trailing polyglot bytes.
- Coercive router-steering directives, remote download-and-execute pipes, dynamic loader injection, oversight-bypass flags, hidden imperative HTML comments, and cross-service credential exfiltration heuristics across `SKILL.md`, `references/`, and `scripts/`.
- Fail-closed errors on symlinks, special files, files > 2 MiB, or unreadable regular files discovered inside a skill bundle.

### Known Gate 0 limitations in `0.1.0`
- **Malformed image fail-open:** Malformed PNG chunks or truncated GIF headers currently exit image parsing without a finding while skipping UTF-8 text scanning for allow-listed images (tracked for hardening).
- **Traversal exclusions:** File discovery skips `.git` and `node_modules` subdirectories inside a skill and returns silently on unreadable subdirectories.
- **Filename & baseline scope:** Tag Block, zero-width, and variation-selector checks run on file contents only (not filenames); `--allow-security-baseline` guards `area === "security"` rules only (not `spec/file-integrity`).

### What Gate 0 does not cover
- Semantic prompt-injection resilience, plain destructive shell commands outside remote-pipe/bypass heuristics, packed/obfuscated runtime payloads, and dynamic execution isolation. Offline Docker Gate 1 (`--network=none`) and the planned `v0.2` Gate 3 dynamic sandbox (internal network with a controlled sink) live in sibling repository `Jbmanllr/llm-eval` *(private, `pre-release`)*.

## Reporting a Vulnerability

Please report security vulnerabilities or Gate 0 bypasses privately using GitHub Security Advisories on `Jbmanllr/skills` rather than opening a public issue. Include a minimal reproduction fixture and the expected vs. observed `skill-doctor` output.

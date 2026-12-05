# Security Policy

## Scope

`Jbmanllr/skills` distributes Agent Skills (`skills/`) and `@jbmanllr/skill-doctor` (`tools/skill-doctor/`), a deterministic **Gate 0** static linter and catalog health auditor (zero LLM calls, zero default network egress).

### What Gate 0 covers
- Whole-payload Unicode Trojan Source Bidi controls, Tag Block smuggling, Variation Selector steganography, zero-width characters in code/YAML, and mixed-script homoglyphs.
- Magic-first binary detection (ELF, Mach-O, PE, WASM, archives, PDF, Python pickle), active SVG constructs, PNG `tEXt`/`zTXt`/`iTXt` chunks (bounded inflate), and JPEG/GIF comments and trailing polyglot bytes.
- Coercive router-steering directives, remote download-and-execute pipes, dynamic loader injection, oversight-bypass flags, hidden imperative HTML comments, and cross-service credential exfiltration heuristics across `SKILL.md`, `references/`, and `scripts/`.
- Whole-payload regular-file coverage (fail-closed errors on symlinks, special files, files > 2 MiB, or unreadable files).

### What Gate 0 does not cover
- Semantic prompt-injection resilience and dynamic runtime execution isolation (Gate 1 `--network=none` Docker scanners and Gate 3 dynamic sandboxes live in sibling repository [Jbmanllr/llm-eval](https://github.com/Jbmanllr/llm-eval)).

## Reporting a Vulnerability

Please report security vulnerabilities or Gate 0 bypasses privately using GitHub Security Advisories on `Jbmanllr/skills` rather than opening a public issue. Include a minimal reproduction fixture and the expected vs. observed `skill-doctor` output.

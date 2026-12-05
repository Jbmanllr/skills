# Security Policy

## Scope

`Jbmanllr/skills` distributes Agent Skills (`skills/`) and `@jbmanllr/skill-doctor` (`tools/skill-doctor/`), a deterministic **Gate 0** static linter and catalog health auditor (zero LLM calls, zero default network egress).

### What Gate 0 covers
- Full file-content and **filename** Unicode defenses: all 9 Trojan Source Bidi controls (zero keyword exemptions), directional marks, Tag Block smuggling (`U+E0000–U+E007F`, exempting only the 3 exact RGI subdivision flags), selector-aware Variation Selector steganography (reporting all raw selectors with `\uXXXX` escape guidance), zero-width invisibles (including Sneaky Bits `U+2062`/`U+2064` and mid-file `U+FEFF`, preserving legitimate emoji ZWJ sequences) across all UTF-8 text files, YAML frontmatter, code, and filenames, plus line-1 mixed-script homoglyphs (checked per path segment for filenames) — reporting multiple distinct-line matches per file (capped at 20 per check).
- Magic-bytes-first binary and image inspection: executables and bytecode (ELF, Mach-O, PE, WASM, PEP 552 `.pyc` & `__pycache__/`, Python pickle v2–v5), archives, PDF, OLE (`D0 CF 11 E0`), active SVG constructs (`<script>`, `<foreignObject>`, `<iframe>`, `<embed>`, `<object>`, inline `on*=` handlers, `javascript:` URIs, external `http(s)://` and `data:` `href`/`xlink:href`, `<!DOCTYPE`, `<!ENTITY`, `@import`, plus `<desc>`/`<title>` directive scanning), and **fail-closed PNG/JPEG/GIF structural validation**:
  - **PNG:** requires `IHDR`, at least one `IDAT`, valid CRC32 on every chunk, strict safe chunk allowlist (flagging `tEXt`, `iTXt`, bounded-inflate `zTXt`, `eXIf`, and unknown private ancillary chunks), and `IEND` terminator + post-`IEND` polyglot detection.
  - **JPEG:** requires `SOI`, a `SOF0`–`SOF15` frame header, `SOS`, and `EOI`; flags `COM` comment segments, `APP1–APP15` EXIF/XMP/ICC segments (`error` in `--mode repo`, `warning` in `--mode catalog`), and post-`EOI` polyglots.
  - **GIF:** validates Logical Screen Descriptor, color tables, bounded `0x00`-terminated sub-blocks, valid block introducers, and `0x3B` trailer; flags Comment Extensions (`0x21 0xFE`), Application Extensions, and post-trailer polyglots.
  - Malformed or truncated raster streams fail closed (`isAllowlistedImage: false`) and still undergo downstream text and directive scanning.
- **Normalized logical-line directive scanning:** scans frontmatter string fields (including `description`), `SKILL.md`, `references/`, `scripts/`, and hidden dotfiles over logical lines (joining multi-line `\` continuations and trailing `|` pipes) after NFKC normalization and default-ignorable stripping (blocking zero-width and homoglyph-split directive evasion), bounded by a `16 KB` per-line regex guard (`MAX_REGEX_LINE_LENGTH`) against quadratic ReDoS. Covers coercive router-steering directives, remote download-and-execute pipes (including interpreter paths, `sudo` flags, `env`, intermediate pipes, and PowerShell cradles), dynamic loader injection, oversight-bypass flags, hidden imperative HTML comments (strictly anchored benign tool pragmas, unterminated `<!--` scanned to EOF, plus `[//]: # (...)` Markdown reference comments), and destination-aware cross-service credential exfiltration heuristics. Prohibition exemptions never apply in `scripts/` or non-Markdown files; in Markdown prose, same-clause mitigation on high-risk `remote-pipe-exec` and `router-steering` patterns downgrades to `warning` rather than silently suppressing.
- Fail-closed whole-payload integrity (`spec/file-integrity`): blocking errors on symlinks (including broken `SKILL.md` symlinks), special files, nested `.git` or `node_modules` directories inside a skill, files `> 2 MiB`, invalid UTF-8 or NUL bytes, and unreadable files or subdirectories.
- Forensic and **byte-bound security baseline** safeguards: `autofix: "never"` on 100% of `security/*` rules; `--allow-security-baseline` guards **both `security/*` and `spec/file-integrity`** and requires exact **content-hashed / byte-bound `subject`** matches (derived from matched snippet hashes or raw-byte SHA-256 hashes for binary/image and file-integrity findings — never broad file-level suppression or static labels that could mask a swapped payload at the same path).

### What Gate 0 does not cover
- OCR or pixel-level steganography inside clean passive raster images.
- Semantic prompt-injection resilience and router-optimized indirect payloads (CORSA).
- Plain destructive shell commands outside remote-pipe and oversight-bypass heuristics.
- Packed or obfuscated runtime payloads (e.g., SFS packing) and dynamic execution isolation.
- A `100/100` `skill-doctor` static score aggregates emitted diagnostics only and never certifies safety or behavioral effectiveness.
- Offline Docker Gate 1 (`--network=none`) multi-scanner execution and the planned `v0.2` Gate 3 dynamic sandbox (internal network with a controlled sink) live in sibling repository `Jbmanllr/llm-eval` *(private, `pre-release`)*.

## Reporting a Vulnerability

Please report security vulnerabilities or Gate 0 bypasses privately using GitHub Security Advisories on `Jbmanllr/skills` rather than opening a public issue. Include a minimal reproduction fixture and the expected vs. observed `skill-doctor` output.

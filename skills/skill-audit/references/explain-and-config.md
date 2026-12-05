# Explaining Rules, Outputs, and Baselines

## Inspecting Rules and Scaffolding

List all registered rules with repo/catalog severities, autofix classes, and `Jbmanllr/llm-eval` code mappings:

```bash
npx --yes @jbmanllr/skill-doctor rules list
```

Inspect one rule's runtime reason, primary source citation, `ourCall` heuristic notes, and documented false-positive traps:

```bash
npx --yes @jbmanllr/skill-doctor rules explain <rule-id>
```

Scaffold a new flat depth-1 Open 5-Key skill:

```bash
npx --yes @jbmanllr/skill-doctor init <skill-name> [--internal] [--references] [--scripts] [--assets] [--root <dir>]
```

## CLI Flags and Output Formats

| Flag | Purpose |
| --- | --- |
| `--mode <repo\|catalog>` | Operating mode (`repo` strict authoring gate by default, or read-only `catalog` inventory) |
| `--catalog` | Shorthand for `--mode catalog` |
| `--scope <full\|changed>` | Scan all skills (`full`, default) or only Git-changed skills plus catalog/config invariants (`changed`) |
| `--base <git-ref>` | Explicit Git base ref for `--scope changed` (defaults to `merge-base` against `main`/`master` or `HEAD`) |
| `--root <dir>` | Repository root directory (defaults to current working directory) |
| `--roots <dir1,dir2,...>` | Comma-separated root directories for `--mode catalog` |
| `--target <default\|copilot-cli>` | Portability profile (`copilot-cli` escalates descriptions `> 1,024` UTF-16 code units from warning to error) |
| `--context-tokens <int>` | Context window token count for catalog budget simulation (default `200000`) |
| `--format <text\|json\|sarif\|github>` | Output format on `stdout` (`text` default; `json` deterministic JSON — pass `--silent` with `npm run`; `sarif` SARIF 2.1.0 with percent-encoded checkout-relative URIs and `security-severity`; `github` `::error` / `::warning` / `::notice` annotations). All four formats include `STATIC_LIMIT_NOTICE`. |
| `--score` | Takes precedence over `--format` and prints only the `0–100` integer health score on `stdout` |
| `--verbose` | Include `info` diagnostics and remediation hints in `text` output |
| `--fix` | Apply safe in-memory-verified monotonic autofixes (forbidden in `--mode catalog`; never touches `security/*`) |
| `--unsafe` | Allow unsafe monotonic autofixes such as script `chmod +x` + `git update-index --chmod=+x` (requires `--fix`) |
| `--dry-run` | Preview autofixes without modifying disk (requires `--fix`) |
| `--baseline <file>` | Load a structured baseline JSON file to suppress known non-security findings |
| `--write-baseline <file>` | Write or merge current findings into a structured baseline JSON file |
| `--allow-security-baseline` | Explicit opt-in required before baselines can include or suppress `security/*` and `spec/file-integrity` findings |
| `-v`, `--version` | Print installed `skill-doctor` package version |
| `-h`, `--help` | Print CLI usage, flags, and exit codes |

## Structured Baselines

Capture current non-security findings into a structured baseline (`{ skill, ruleId, filePath, subject }`) so CI blocks only newly introduced issues:

```bash
npx --yes @jbmanllr/skill-doctor --write-baseline skill-doctor-baseline.json
npx --yes @jbmanllr/skill-doctor --baseline skill-doctor-baseline.json
```

Passing both `--baseline <file> --write-baseline <file>` merges preserved baseline entries with newly discovered findings rather than wiping existing suppressions — however, prior `security/*` and `spec/file-integrity` entries are dropped on rewrite unless `--allow-security-baseline` is also passed.

Security guardrails:
- Baselines never suppress `unexpected-error` crashes.
- Baselines **never suppress `security/*` or `spec/file-integrity` findings by default**; opting in requires `--allow-security-baseline` plus an exact content-hashed `subject` match (broad file-level suppression is rejected).
- The report counts stale baseline entries so resolved suppressions can be pruned.

## Repository Config & Exit Codes

- **CLI-only configuration:** `skill-doctor` reads no separate doctor config file — pass all options via CLI flags.
- **Optional `skills.sh.json`:** Place at the repository root with `paths` (and optional `groupings`) to configure `skills.sh` discovery and visual categories while keeping skills flat at depth `1` (validated by `spec/fields-and-config`).
- **Baseline JSON schema (v1):** `{ "version": 1, "entries": [{ "skill": "...", "ruleId": "...", "filePath": "...", "subject": "..." }] }` (`subject` optional on non-security rules, required content hash on `security/*` and `spec/file-integrity`).
- **POSIX exit codes:** `0` = no blocking error diagnostics; `1` = one or more error diagnostics found; `64` = CLI usage error (invalid flags or unknown rule ID); `78` = config, missing `--root`/`--roots`, invalid `--base` ref, or baseline file error.

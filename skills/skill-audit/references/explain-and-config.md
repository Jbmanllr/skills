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
npx --yes @jbmanllr/skill-doctor init <skill-name> [--internal] [--references] [--scripts] [--assets]
```

## Output Formats and Exit Codes

| Flag | Purpose |
| --- | --- |
| `--format text` | Default human-readable summary with 0–100 score and 6-area breakdown |
| `--format json` | Deterministic JSON report written strictly to `stdout` (when calling via `npm run`, pass `--silent` so npm omits its banner) |
| `--format sarif` | SARIF 2.1.0 report with `%SRCROOT%`-relative URIs and `security-severity` for Code Scanning |
| `--format github` | GitHub Actions `::error` / `::warning` annotations |
| `--score` | Single 0–100 integer score on `stdout` |
| `--target copilot-cli` | Escalates descriptions > 1,024 UTF-16 code units from warning to error |
| `--version` | Print installed `skill-doctor` package version |

POSIX exit codes:
- `0`: No blocking error diagnostics.
- `1`: One or more error diagnostics found.
- `64`: CLI usage error (invalid flag combination or unknown rule ID).
- `78`: Configuration, missing `--root`/`--roots`, invalid `--base` ref, or baseline file error.

## Structured Baselines

Capture current non-security findings into a structured baseline (`{ skill, ruleId, filePath, subject }`) so CI blocks only newly introduced issues:

```bash
npx --yes @jbmanllr/skill-doctor --write-baseline skill-doctor-baseline.json
npx --yes @jbmanllr/skill-doctor --baseline skill-doctor-baseline.json
```

Passing both `--baseline <file> --write-baseline <file>` merges preserved baseline entries with newly discovered findings rather than wiping existing suppressions.

Security guardrails:
- Baselines never suppress `unexpected-error` crashes.
- Baselines **never suppress `security/*` findings by default**; suppressing a security finding requires explicit `--allow-security-baseline` opt-in plus an exact content-hashed `subject` match.
- The report counts stale baseline entries so resolved suppressions can be pruned.

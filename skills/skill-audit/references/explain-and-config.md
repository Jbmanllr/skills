# Explaining Rules, Outputs, and Baselines

## Inspecting Rules

List all registered rules with repo/catalog severities, autofix classes, and `../llm-eval` code mappings:

```bash
npm run doctor -- rules list
```

Inspect one rule's runtime reason, primary source citation, `ourCall` heuristic notes, and documented false-positive traps:

```bash
npm run doctor -- rules explain <rule-id>
```

## Output Formats and Exit Codes

| Flag | Purpose |
| --- | --- |
| `--format text` | Default human-readable summary with 0–100 score and 6-area breakdown |
| `--format json` | Deterministic JSON report written strictly to `stdout` |
| `--format sarif` | SARIF 2.1.0 report with `%SRCROOT%`-relative URIs for Code Scanning |
| `--format github` | GitHub Actions `::error` / `::warning` annotations |
| `--score` | Single 0–100 integer score on `stdout` |
| `--target copilot-cli` | Escalates descriptions > 1,024 UTF-16 code units from warning to error |

POSIX exit codes:
- `0`: No blocking error diagnostics.
- `1`: One or more error diagnostics found.
- `64`: CLI usage error (invalid flag or unknown rule ID).
- `78`: Configuration or baseline file error.

## Structured Baselines

Capture current findings into a structured baseline (`{ skill, ruleId, filePath, subject }`) so CI blocks only newly introduced issues:

```bash
npm run doctor -- --write-baseline skill-doctor-baseline.json
npm run doctor -- --baseline skill-doctor-baseline.json
```

Baselines never suppress `unexpected-error` crashes, and the report counts stale baseline entries so resolved suppressions can be pruned.

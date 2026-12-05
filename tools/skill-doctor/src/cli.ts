#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type {
  DoctorMode,
  DoctorScope,
  DoctorTarget,
  ReportFormat,
} from "./types.ts";
import { DoctorConfigError, runDoctor } from "./engine.ts";
import {
  BaselineConfigError,
  createBaselineFromResult,
  loadBaselineFile,
} from "./baseline.ts";
import { scaffoldSkill } from "./scaffold.ts";
import { findRuleDescriptor, RULE_REGISTRY } from "./rules/registry.ts";
import { formatTextReport } from "./reporters/text.ts";
import { formatJsonReport } from "./reporters/json.ts";
import { formatSarifReport } from "./reporters/sarif.ts";
import { formatGithubReport } from "./reporters/github.ts";
import { getPackageVersion, isMainModule } from "./fs-utils.ts";

const EXIT_OK = 0;
const EXIT_FINDINGS = 1;
const EXIT_USAGE = 64;
const EXIT_CONFIG = 78;

const HELP_TEXT = `skill-doctor — deterministic, zero-LLM Agent Skills linter, scaffolder & catalog auditor

Usage:
  skill-doctor [options]
  skill-doctor init <skill-name> [--internal] [--references] [--scripts] [--assets] [--root <dir>]
  skill-doctor rules list
  skill-doctor rules explain <rule-id>

Options:
  --mode <repo|catalog>          Operating mode (default: repo)
  --catalog                      Shorthand for --mode catalog
  --scope <full|changed>         Scan all skills or only git-changed skills (default: full)
  --base <git-ref>               Git base ref for --scope changed (default: merge-base or HEAD)
  --target <default|copilot-cli> Portability target profile (default: default)
  --root <dir>                   Repository root directory (default: cwd)
  --roots <dir1,dir2,...>        Comma-separated roots for --mode catalog
  --format <text|json|sarif|github> Output format on stdout (default: text)
  --score                        Print only the 0-100 health score integer
  --verbose                      Include info diagnostics and remediation hints
  --context-tokens <int>         Context window tokens for catalog budget simulation (default: 200000)
  --baseline <file>              Structured baseline JSON file to suppress known non-security findings
  --write-baseline <file>        Write/merge current findings into a structured baseline JSON file
  --allow-security-baseline      Explicit opt-in required before baselines can suppress security/* and spec/file-integrity findings
  --fix                          Apply safe in-memory-verified monotonic autofixes (never touches security/*)
  --unsafe                       Allow unsafe monotonic autofixes (requires --fix)
  --dry-run                      Preview autofixes without modifying disk (requires --fix)
  -v, --version                  Print skill-doctor version
  -h, --help                     Show this help message

Exit codes:
  0   Clean (no blocking errors)
  1   One or more error diagnostics found
  64  CLI usage error
  78  Config, root, base ref, or baseline error
`;

export interface CliIo {
  readonly stdout: (chunk: string) => void;
  readonly stderr: (chunk: string) => void;
}

function formatRuleExplain(ruleId: string): string | null {
  const rule = findRuleDescriptor(ruleId);
  if (!rule) return null;
  const lines: string[] = [
    `${rule.id}  (${rule.area})`,
    `Title:          ${rule.title}`,
    `Summary:        ${rule.summary}`,
    `Runtime reason: ${rule.runtimeReason}`,
    `Severity:       repo=${rule.defaultSeverity.repo}, catalog=${rule.defaultSeverity.catalog}`,
    `Autofix:        ${rule.autofix}`,
    `Primary source: ${rule.source}`,
  ];
  if (rule.ourCall) {
    lines.push(`ourCall:        ${rule.ourCall}`);
  }
  if (rule.llmEvalCode.length > 0) {
    lines.push(`llm-eval codes: ${rule.llmEvalCode.join(", ")}`);
  }
  if (rule.falsePositiveTraps.length > 0) {
    lines.push("False-positive traps (must stay quiet):");
    for (const trap of rule.falsePositiveTraps) {
      lines.push(`  - ${trap}`);
    }
  }
  return lines.join("\n") + "\n";
}

function runInitSubcommand(argv: readonly string[], io: CliIo): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        internal: { type: "boolean", default: false },
        references: { type: "boolean", default: false },
        scripts: { type: "boolean", default: false },
        assets: { type: "boolean", default: false },
        root: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    io.stderr(`CLI error: ${msg}\nUsage: skill-doctor init <skill-name> [--internal] [--references] [--scripts] [--assets] [--root <dir>]\n`);
    return EXIT_USAGE;
  }

  if (parsed.values.help) {
    io.stdout(
      "Usage: skill-doctor init <skill-name> [--internal] [--references] [--scripts] [--assets] [--root <dir>]\n",
    );
    return EXIT_OK;
  }

  if (parsed.positionals.length !== 1 || !parsed.positionals[0]) {
    io.stderr(
      "Usage: skill-doctor init <skill-name> [--internal] [--references] [--scripts] [--assets] [--root <dir>]\n",
    );
    return EXIT_USAGE;
  }

  try {
    const created = scaffoldSkill({
      repoRoot: parsed.values.root ?? process.cwd(),
      name: parsed.positionals[0],
      internal: parsed.values.internal,
      withReferences: parsed.values.references,
      withScripts: parsed.values.scripts,
      withAssets: parsed.values.assets,
    });
    io.stdout(`Created skill scaffold: ${created.skillMdPath}\n`);
    return EXIT_OK;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    io.stderr(`ERROR: ${msg}\n`);
    return EXIT_FINDINGS;
  }
}

export function runCli(
  argv: readonly string[],
  io: CliIo = {
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s),
  },
): number {
  if (argv[0] === "init") {
    return runInitSubcommand(argv.slice(1), io);
  }

  if (argv[0] === "rules") {
    const sub = argv[1];
    if (sub === "list") {
      for (const r of RULE_REGISTRY) {
        const llm = r.llmEvalCode.length > 0 ? ` [${r.llmEvalCode.join(",")}]` : "";
        io.stdout(
          `${r.id.padEnd(42)} repo:${r.defaultSeverity.repo.padEnd(7)} catalog:${r.defaultSeverity.catalog.padEnd(7)} fix:${r.autofix.padEnd(6)}${llm}\n`,
        );
      }
      return EXIT_OK;
    }
    if (sub === "explain") {
      const ruleId = argv[2];
      if (!ruleId) {
        io.stderr("Usage: skill-doctor rules explain <rule-id>\n");
        return EXIT_USAGE;
      }
      const explained = formatRuleExplain(ruleId);
      if (!explained) {
        io.stderr(`Unknown rule "${ruleId}". Run "skill-doctor rules list" to see valid IDs.\n`);
        return EXIT_USAGE;
      }
      io.stdout(explained);
      return EXIT_OK;
    }
    io.stderr('Unknown subcommand. Use "rules list" or "rules explain <rule-id>".\n');
    return EXIT_USAGE;
  }

  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: false,
      strict: true,
      options: {
        mode: { type: "string" },
        catalog: { type: "boolean", default: false },
        scope: { type: "string" },
        base: { type: "string" },
        target: { type: "string" },
        root: { type: "string" },
        roots: { type: "string" },
        format: { type: "string" },
        score: { type: "boolean", default: false },
        verbose: { type: "boolean", default: false },
        "context-tokens": { type: "string" },
        baseline: { type: "string" },
        "write-baseline": { type: "string" },
        "allow-security-baseline": { type: "boolean", default: false },
        fix: { type: "boolean", default: false },
        unsafe: { type: "boolean", default: false },
        "dry-run": { type: "boolean", default: false },
        version: { type: "boolean", short: "v", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    io.stderr(`CLI error: ${msg}\nRun with --help for usage.\n`);
    return EXIT_USAGE;
  }

  const v = parsed.values;
  if (v.help) {
    io.stdout(HELP_TEXT);
    return EXIT_OK;
  }
  if (v.version) {
    io.stdout(`${getPackageVersion()}\n`);
    return EXIT_OK;
  }

  const modeRaw = v.catalog ? "catalog" : (v.mode ?? "repo");
  if (modeRaw !== "repo" && modeRaw !== "catalog") {
    io.stderr(`Invalid --mode "${modeRaw}". Expected "repo" or "catalog".\n`);
    return EXIT_USAGE;
  }
  const mode: DoctorMode = modeRaw;

  const scopeRaw = v.scope ?? "full";
  if (scopeRaw !== "full" && scopeRaw !== "changed") {
    io.stderr(`Invalid --scope "${scopeRaw}". Expected "full" or "changed".\n`);
    return EXIT_USAGE;
  }
  const scope: DoctorScope = scopeRaw;

  if (v.unsafe && !v.fix) {
    io.stderr("CLI error: --unsafe requires --fix.\n");
    return EXIT_USAGE;
  }
  if (v["dry-run"] && !v.fix) {
    io.stderr("CLI error: --dry-run requires --fix.\n");
    return EXIT_USAGE;
  }
  if (v.fix && mode === "catalog") {
    io.stderr("CLI error: --fix is forbidden in --mode catalog (catalog audits are strictly read-only).\n");
    return EXIT_USAGE;
  }
  if (v.roots !== undefined && mode === "repo") {
    io.stderr("CLI error: --roots is only valid in --mode catalog.\n");
    return EXIT_USAGE;
  }

  const targetRaw = v.target ?? "default";
  if (targetRaw !== "default" && targetRaw !== "copilot-cli") {
    io.stderr(`Invalid --target "${targetRaw}". Expected "default" or "copilot-cli".\n`);
    return EXIT_USAGE;
  }
  const target: DoctorTarget = targetRaw;

  const formatRaw = v.format ?? "text";
  if (
    formatRaw !== "text" &&
    formatRaw !== "json" &&
    formatRaw !== "sarif" &&
    formatRaw !== "github"
  ) {
    io.stderr(`Invalid --format "${formatRaw}". Expected text, json, sarif, or github.\n`);
    return EXIT_USAGE;
  }
  const format: ReportFormat = formatRaw;

  let contextTokens: number | undefined;
  if (v["context-tokens"] !== undefined) {
    const n = Number(v["context-tokens"]);
    if (!Number.isInteger(n) || n <= 0) {
      io.stderr(`Invalid --context-tokens "${v["context-tokens"]}". Expected a positive integer.\n`);
      return EXIT_USAGE;
    }
    contextTokens = n;
  }

  let baseline = null;
  if (v.baseline) {
    try {
      baseline = loadBaselineFile(v.baseline);
    } catch (err) {
      const msg = err instanceof BaselineConfigError || err instanceof Error ? err.message : String(err);
      io.stderr(`Config error: ${msg}\n`);
      return EXIT_CONFIG;
    }
  }

  let roots: string[] | undefined;
  if (v.roots !== undefined) {
    roots = v.roots
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (roots.length === 0) {
      io.stderr("CLI error: --roots requires at least one non-empty directory path.\n");
      return EXIT_USAGE;
    }
  }

  let result;
  try {
    result = runDoctor({
      rootDir: v.root,
      roots,
      mode,
      scope,
      baseRef: v.base,
      target,
      contextTokens,
      baseline,
      allowSecurityBaseline: v["allow-security-baseline"],
      fix: v.fix,
      unsafeFix: v.unsafe,
      dryRun: v["dry-run"],
    });
  } catch (err) {
    if (err instanceof DoctorConfigError) {
      io.stderr(`Config error: ${err.message}\n`);
      return EXIT_CONFIG;
    }
    throw err;
  }

  if (v["write-baseline"]) {
    const generated = createBaselineFromResult(result, baseline, {
      includeSecurity: v["allow-security-baseline"],
    });
    try {
      writeFileSync(v["write-baseline"], JSON.stringify(generated, null, 2) + "\n", "utf8");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      io.stderr(`Config error: Unable to write baseline file "${v["write-baseline"]}": ${msg}\n`);
      return EXIT_CONFIG;
    }
  }

  if (v.score) {
    io.stdout(`${result.score}\n`);
  } else if (format === "json") {
    io.stdout(formatJsonReport(result));
  } else if (format === "sarif") {
    io.stdout(formatSarifReport(result));
  } else if (format === "github") {
    io.stdout(formatGithubReport(result));
  } else {
    io.stdout(formatTextReport(result, v.verbose));
  }

  const hasErrors = result.diagnostics.some((d) => d.severity === "error");
  return hasErrors ? EXIT_FINDINGS : EXIT_OK;
}

if (isMainModule(import.meta.url, process.argv[1])) {
  process.stdout.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EPIPE") {
      process.exit(0);
    }
    throw err;
  });
  process.exitCode = runCli(process.argv.slice(2));
}

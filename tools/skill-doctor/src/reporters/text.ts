import type { DoctorResult } from "../types.ts";

const ANSI_OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g;
const ANSI_CSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const ANSI_ESC_2BYTE_RE = /\x1b[@-Z\\-_]/g;
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f-\x9f]/g;

function sanitizeTerminalText(text: string): string {
  return text
    .replace(ANSI_OSC_RE, "")
    .replace(ANSI_CSI_RE, "")
    .replace(ANSI_ESC_2BYTE_RE, "")
    .replace(CONTROL_CHARS_RE, (ch) => {
      if (ch === "\r") return "\\r";
      if (ch === "\n") return "\\n";
      if (ch === "\t") return " ";
      return `\\x${ch.charCodeAt(0).toString(16).padStart(2, "0")}`;
    });
}

export function formatTextReport(result: DoctorResult, verbose: boolean): string {
  const lines: string[] = [];
  const errors = result.diagnostics.filter((d) => d.severity === "error");
  const warnings = result.diagnostics.filter((d) => d.severity === "warning");
  const infos = result.diagnostics.filter((d) => d.severity === "info");

  const scopeCountLabel =
    result.scope === "changed"
      ? `${result.evaluatedSkillCount}/${result.skillCount} skill(s) in diff`
      : `${result.skillCount} skill(s)`;

  lines.push(
    `skill-doctor  score ${result.score}/100  (${scopeCountLabel}, mode=${result.mode}, scope=${result.scope}, target=${result.target})`,
  );
  lines.push(
    `Summary: ${errors.length} error(s), ${warnings.length} warning(s), ${infos.length} info(s)` +
      (result.suppressedCount > 0 ? `, ${result.suppressedCount} suppressed by baseline` : "") +
      (result.staleBaselineCount > 0 ? `, ${result.staleBaselineCount} stale baseline entry(ies)` : ""),
  );
  lines.push("");

  lines.push("Area scores:");
  for (const area of result.areaScores) {
    const label = area.area.padEnd(13);
    lines.push(
      `  ${label} ${String(area.score).padStart(3)}/100  (${area.errors}E / ${area.warnings}W / ${area.infos}I)`,
    );
  }

  if (result.mode === "catalog" || result.catalogMetrics.modelInvokedSkills > 0) {
    lines.push("");
    lines.push(
      `Catalog footprint: ${result.catalogMetrics.totalSkills} total (${result.catalogMetrics.modelInvokedSkills} model-invoked, ${result.catalogMetrics.disabledModelInvocationSkills} disable-model-invocation), ${result.catalogMetrics.totalDescriptionChars.toLocaleString("en-US")} description chars (~${result.catalogMetrics.estimatedCatalogTokens.toLocaleString("en-US")} est. tokens)`,
    );
    if (result.mode === "catalog") {
      for (const hb of result.catalogMetrics.harnessBudgets) {
        const status = hb.overBudget ? "OVER" : "OK  ";
        lines.push(
          `  [${status}] ${hb.harness.padEnd(12)} ${hb.used.toLocaleString("en-US")} / ${hb.budget.toLocaleString("en-US")} ${hb.unit} (${hb.utilizationPct}%)`,
        );
      }
      if (result.catalogMetrics.largestEntries.length > 0) {
        lines.push("  Largest model-invoked skill descriptions:");
        for (const item of result.catalogMetrics.largestEntries.slice(0, 8)) {
          lines.push(
            `    - ${sanitizeTerminalText(item.skill)}: ${item.descriptionChars} desc chars, ${item.bodyBytes.toLocaleString("en-US")} body B`,
          );
        }
      }
    }
  }

  if (result.fixSummary) {
    lines.push("");
    lines.push(
      `Autofix (${result.fixSummary.dryRun ? "dry-run" : "applied"}): ${result.fixSummary.applied}/${result.fixSummary.attempted} applied, ${result.fixSummary.skippedNonMonotonic} skipped non-monotonic, ${result.fixSummary.blockedSecurity} security finding(s) never auto-fixed`,
    );
  }

  if (result.diagnostics.length > 0) {
    lines.push("");
    const ordered = [...errors, ...warnings, ...(verbose ? infos : [])];
    for (const d of ordered) {
      const sev = d.severity.toUpperCase().padEnd(7);
      const safePath = sanitizeTerminalText(d.filePath);
      const loc = d.line ? `${safePath}:${d.line}` : safePath;
      const llmTag =
        d.llmEvalCode.length > 0
          ? ` [${d.llmEvalCode.map((c) => sanitizeTerminalText(c)).join(",")}]`
          : "";
      lines.push(`${sev} ${sanitizeTerminalText(d.ruleId)}${llmTag}  ${loc}`);
      lines.push(`        ${sanitizeTerminalText(d.message)}`);
      if (verbose && d.hint) {
        lines.push(`        hint: ${sanitizeTerminalText(d.hint)}`);
      }
    }
    if (!verbose && infos.length > 0) {
      lines.push(`(${infos.length} info diagnostic(s) hidden; pass --verbose to inspect them.)`);
    }
  }

  lines.push("");
  lines.push(`Note: ${result.staticLimitNotice}`);
  return lines.join("\n") + "\n";
}

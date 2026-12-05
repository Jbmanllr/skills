import type { DoctorResult } from "../types.ts";

function escapeGithubValue(text: string): string {
  return text
    .replaceAll("%", "%25")
    .replaceAll("\r", "%0D")
    .replaceAll("\n", "%0A");
}

function escapeGithubProp(text: string): string {
  return escapeGithubValue(text).replaceAll(":", "%3A").replaceAll(",", "%2C");
}

export function formatGithubReport(result: DoctorResult): string {
  const lines: string[] = [];
  for (const d of result.diagnostics) {
    const cmd = d.severity === "error" ? "error" : d.severity === "warning" ? "warning" : "notice";
    const props = [
      `file=${escapeGithubProp(d.filePath)}`,
      ...(d.line ? [`line=${d.line}`] : []),
      `title=${escapeGithubProp(d.ruleId)}`,
    ].join(",");
    lines.push(`::${cmd} ${props}::${escapeGithubValue(d.message)}`);
  }
  lines.push(
    `skill-doctor: score ${result.score}/100 across ${result.skillCount} skill(s) (${result.diagnostics.filter((d) => d.severity === "error").length} errors, ${result.diagnostics.filter((d) => d.severity === "warning").length} warnings).`,
  );
  lines.push(`Note: ${result.staticLimitNotice}`);
  return lines.join("\n") + "\n";
}

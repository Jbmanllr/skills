import type { DoctorResult } from "../types.ts";

const ANSI_OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g;
const ANSI_CSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const ANSI_ESC_2BYTE_RE = /\x1b[@-Z\\-_]/g;
// Strip remaining C0/DEL/C1 controls other than CR/LF (which are percent-encoded below).
const DISALLOWED_CONTROLS_RE = /[\x00-\x09\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

function stripAnsiAndControls(text: string): string {
  return text
    .replace(ANSI_OSC_RE, "")
    .replace(ANSI_CSI_RE, "")
    .replace(ANSI_ESC_2BYTE_RE, "")
    .replace(DISALLOWED_CONTROLS_RE, "");
}

function escapeGithubValue(text: string): string {
  return stripAnsiAndControls(text)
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

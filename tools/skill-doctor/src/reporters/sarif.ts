import { createHash } from "node:crypto";
import type { Diagnostic, DoctorResult } from "../types.ts";
import { RULE_REGISTRY } from "../rules/registry.ts";

function sarifLevel(sev: Diagnostic["severity"]): "error" | "warning" | "note" {
  if (sev === "error") return "error";
  if (sev === "warning") return "warning";
  return "note";
}

function fingerprint(d: Diagnostic): string {
  return createHash("sha256")
    .update(`${d.ruleId}\0${d.filePath}\0${d.subject ?? ""}\0${d.line ?? 0}`)
    .digest("hex")
    .slice(0, 32);
}

export function formatSarifReport(result: DoctorResult): string {
  const sarif = {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "skill-doctor",
            version: "0.1.0",
            informationUri: "https://github.com/Jbmanllr/skills",
            rules: RULE_REGISTRY.map((rule) => ({
              id: rule.id,
              name: rule.title,
              shortDescription: { text: rule.summary },
              fullDescription: { text: rule.runtimeReason },
              properties: {
                area: rule.area,
                autofix: rule.autofix,
                source: rule.source,
                llmEvalCode: rule.llmEvalCode,
                tags: [rule.area, ...rule.llmEvalCode],
              },
            })),
          },
        },
        originalUriBaseIds: {
          SRCROOT: { uri: "file:///" },
        },
        results: result.diagnostics.map((d) => ({
          ruleId: d.ruleId,
          level: sarifLevel(d.severity),
          message: { text: d.message },
          partialFingerprints: {
            primaryLocationLineHash: fingerprint(d),
          },
          locations: [
            {
              physicalLocation: {
                artifactLocation: {
                  uri: d.filePath.replace(/^\/+/, ""),
                  uriBaseId: "SRCROOT",
                },
                region: d.line
                  ? { startLine: d.line, startColumn: d.column ?? 1 }
                  : undefined,
              },
            },
          ],
          properties: {
            skill: d.skill,
            area: d.area,
            autofix: d.autofix,
            llmEvalCode: d.llmEvalCode,
          },
        })),
      },
    ],
  };
  return JSON.stringify(sarif, null, 2) + "\n";
}

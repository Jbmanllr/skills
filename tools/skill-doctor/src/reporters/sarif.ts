import { createHash } from "node:crypto";
import type { Diagnostic, DoctorResult } from "../types.ts";
import { RULE_REGISTRY } from "../rules/registry.ts";
import { getPackageVersion } from "../fs-utils.ts";

function sarifLevel(sev: Diagnostic["severity"]): "error" | "warning" | "note" {
  if (sev === "error") return "error";
  if (sev === "warning") return "warning";
  return "note";
}

/**
 * Stable content-addressed fingerprint (omits mutable line number so edits elsewhere do not churn alerts).
 */
function fingerprint(d: Diagnostic): string {
  return createHash("sha256")
    .update(`${d.ruleId}\0${d.filePath}\0${d.subject ?? d.message}`)
    .digest("hex")
    .slice(0, 32);
}

function encodeSarifRelativeUri(rawPath: string): string {
  const normalized = rawPath.replaceAll("\\", "/").replace(/^\/+/, "");
  return normalized
    .split("/")
    .filter((seg) => seg.length > 0)
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

function resolveSarifUri(d: Diagnostic, fallbackCatalogUri: string): string {
  const raw = d.filePath.replaceAll("\\", "/").replace(/^\/+/, "");
  if (raw === "<catalog>" || raw.includes("<") || raw.includes(">")) {
    return encodeSarifRelativeUri(fallbackCatalogUri);
  }
  return encodeSarifRelativeUri(raw);
}

export function formatSarifReport(result: DoctorResult): string {
  const largestFilePath = result.catalogMetrics.largestEntries[0]?.filePath;
  const fallbackCatalogUri =
    largestFilePath && !largestFilePath.includes("<") && !largestFilePath.includes(">")
      ? largestFilePath.replace(/^\/+/, "")
      : "README.md";

  const sarif = {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "skill-doctor",
            version: getPackageVersion(),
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
                ...(rule.area === "security"
                  ? {
                      "security-severity":
                        rule.defaultSeverity.repo === "error" ? "8.9" : "5.5",
                    }
                  : {}),
                tags: Array.from(new Set([rule.area, ...rule.llmEvalCode])),
              },
            })),
          },
        },
        properties: {
          staticLimitNotice: result.staticLimitNotice,
        },
        results: result.diagnostics.map((d) => {
          const isCatalog = d.filePath === "<catalog>";
          return {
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
                    uri: resolveSarifUri(d, fallbackCatalogUri),
                  },
                  region: d.line
                    ? { startLine: d.line, startColumn: d.column ?? 1 }
                    : undefined,
                },
                ...(isCatalog
                  ? {
                      logicalLocations: [{ name: "<catalog>", kind: "module" }],
                    }
                  : {}),
              },
            ],
            properties: {
              skill: d.skill,
              area: d.area,
              autofix: d.autofix,
              llmEvalCode: d.llmEvalCode,
            },
          };
        }),
      },
    ],
  };
  return JSON.stringify(sarif, null, 2) + "\n";
}

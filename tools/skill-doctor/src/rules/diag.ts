import type { Diagnostic, DoctorMode } from "../types.ts";
import { getRuleDescriptor } from "./registry.ts";

export interface MakeDiagParams {
  readonly severity?: "error" | "warning" | "info";
  readonly mode: DoctorMode;
  readonly skill: string;
  readonly filePath: string;
  readonly line?: number;
  readonly column?: number;
  readonly subject?: string;
  readonly message: string;
  readonly hint?: string;
  /**
   * Explicit sub-check llm-eval code(s). Pass `[]` for findings with no matching
   * `../llm-eval` code so unrelated parent-rule codes are never attached.
   */
  readonly llmEvalCode?: readonly string[];
}

export function makeDiag(ruleId: string, params: MakeDiagParams): Diagnostic {
  const desc = getRuleDescriptor(ruleId);
  const def = params.mode === "repo" ? desc.defaultSeverity.repo : desc.defaultSeverity.catalog;
  const severity = params.severity ?? (def === "disabled" ? "info" : def);
  const autofix = desc.area === "security" ? "never" : desc.autofix;
  return {
    ruleId: desc.id,
    area: desc.area,
    severity,
    skill: params.skill,
    filePath: params.filePath,
    line: params.line,
    column: params.column,
    subject: params.subject,
    message: params.message,
    hint: params.hint,
    llmEvalCode: params.llmEvalCode ?? desc.llmEvalCode,
    autofix,
  };
}

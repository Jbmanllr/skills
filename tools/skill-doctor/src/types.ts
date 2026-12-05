export type RuleArea =
  | "spec"
  | "portability"
  | "structure"
  | "catalog"
  | "scripts"
  | "security";

export type DiagnosticSeverity = "error" | "warning" | "info";
export type RuleSeverity = DiagnosticSeverity | "disabled";
export type AutofixClass = "safe" | "unsafe" | "never";
export type DoctorMode = "repo" | "catalog";
export type DoctorScope = "full" | "changed";
export type DoctorTarget = "default" | "copilot-cli";
export type ReportFormat = "text" | "json" | "sarif" | "github";

export interface RuleDescriptor {
  readonly id: string;
  readonly area: RuleArea;
  readonly title: string;
  readonly summary: string;
  readonly runtimeReason: string;
  readonly source: string;
  readonly ourCall?: string;
  readonly llmEvalCode: readonly string[];
  readonly defaultSeverity: {
    readonly repo: RuleSeverity;
    readonly catalog: RuleSeverity;
  };
  readonly autofix: AutofixClass;
  readonly falsePositiveTraps: readonly string[];
}

export interface Diagnostic {
  readonly ruleId: string;
  readonly area: RuleArea;
  readonly severity: DiagnosticSeverity;
  readonly skill: string;
  readonly filePath: string;
  readonly line?: number;
  readonly column?: number;
  readonly subject?: string;
  readonly message: string;
  readonly hint?: string;
  readonly llmEvalCode: readonly string[];
  readonly autofix: AutofixClass;
}

export interface StrictYamlResult {
  readonly ok: boolean;
  readonly data: Record<string, unknown> | null;
  readonly rawScalarMap: ReadonlyMap<string, string>;
  readonly keyLines: ReadonlyMap<string, number>;
  readonly errors: readonly string[];
  readonly frontmatterEndLine: number;
  readonly body: string;
  readonly bodyStartLine: number;
}

export type FileReadSkipReason =
  | "symlink"
  | "special-file"
  | "oversize"
  | "read-error"
  | "forbidden-dir";

export interface SkillFileRecord {
  readonly relPath: string;
  readonly absPath: string;
  readonly isSymlink: boolean;
  readonly isRegularFile: boolean;
  readonly sizeBytes: number;
  readonly execBit: boolean;
  readonly rawBytes: Buffer | null;
  readonly readSkipReason?: FileReadSkipReason;
}

export interface OpenAiYamlArtifact {
  readonly relPath: string;
  readonly absPath: string;
  readonly rawText: string;
  readonly parsed: StrictYamlResult;
}

export interface SkillArtifact {
  readonly skillKey: string;
  readonly name: string;
  readonly dirName: string;
  readonly rootPath: string;
  readonly rootLabel: string;
  readonly skillDir: string;
  readonly skillMdRelPath: string;
  readonly skillMdAbsPath: string;
  readonly actualSkillMdFilename: string;
  readonly depth: number;
  readonly dirIsSymlink: boolean;
  readonly skillMdIsSymlink: boolean;
  readonly skillMdTooLarge: boolean;
  readonly skillMdReadError: string | null;
  readonly rawBytes: Buffer;
  readonly utf8Text: string;
  readonly invalidUtf8: boolean;
  readonly hasBom: boolean;
  readonly hasNul: boolean;
  readonly hasCrlf: boolean;
  readonly lineCount: number;
  readonly bodyByteLength: number;
  readonly frontmatter: StrictYamlResult;
  readonly body: string;
  readonly bodyStartLine: number;
  readonly files: readonly SkillFileRecord[];
  readonly openaiYaml: OpenAiYamlArtifact | null;
}

export interface HarnessBudgetReport {
  readonly harness: "claude-code" | "codex" | "antigravity" | "copilot-cli" | "zed";
  readonly unit: "chars" | "tokens" | "skills" | "bytes";
  readonly used: number;
  readonly budget: number;
  readonly utilizationPct: number;
  readonly overBudget: boolean;
  readonly note: string;
}

export interface CatalogMetrics {
  readonly totalSkills: number;
  readonly modelInvokedSkills: number;
  readonly disabledModelInvocationSkills: number;
  readonly totalDescriptionChars: number;
  readonly estimatedCatalogTokens: number;
  readonly harnessBudgets: readonly HarnessBudgetReport[];
  readonly largestEntries: readonly {
    readonly skill: string;
    readonly filePath: string;
    readonly descriptionChars: number;
    readonly bodyBytes: number;
  }[];
}

export interface AreaScore {
  readonly area: RuleArea;
  readonly score: number;
  readonly errors: number;
  readonly warnings: number;
  readonly infos: number;
}

export interface BaselineEntry {
  readonly skill: string;
  readonly ruleId: string;
  readonly filePath: string;
  readonly subject?: string;
}

export interface BaselineFile {
  readonly version: 1;
  readonly entries: readonly BaselineEntry[];
}

export interface FixChange {
  readonly skill: string;
  readonly filePath: string;
  readonly ruleId: string;
  readonly autofixClass: Exclude<AutofixClass, "never">;
  readonly applied: boolean;
  readonly reason: string;
  readonly beforePreview?: string;
  readonly afterPreview?: string;
}

export interface FixSummary {
  readonly attempted: number;
  readonly applied: number;
  readonly skippedNonMonotonic: number;
  readonly blockedSecurity: number;
  readonly dryRun: boolean;
  readonly changes: readonly FixChange[];
}

export interface DoctorOptions {
  readonly rootDir?: string;
  readonly roots?: readonly string[];
  readonly mode?: DoctorMode;
  readonly scope?: DoctorScope;
  readonly baseRef?: string;
  readonly target?: DoctorTarget;
  readonly contextTokens?: number;
  readonly baseline?: BaselineFile | null;
  readonly allowSecurityBaseline?: boolean;
  readonly fix?: boolean;
  readonly unsafeFix?: boolean;
  readonly dryRun?: boolean;
}

export interface DoctorResult {
  readonly mode: DoctorMode;
  readonly scope: DoctorScope;
  readonly target: DoctorTarget;
  readonly skillCount: number;
  readonly evaluatedSkillCount: number;
  readonly diagnostics: readonly Diagnostic[];
  readonly suppressedCount: number;
  readonly staleBaselineCount: number;
  readonly score: number;
  readonly areaScores: readonly AreaScore[];
  readonly catalogMetrics: CatalogMetrics;
  readonly fixSummary: FixSummary | null;
  readonly staticLimitNotice: string;
}

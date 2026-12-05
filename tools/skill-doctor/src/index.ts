export { DoctorConfigError, defaultCatalogRoots, runDoctor } from "./engine.ts";
export { runCli, type CliIo } from "./cli.ts";
export { scaffoldSkill, type ScaffoldOptions, type ScaffoldResult } from "./scaffold.ts";
export {
  BaselineConfigError,
  applyBaseline,
  createBaselineFromResult,
  loadBaselineFile,
} from "./baseline.ts";
export { RULE_REGISTRY, findRuleDescriptor, getRuleDescriptor } from "./rules/registry.ts";
export { formatTextReport } from "./reporters/text.ts";
export { formatJsonReport } from "./reporters/json.ts";
export { formatSarifReport } from "./reporters/sarif.ts";
export { formatGithubReport } from "./reporters/github.ts";
export type * from "./types.ts";

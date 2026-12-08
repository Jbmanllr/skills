#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, fstatSync, openSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, posix, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

const HELP_TEXT = `Usage: untangle-transition-gate.mjs [options]

Mechanically enforce the Untangle v2 state machine on an untangle-ledger.json
batch: git SHA/ancestry parity, fixed Migrate -> Verify #1 -> Delete -> Verify #2
-> SHA-locked review order, pre-release vs released Expand-Contract rules,
Chesterton's Fence 2-tier deletion proofs, Stage-1 Migration Completeness
legacy-symbol scan, and trunk-based PR batch anti-rot caps.

Options:
  --ledger <path>                  Required path to untangle-ledger.json
  --batch <BATCH-ID>               Batch ID in pr_batches[] (required except ledger-level diagnostic_noop)
  --repo <dir>                     Git repository root (default: cwd)
  --candidate-sha <sha>            Expected candidate commit SHA to merge (default: live HEAD)
  --allow-historical-sha           Explicitly permit auditing a historical commit != live HEAD
  --pass3-receipt <path>           Pass 3 pass3-verify-gate.mjs JSON receipt (required on edit batches unless supplied inline)
  --check-legacy-pattern <pat>     Retired symbol substring or /regex/flags (repeatable;
                                   allowed flags: d, g, i, m, s, u, y; v flag, inline
                                   modifiers (?i:...), and ReDoS patterns are rejected)
  --include-docs                   Include historical changelogs/release-notes/ADRs in legacy scan
  --fail-on-truncated              Fail (exit 14) if regex scanning truncates lines > 16,384 chars
  --quarantine-allowlist <json>    JSON array of quarantined repo-relative paths,
                                   "path::symbol" strings, or { path, symbol } objects
                                   (or { "paths": [...] } / { "entries": [...] })
  --now-utc <iso>                  Override current UTC/offset ISO-8601 clock for age check
                                   (YYYY-MM-DDTHH:MM:SS[.fffffffff](Z|±HH:MM), seconds 00..59)
  --format <json|text>             Output format on stdout for gate reports (default: json);
                                   CLI/schema/runtime errors (exits 1 and 2) write to stderr
  -h, --help                       Show this help message and exit 0

Exit codes:
  0   PASS
  1   Unexpected runtime or git error
  2   Invalid CLI arguments, regex, allowlist, or ledger schema / missing batch
  3   Git SHA, tree, base, or ancestry mismatch (e.g. inverted Migrate/Delete order)
  13  Loop order, diagnostic_noop edits, baseline smuggling/tampering, verification floor,
      Pass 3 receipt/probes, Expand-Contract/destructive DDL/contract_proof, or Chesterton violation
  14  Stage-1 Migration Completeness failure (residual legacy symbol/pattern or truncated scan)
  15  PR batch anti-rot cap exceeded (diff LOC, files changed, branch age, open PRs, or max batches)
`;

const GIT_ENV_LEAKS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_GRAFT_FILE",
  "GIT_SHALLOW_FILE",
  "GIT_PREFIX",
  "GIT_SUPER_PREFIX",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_REPLACE_REF_BASE",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
  "GIT_CONFIG_NOSYSTEM",
  "GIT_EXTERNAL_DIFF",
  "GIT_DIFF_OPTS",
  "GIT_PAGER",
  "GIT_SSH",
  "GIT_SSH_COMMAND",
  "GIT_ASKPASS",
  "GIT_EXEC_PATH",
  "GIT_TEMPLATE_DIR",
];
const VALID_RELEASE_STATUSES = new Set(["pre-release", "released"]);
const VALID_STAGES = new Set([
  "in_place_prerelease",
  "expand",
  "backfill",
  "switch",
  "relax_legacy_constraints",
  "stop_legacy_writes",
  "contract",
]);
const VALID_MODES = new Set(["edit", "diagnostic_noop"]);
const VALID_TIER_RE = /^(?:tier1_private|tier2_[a-z0-9_]+)$/;
const HEX_SHA_RE = /^[0-9a-f]{7,64}$/i;

const MAX_COVERAGE_DROP_CEILING_PP = 5.0;
const DEFAULT_STOP_BUDGET = Object.freeze({
  max_diff_loc_per_pr: 400,
  max_files_changed: 25,
  max_branch_age_hours: 24,
  max_open_prs: 3,
});

const RELEASED_CONTRACT_MATCHERS = [
  {
    kind: "ddl",
    re: /(?:^|\/)(?:migrations|drizzle|prisma\/migrations|alembic\/versions|db\/migrate|db\/schema|schema\/migrations|sql\/migrations|flyway|liquibase)\//i,
  },
  { kind: "ddl", re: /(?:^|\/)schema\.sql$/i },
  { kind: "ddl", re: /(?:^|\/)prisma\/(?:schema\.prisma|schema\/.*\.prisma)$/i },
  { kind: "public_api_contract", re: /(?:^|\/)(?:openapi|asyncapi)[^/]*\.(?:ya?ml|json)$/i },
  { kind: "public_api_contract", re: /\.(?:proto|graphql|gql)$/i },
  { kind: "public_api_contract", re: /(?:^|\/)contracts\//i },
  { kind: "public_api_contract", re: /(?:^|\/)schemas?\/public\//i },
  { kind: "exported_sdk_entrypoint", re: /(?:^|\/)sdk\//i },
  { kind: "exported_sdk_entrypoint", re: /(?:^|\/)packages\/[^/]+\/src\/index\.(?:[mc]?[jt]sx?|d\.ts)$/i },
  { kind: "exported_sdk_entrypoint", re: /(?:^|\/)(?:public[-_]?api|exports)\.(?:[mc]?[jt]sx?|d\.ts)$/i },
  { kind: "exported_sdk_entrypoint", re: /(?:^|\/)index\.d\.ts$/i },
];

const PACKAGE_JSON_CONTRACT_KEYS = [
  "exports",
  "main",
  "module",
  "types",
  "typings",
  "bin",
  "sideEffects",
];

const SQL_DDL_STATEMENT_RE =
  /^(?:CREATE|ALTER|DROP|RENAME)\s+(?:OR\s+REPLACE\s+)?(?:TEMPORARY\s+|TEMP\s+|UNLOGGED\s+|MATERIALIZED\s+|UNIQUE\s+)?(?:TABLE|VIEW|INDEX|SCHEMA|TYPE|ENUM|DOMAIN|COLUMN|CONSTRAINT|SEQUENCE|TRIGGER|FUNCTION|PROCEDURE|POLICY|EXTENSION|DATABASE|ROLE|RULE)\b|^TRUNCATE\s+(?:TABLE\s+)?[A-Za-z_"`[]/i;
const SQL_DYNAMIC_OR_PROCEDURAL_RE = /^(?:DO|EXECUTE)\b/i;

const TEST_OR_FIXTURE_PATH_RE =
  /(?:^|\/)(?:tests?|__tests__|specs?|__specs__|fixtures?|__fixtures__|__snapshots__|testdata|test_data|goldens?|characterization|e2e|integration|unit)\/|(?:^|\/)test_[^/]+$|(?:[._-](?:test|spec|fixture|fixtures|snap|snapshot|golden|mock|stub)\.[^/]+)$|_test\.[a-z0-9]+$|Test\.(?:java|kt|cs|scala|swift)$|(?:^|\/)conftest\.py$/i;

function isAllowedBaselineTestPath(relPath) {
  return TEST_OR_FIXTURE_PATH_RE.test(normalizePosixPath(relPath));
}

const HISTORICAL_DOC_PATH_RE =
  /(?:^|\/)(?:changelog[^/]*|release[-_]?notes[^/]*|history[^/]*|historical[^/]*|migration[-_]?notes[^/]*|news)\.(?:md|markdown|rst|txt)$|(?:^|\/)docs\/(?:adrs?|changelogs?|release[-_]?notes|history|postmortems)\/.*\.(?:md|markdown|rst)$/i;

const RFC3339_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;
const MAX_CLOCK_SKEW_MS = 60_000;

function normalizePosixPath(relPath) {
  return posix.normalize(relPath.replaceAll("\\", "/")).replace(/^(?:\.\/)+/, "");
}

function canonicalizeUserRepoRelPath(raw, label) {
  if (!isNonEmptyString(raw)) {
    throw new GateError(2, `${label} must be a non-empty string`);
  }
  const slashed = raw.trim().replaceAll("\\", "/");
  if (slashed.includes("\0")) {
    throw new GateError(2, `${label} must not contain NUL bytes: ${JSON.stringify(raw)}`);
  }
  if (slashed.startsWith("/") || /^[a-zA-Z]:\//.test(slashed)) {
    throw new GateError(2, `${label} must be a repo-relative path without leading "/": ${JSON.stringify(raw)}`);
  }
  const normalized = posix.normalize(slashed).replace(/^(?:\.\/)+/, "");
  if (
    !normalized ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("/") ||
    normalized.startsWith("../") ||
    normalized.split("/").includes("..")
  ) {
    throw new GateError(2, `${label} contains an invalid or escaping path: ${JSON.stringify(raw)}`);
  }
  return normalized;
}

function parseStrictRfc3339Ms(raw, label) {
  if (typeof raw !== "string") {
    throw new GateError(2, `${label} must be an RFC 3339 UTC/offset timestamp string`);
  }
  const match = RFC3339_TIMESTAMP_RE.exec(raw);
  if (!match) {
    throw new GateError(
      2,
      `Invalid ${label} RFC 3339 timestamp (expected YYYY-MM-DDTHH:MM:SS[.fff](Z|±HH:MM)): ${JSON.stringify(raw)}`,
    );
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const frac = match[7];
  const tz = match[8];

  let tzOffsetMs = 0;
  if (tz !== "Z") {
    const tzHour = Number(match[10]);
    const tzMin = Number(match[11]);
    if (tzHour > 23 || tzMin > 59) {
      throw new GateError(2, `Invalid ${label} timezone offset in RFC 3339 timestamp: ${JSON.stringify(raw)}`);
    }
    const sign = match[9] === "+" ? 1 : -1;
    tzOffsetMs = sign * (tzHour * 60 + tzMin) * 60_000;
  }

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    throw new GateError(2, `Invalid ${label} calendar/time value in RFC 3339 timestamp: ${JSON.stringify(raw)}`);
  }

  const baseUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(baseUtc);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    throw new GateError(2, `Invalid ${label} calendar date in RFC 3339 timestamp: ${JSON.stringify(raw)}`);
  }

  const fracMs = frac ? Number(frac.slice(0, 3).padEnd(3, "0")) : 0;
  const ms = baseUtc + fracMs - tzOffsetMs;
  if (!Number.isFinite(ms)) {
    throw new GateError(2, `Invalid ${label} RFC 3339 timestamp: ${JSON.stringify(raw)}`);
  }
  return ms;
}

function stripSqlCommentsAndLiterals(sql) {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === "-" && next === "-") {
      while (i < sql.length && sql[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      out += " ";
      continue;
    }
    if ((ch === "E" || ch === "e") && next === "'" && (i === 0 || !/[A-Za-z0-9_$]/.test(sql[i - 1]))) {
      i += 2;
      while (i < sql.length) {
        if (sql[i] === "\\") {
          i += 2;
          continue;
        }
        if (sql[i] === "'" && sql[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          i += 1;
          break;
        }
        i += 1;
      }
      out += " '' ";
      continue;
    }
    if (ch === '"' || ch === "`") {
      const quote = ch;
      i += 1;
      let ident = "";
      while (i < sql.length) {
        if (sql[i] === quote && sql[i + 1] === quote) {
          ident += "_";
          i += 2;
          continue;
        }
        if (sql[i] === quote) {
          i += 1;
          break;
        }
        const ic = sql[i];
        ident += /[;(),'\r\n]/.test(ic) ? "_" : ic;
        i += 1;
      }
      out += `${quote}${ident}${quote}`;
      continue;
    }
    if (ch === "'") {
      i += 1;
      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          i += 1;
          break;
        }
        i += 1;
      }
      out += " '' ";
      continue;
    }
    if (ch === "$") {
      const tagMatch = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (tagMatch) {
        const tag = tagMatch[0];
        const closeIdx = sql.indexOf(tag, i + tag.length);
        if (closeIdx !== -1) {
          i = closeIdx + tag.length;
        } else {
          i = sql.length;
        }
        out += " '' ";
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

function readCommittedText(repoDir, sha, relPath) {
  if (!sha) return null;
  const res = runGit(repoDir, ["show", `${sha}:${relPath}`], { allowFail: true });
  return res.ok ? res.stdout : null;
}

function computeMarkdownFenceLineSet(text) {
  const fencedLines = new Set();
  if (!text) return fencedLines;
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let openChar = null;
  let openLen = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const raw = lines[i];
    const openMatch = /^[ ]{0,3}(`{3,}|~{3,})/.exec(raw);
    if (openChar === null) {
      if (openMatch) {
        const marker = openMatch[1];
        const ch = marker[0];
        const rest = raw.slice(openMatch[0].length);
        if (ch === "`" && rest.includes("`")) continue;
        openChar = ch;
        openLen = marker.length;
        fencedLines.add(lineNo);
      }
    } else {
      fencedLines.add(lineNo);
      const closeRe = new RegExp(`^[ ]{0,3}${openChar}{${openLen},}[ \\t]*$`);
      if (closeRe.test(raw)) {
        openChar = null;
        openLen = 0;
      }
    }
  }
  return fencedLines;
}

function stripInlineCodeSpansContainingReleaseStatus(text) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "`") {
      let tickLen = 1;
      while (i + tickLen < text.length && text[i + tickLen] === "`") tickLen += 1;
      const delim = "`".repeat(tickLen);
      let closeIdx = text.indexOf(delim, i + tickLen);
      while (
        closeIdx !== -1 &&
        ((closeIdx > 0 && text[closeIdx - 1] === "`") || text[closeIdx + tickLen] === "`")
      ) {
        closeIdx = text.indexOf(delim, closeIdx + 1);
      }
      if (closeIdx !== -1 && !text.slice(i + tickLen, closeIdx).includes("\n\n")) {
        const inner = text.slice(i + tickLen, closeIdx);
        const span = text.slice(i, closeIdx + tickLen);
        if (/release\s+status\s*[:—-]/i.test(inner)) {
          out += span.replace(/[^\n]/g, " ");
        } else {
          out += span;
        }
        i = closeIdx + tickLen;
        continue;
      }
      out += delim;
      i += tickLen;
      continue;
    }
    out += text[i];
    i += 1;
  }
  return out;
}

function detectReleaseStatusFromRef(repoDir, refForPolicy) {
  if (!isNonEmptyString(refForPolicy)) {
    return { status: "released", found: false, declared: false, contradictory: false };
  }
  const res = runGit(repoDir, ["show", `${refForPolicy}:AGENTS.md`], { allowFail: true });
  if (!res.ok) {
    return { status: "released", found: false, declared: false, contradictory: false };
  }
  const normalized = res.stdout.replace(/\r\n/g, "\n");
  const fencedLines = computeMarkdownFenceLineSet(normalized);
  const text = normalized
    .split("\n")
    .map((line, idx) => (fencedLines.has(idx + 1) ? "" : line))
    .join("\n");

  const declaredValues = new Set();
  const headingRe = /^#{1,6}\s+release\s+status\b[^\n]*$/gim;
  let hm = headingRe.exec(text);
  while (hm !== null) {
    const after = text.slice(hm.index + hm[0].length);
    const lines = after.split("\n");
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      if (/^#{1,6}\s/.test(trimmed)) break;
      const strippedTrimmed = stripInlineCodeSpansContainingReleaseStatus(trimmed);
      const valMatch =
        /^(?:[-*+]\s*)?[*_`]*\b(pre-release|released)\b[*_`]*\s*(?:[—:.-]|$)/i.exec(trimmed) ??
        /release\s+status\s*[:—-]\s*[*_`]*\b(pre-release|released)\b[*_`]*(?![a-z0-9-])/i.exec(strippedTrimmed);
      if (valMatch) {
        declaredValues.add(valMatch[1].toLowerCase());
      }
      break;
    }
    hm = headingRe.exec(text);
  }
  const inlineScanText = stripInlineCodeSpansContainingReleaseStatus(text);
  for (const m of inlineScanText.matchAll(
    /release\s+status\s*[:—-]\s*[*_`]*\b(pre-release|released)\b[*_`]*(?![a-z0-9-])/gi,
  )) {
    declaredValues.add(m[1].toLowerCase());
  }
  if (declaredValues.size > 1) {
    return { status: "released", found: true, declared: true, contradictory: true };
  }
  if (declaredValues.size === 1) {
    const [only] = declaredValues;
    return { status: only, found: true, declared: true, contradictory: false };
  }
  return { status: "released", found: true, declared: false, contradictory: false };
}

function resolveCanonicalReleasePolicy(repoDir, baseBranch, baseBranchTipOid) {
  let basis = "unresolved_default_released";
  let ref = null;
  let sha = null;
  if (isNonEmptyString(baseBranch)) {
    const trimmed = baseBranch.trim();
    if (!trimmed.startsWith("-") && !/[\s\0]/.test(baseBranch)) {
      const isRemoteRef =
        trimmed.startsWith("refs/remotes/") ||
        trimmed.startsWith("origin/");
      if (isRemoteRef) {
        const remoteOid = resolveCommitOid(repoDir, trimmed);
        if (remoteOid) {
          basis = "origin_base_ref";
          ref = trimmed;
          sha = remoteOid;
        }
      } else {
        const strippedBranch = trimmed.startsWith("refs/heads/")
          ? trimmed.slice("refs/heads/".length)
          : trimmed;
        const originRef = `refs/remotes/origin/${strippedBranch}`;
        const originOid = resolveCommitOid(repoDir, originRef);
        if (originOid) {
          basis = "origin_base_ref";
          ref = `origin/${strippedBranch}`;
          sha = originOid;
        } else if (baseBranchTipOid) {
          basis = "local_base_ref";
          ref = trimmed;
          sha = baseBranchTipOid;
        }
      }
    }
  }
  if (!sha && baseBranchTipOid) {
    basis = "local_base_ref";
    ref = isNonEmptyString(baseBranch) ? baseBranch.trim() : null;
    sha = baseBranchTipOid;
  }
  const detected = detectReleaseStatusFromRef(repoDir, sha);
  return {
    status: detected.contradictory ? "released" : detected.status,
    basis,
    ref,
    sha,
    path: detected.found ? "AGENTS.md" : null,
    found: detected.found,
    declared: detected.declared,
    contradictory: detected.contradictory,
    defaulted_released: !detected.declared || detected.contradictory,
  };
}

function splitSqlStatements(cleanedSql) {
  return cleanedSql
    .split(";")
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => s.length > 0);
}

function diffStatementMultisets(beforeStmts, afterStmts) {
  const beforeCounts = new Map();
  for (const s of beforeStmts) beforeCounts.set(s, (beforeCounts.get(s) ?? 0) + 1);
  const afterCounts = new Map();
  for (const s of afterStmts) afterCounts.set(s, (afterCounts.get(s) ?? 0) + 1);

  const added = [];
  for (const [stmt, count] of afterCounts.entries()) {
    const delta = count - (beforeCounts.get(stmt) ?? 0);
    for (let i = 0; i < delta; i += 1) added.push(stmt);
  }
  const removed = [];
  for (const [stmt, count] of beforeCounts.entries()) {
    const delta = count - (afterCounts.get(stmt) ?? 0);
    for (let i = 0; i < delta; i += 1) removed.push(stmt);
  }
  return { added, removed };
}

function getChangedSqlStatements(repoDir, baseSha, headSha, relPath) {
  const beforeRaw = readCommittedText(repoDir, baseSha, relPath) ?? "";
  const afterRaw = readCommittedText(repoDir, headSha, relPath) ?? "";
  const beforeStmts = splitSqlStatements(stripSqlCommentsAndLiterals(beforeRaw));
  const afterStmts = splitSqlStatements(stripSqlCommentsAndLiterals(afterRaw));
  const { added, removed } = diffStatementMultisets(beforeStmts, afterStmts);
  return { beforeStmts, afterStmts, added, removed };
}

function sqlDiffContainsDdl(repoDir, baseSha, headSha, relPath) {
  const { added, removed } = getChangedSqlStatements(repoDir, baseSha, headSha, relPath);
  for (const stmt of [...added, ...removed]) {
    if (SQL_DDL_STATEMENT_RE.test(stmt) || SQL_DYNAMIC_OR_PROCEDURAL_RE.test(stmt)) {
      return true;
    }
  }
  return false;
}

const SQL_IDENT_PART = '(?:"[^"]+"|`[^`]+`|\\[[^\\]]+\\]|[A-Za-z0-9_$]+)';
const SQL_QUALIFIED_IDENT = `${SQL_IDENT_PART}(?:\\.${SQL_IDENT_PART})*`;
const CREATE_TABLE_HEADER_RE = new RegExp(
  `^CREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:TEMPORARY\\s+|TEMP\\s+|UNLOGGED\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${SQL_QUALIFIED_IDENT})\\s*\\(`,
  "i",
);
const ALTER_TABLE_HEADER_RE = new RegExp(
  `^ALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?(?:${SQL_QUALIFIED_IDENT}(?:\\s*\\*)?)\\s+(.+)$`,
  "i",
);
const ALTER_COL_RELAX_RE = new RegExp(
  `^ALTER\\s+(?:COLUMN\\s+)?${SQL_IDENT_PART}\\s+(?:DROP\\s+NOT\\s+NULL|DROP\\s+DEFAULT)\\b`,
  "i",
);
const ALTER_COL_DESTRUCTIVE_RE = new RegExp(
  `^ALTER\\s+(?:COLUMN\\s+)?${SQL_IDENT_PART}\\s+(?:(?:SET\\s+DATA\\s+)?TYPE\\b|SET\\s+NOT\\s+NULL\\b|DROP\\s+IDENTITY\\b|DROP\\s+EXPRESSION\\b)`,
  "i",
);
const ADD_CONSTRAINT_DESTRUCTIVE_RE = new RegExp(
  `^ADD\\s+(?:CONSTRAINT\\s+${SQL_IDENT_PART}\\s+)?(?:CHECK|FOREIGN\\s+KEY|UNIQUE|PRIMARY\\s+KEY|EXCLUDE)\\b`,
  "i",
);
const ADD_CONSTRAINT_NOT_VALID_RE = new RegExp(
  `^ADD\\s+(?:CONSTRAINT\\s+${SQL_IDENT_PART}\\s+)?(?:CHECK|FOREIGN\\s+KEY)\\b`,
  "i",
);
const ADD_COL_STRIP_RE = new RegExp(
  `^ADD\\s+(?:COLUMN\\s+)?(?:IF\\s+NOT\\s+EXISTS\\s+)?${SQL_IDENT_PART}\\s*`,
  "i",
);
const ALTER_COL_SET_DEFAULT_RE = new RegExp(
  `^ALTER\\s+(?:COLUMN\\s+)?${SQL_IDENT_PART}\\s+SET\\s+DEFAULT\\b`,
  "i",
);

function extractCreateTableColumns(stmt) {
  const headerMatch = CREATE_TABLE_HEADER_RE.exec(stmt);
  if (!headerMatch) return null;
  const openIdx = headerMatch[0].length - 1;
  let parenDepth = 0;
  let closeIdx = -1;
  for (let i = openIdx; i < stmt.length; i += 1) {
    if (stmt[i] === "(") parenDepth += 1;
    else if (stmt[i] === ")") {
      parenDepth -= 1;
      if (parenDepth === 0) {
        closeIdx = i;
        break;
      }
    }
  }
  if (closeIdx === -1) return null;
  const tableName = headerMatch[1]
    .toLowerCase()
    .replaceAll('"', "")
    .replaceAll("`", "")
    .replaceAll("[", "")
    .replaceAll("]", "");
  const body = stmt.slice(openIdx + 1, closeIdx);
  const cols = new Set();
  let depth = 0;
  let start = 0;
  const parts = [];
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] === "(") depth += 1;
    else if (body[i] === ")") depth = Math.max(0, depth - 1);
    else if (body[i] === "," && depth === 0) {
      parts.push(body.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(body.slice(start).trim());
  for (const part of parts) {
    if (!part) continue;
    if (
      /^(?:CONSTRAINT|PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY|EXCLUDE|LIKE|INDEX|KEY|FULLTEXT|SPATIAL)\b/i.test(
        part,
      )
    ) {
      continue;
    }
    const colMatch = /^(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_$]*))\s+/.exec(part);
    const colName = colMatch ? (colMatch[1] ?? colMatch[2] ?? colMatch[3] ?? colMatch[4]) : null;
    if (colName) cols.add(colName.toLowerCase());
  }
  return { tableName, cols };
}

function splitTopLevelCommas(str) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < str.length; i += 1) {
    if (str[i] === "(") depth += 1;
    else if (str[i] === ")") depth = Math.max(0, depth - 1);
    else if (str[i] === "," && depth === 0) {
      const piece = str.slice(start, i).trim();
      if (piece) parts.push(piece);
      start = i + 1;
    }
  }
  const tail = str.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function classifyAlterTableAction(action, { allowConstraintRelaxation = false } = {}) {
  // Constraint relaxation (DROP CONSTRAINT / DROP NOT NULL / DROP DEFAULT): permitted ONLY in relax_legacy_constraints
  if (/^DROP\s+CONSTRAINT\b/i.test(action)) {
    return allowConstraintRelaxation ? "safe_additive" : "destructive";
  }
  if (ALTER_COL_RELAX_RE.test(action)) {
    return allowConstraintRelaxation ? "safe_additive" : "destructive";
  }
  // Destructive or narrowing actions (evaluated strictly per action clause)
  if (/^DROP\b/i.test(action)) return "destructive";
  if (/^RENAME\b/i.test(action)) return "destructive";
  if (/^(?:MODIFY|CHANGE)\b/i.test(action)) return "destructive";
  if (ALTER_COL_DESTRUCTIVE_RE.test(action)) {
    return "destructive";
  }
  if (ADD_CONSTRAINT_DESTRUCTIVE_RE.test(action)) {
    if (ADD_CONSTRAINT_NOT_VALID_RE.test(action) && /\bNOT\s+VALID\b/i.test(action)) {
      return "safe_additive";
    }
    return "destructive";
  }
  if (/^ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(?!CONSTRAINT\b)/i.test(action)) {
    const colRest = action.replace(ADD_COL_STRIP_RE, "");
    if (/\bNOT\s+NULL\b/i.test(colRest) && !/\bDEFAULT\b/i.test(colRest)) {
      return "destructive";
    }
    if (/\b(?:UNIQUE|PRIMARY\s+KEY|EXCLUDE)\b/i.test(colRest)) {
      return "destructive";
    }
    if (/\b(?:CHECK|REFERENCES)\b/i.test(colRest) && !/\bNOT\s+VALID\b/i.test(colRest)) {
      return "destructive";
    }
    return "safe_additive";
  }

  // Safe additive actions
  if (/^VALIDATE\s+CONSTRAINT\b/i.test(action)) return "safe_additive";
  if (ALTER_COL_SET_DEFAULT_RE.test(action)) {
    return "safe_additive";
  }
  if (/^ENABLE\s+ROW\s+LEVEL\s+SECURITY\b/i.test(action)) return "unclassifiable";

  return "unclassifiable";
}

function classifySqlStatementForExpand(stmt, { allowConstraintRelaxation = false } = {}) {
  if (/^DROP\b/i.test(stmt)) return "destructive";
  if (/^TRUNCATE\s+(?:TABLE\s+)?[A-Za-z_"`[]/i.test(stmt)) return "destructive";
  if (/^RENAME\b/i.test(stmt)) return "destructive";

  const alterTableMatch = ALTER_TABLE_HEADER_RE.exec(stmt);
  if (alterTableMatch) {
    const actions = splitTopLevelCommas(alterTableMatch[1]);
    if (actions.length === 0) return "unclassifiable";
    let sawUnclassifiable = false;
    for (const action of actions) {
      const cls = classifyAlterTableAction(action, { allowConstraintRelaxation });
      if (cls === "destructive") return "destructive";
      if (cls === "unclassifiable") sawUnclassifiable = true;
    }
    return sawUnclassifiable ? "unclassifiable" : "safe_additive";
  }

  if (/^ALTER\b.*\bDROP\s+(?:COLUMN|CONSTRAINT|TYPE|ATTRIBUTE|VALUE)\b/i.test(stmt)) {
    return "destructive";
  }
  if (/^ALTER\b.*\bRENAME\b/i.test(stmt)) return "destructive";

  if (/^DELETE\b/i.test(stmt)) return "destructive";
  if (SQL_DYNAMIC_OR_PROCEDURAL_RE.test(stmt)) {
    return "unclassifiable";
  }
  if (
    /^(?:SELECT|INSERT|UPDATE|WITH|BEGIN|COMMIT|START\s+TRANSACTION|SET\s+(?:LOCAL\s+)?(?:lock_timeout|statement_timeout|search_path|idle_in_transaction_session_timeout)|ANALYZE|VACUUM|COMMENT\s+ON|GRANT)\b/i.test(
      stmt,
    )
  ) {
    return "safe_additive";
  }
  if (/^CREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(stmt)) {
    if (/^CREATE\s+INDEX\s+CONCURRENTLY\b/i.test(stmt)) {
      return "safe_additive";
    }
    if (/^CREATE\s+UNIQUE\s+INDEX\s+CONCURRENTLY\b/i.test(stmt)) {
      return "unclassifiable";
    }
    return "destructive";
  }
  if (
    /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMPORARY\s+|TEMP\s+|UNLOGGED\s+|MATERIALIZED\s+)?(?:TABLE|VIEW|SCHEMA|TYPE|ENUM|DOMAIN|SEQUENCE|FUNCTION|PROCEDURE|TRIGGER|POLICY|EXTENSION)\b/i.test(
      stmt,
    )
  ) {
    return "safe_additive";
  }
  if (/^ALTER\s+TYPE\b.*\bADD\s+VALUE\b/i.test(stmt)) {
    return "safe_additive";
  }
  return "unclassifiable";
}

function exportTargetCoversUnconditional(val) {
  if (typeof val === "string") return val.trim().length > 0;
  if (Array.isArray(val)) return val.some((item) => exportTargetCoversUnconditional(item));
  if (isPlainObject(val)) {
    if ("default" in val && exportTargetCoversUnconditional(val.default)) {
      return true;
    }
    if (
      "import" in val &&
      "require" in val &&
      exportTargetCoversUnconditional(val.import) &&
      exportTargetCoversUnconditional(val.require)
    ) {
      return true;
    }
    return false;
  }
  return false;
}

function diffPackageExports(beforeVal, afterVal, pathLabel, removals) {
  if (beforeVal === undefined || beforeVal === null) return;
  if (afterVal === undefined || afterVal === null) {
    removals.push(`${pathLabel} removed`);
    return;
  }
  if (isPlainObject(beforeVal) && isPlainObject(afterVal)) {
    for (const key of Object.keys(beforeVal)) {
      if (!(key in afterVal) || afterVal[key] === null || afterVal[key] === undefined) {
        removals.push(`${pathLabel}[${JSON.stringify(key)}] removed`);
      } else {
        diffPackageExports(beforeVal[key], afterVal[key], `${pathLabel}[${JSON.stringify(key)}]`, removals);
      }
    }
    return;
  }
  if (isPlainObject(beforeVal) && typeof afterVal === "string") {
    const beforeKeys = Object.keys(beforeVal);
    if (pathLabel === "exports") {
      for (const subpath of beforeKeys) {
        if (subpath !== ".") {
          removals.push(`exports[${JSON.stringify(subpath)}] removed`);
        } else if (isPlainObject(beforeVal["."])) {
          const condKeys = Object.keys(beforeVal["."]);
          if (condKeys.length > 1 || condKeys.some((k) => k !== "default")) {
            removals.push(`exports["."] conditional targets collapsed to string (removed conditions: ${condKeys.join(", ")})`);
          }
        }
      }
    } else if (beforeKeys.length > 1 || beforeKeys.some((k) => k !== "default")) {
      removals.push(`${pathLabel} conditional targets collapsed to string (removed conditions: ${beforeKeys.join(", ")})`);
    }
    return;
  }
  if (typeof beforeVal === "string" && isPlainObject(afterVal)) {
    const afterKeys = Object.keys(afterVal);
    const looksLikeSubpathMap = afterKeys.some((k) => k.startsWith("."));
    if (pathLabel === "exports" && looksLikeSubpathMap) {
      if (!("." in afterVal) || afterVal["."] === null || afterVal["."] === undefined) {
        removals.push('exports["."] removed');
      } else if (isPlainObject(afterVal["."]) || Array.isArray(afterVal["."]) || typeof afterVal["."] === "string") {
        diffPackageExports(beforeVal, afterVal["."], 'exports["."]', removals);
      }
    } else if (!exportTargetCoversUnconditional(afterVal)) {
      removals.push(`${pathLabel} narrowed from unconditional string to partial or null conditions (${afterKeys.join(", ")})`);
    }
    return;
  }
  if (typeof beforeVal === "string" && typeof afterVal === "string") {
    if (beforeVal.trim().length > 0 && afterVal.trim().length === 0) {
      removals.push(`${pathLabel} cleared to empty string`);
    }
    return;
  }
  if (typeof beforeVal === "string" && Array.isArray(afterVal)) {
    if (!exportTargetCoversUnconditional(afterVal)) {
      removals.push(`${pathLabel} narrowed from string to empty/null fallback array`);
    }
    return;
  }
  if (Array.isArray(beforeVal)) {
    if (!Array.isArray(afterVal)) {
      if (beforeVal.length > 1) {
        removals.push(`${pathLabel} fallback array collapsed`);
      }
      return;
    }
    if (afterVal.length < beforeVal.length) {
      removals.push(`${pathLabel} fallback array narrowed (${beforeVal.length} -> ${afterVal.length})`);
    }
  }
}

function diffPackageSideEffects(beforeVal, afterVal, removals) {
  const bEffective = beforeVal === undefined ? true : beforeVal;
  const aEffective = afterVal === undefined ? true : afterVal;
  if (bEffective === true && (aEffective === false || Array.isArray(aEffective))) {
    removals.push(
      `sideEffects narrowed from ${beforeVal === undefined ? "default(true)" : "true"} to ${JSON.stringify(aEffective)}`,
    );
    return;
  }
  if (Array.isArray(bEffective)) {
    if (aEffective === false) {
      removals.push("sideEffects narrowed from array to false");
      return;
    }
    if (Array.isArray(aEffective)) {
      const afterSet = new Set(aEffective);
      const dropped = bEffective.filter((entry) => !afterSet.has(entry));
      if (dropped.length > 0) {
        removals.push(
          `sideEffects entries removed: ${dropped.map((d) => JSON.stringify(d)).join(", ")}`,
        );
      }
    }
  }
}

function inspectPackageJsonContractDiff(repoDir, baseSha, headSha, relPath) {
  const beforeRaw = readCommittedText(repoDir, baseSha, relPath);
  const afterRaw = readCommittedText(repoDir, headSha, relPath);
  let beforePkg = null;
  let afterPkg = null;
  try {
    if (beforeRaw !== null) beforePkg = JSON.parse(beforeRaw);
  } catch {
    beforePkg = null;
  }
  try {
    if (afterRaw !== null) afterPkg = JSON.parse(afterRaw);
  } catch {
    afterPkg = null;
  }
  if (!isPlainObject(beforePkg) && !isPlainObject(afterPkg)) {
    return { touchedContract: false, removals: [] };
  }
  const b = isPlainObject(beforePkg) ? beforePkg : {};
  const a = isPlainObject(afterPkg) ? afterPkg : {};
  let touchedContract = false;
  const removals = [];
  for (const key of PACKAGE_JSON_CONTRACT_KEYS) {
    if (JSON.stringify(b[key]) !== JSON.stringify(a[key])) {
      touchedContract = true;
    }
  }
  for (const key of ["main", "module", "types", "typings"]) {
    if (b[key] !== undefined && a[key] === undefined) {
      removals.push(`${key} removed`);
    }
  }
  diffPackageExports(b.exports, a.exports, "exports", removals);
  if (beforePkg !== null) {
    diffPackageSideEffects(b.sideEffects, a.sideEffects, removals);
  }
  if (isPlainObject(b.bin)) {
    const afterBin = isPlainObject(a.bin) ? a.bin : {};
    for (const binName of Object.keys(b.bin)) {
      if (!(binName in afterBin)) {
        removals.push(`bin[${JSON.stringify(binName)}] removed`);
      }
    }
  } else if (typeof b.bin === "string" && a.bin === undefined) {
    removals.push("bin removed");
  }
  return { touchedContract, removals };
}

function parsePrismaSchemaEntities(text) {
  const entities = new Map();
  if (!text) return entities;
  const lines = text.split(/\r?\n/);
  let current = null;
  for (const rawLine of lines) {
    const line = rawLine.replace(/\/\/.*$/, "").trim();
    if (!line) continue;
    if (!current) {
      const m = /^(?:model|enum)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/.exec(line);
      if (m) {
        current = m[1];
        if (!entities.has(current)) entities.set(current, new Set());
      }
      continue;
    }
    if (line.startsWith("}")) {
      current = null;
      continue;
    }
    if (line.startsWith("@@")) continue;
    const f = /^([A-Za-z_][A-Za-z0-9_]*)\b/.exec(line);
    if (f) entities.get(current).add(f[1]);
  }
  return entities;
}

function inspectPrismaRemovals(beforeText, afterText) {
  const before = parsePrismaSchemaEntities(beforeText);
  const after = parsePrismaSchemaEntities(afterText);
  const removals = [];
  for (const [name, fields] of before.entries()) {
    const afterFields = after.get(name);
    if (!afterFields) {
      removals.push(`model/enum ${name} removed`);
      continue;
    }
    for (const field of fields) {
      if (!afterFields.has(field)) {
        removals.push(`${name}.${field} removed`);
      }
    }
  }
  return removals;
}

const DESTRUCTIVE_CODE_MIGRATION_RE =
  /\b(?:op\.drop_table|op\.drop_column|op\.drop_index|drop_table|remove_columns?|rename_column|rename_table|dropTable|dropColumn|renameColumn|renameTable|DeleteModel|RemoveField|RenameModel|RenameField|RemoveIndex)\b/;
const CONSTRAINT_RELAX_CODE_MIGRATION_RE =
  /\b(?:op\.drop_constraint|dropConstraint|removeConstraint|RemoveConstraint|remove_foreign_key|remove_check_constraint)\b/;

function collectAddedLineNumbersFromDiff(diffStdout) {
  const added = new Set();
  let newLine = 0;
  for (const line of diffStdout.split(/\r?\n/)) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      newLine = Number.parseInt(hunk[1], 10);
      continue;
    }
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) {
      added.add(newLine);
      newLine += 1;
    } else if (line.startsWith(" ")) {
      newLine += 1;
    }
  }
  return added;
}

function scanPythonLineStringsAndParens(raw, tripleQuote) {
  let i = 0;
  let inSingle = null;
  let tq = tripleQuote;
  let parenDelta = 0;

  while (i < raw.length) {
    const ch = raw[i];
    if (!inSingle && !tq && ch === "#") break;
    if (inSingle) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === inSingle) inSingle = null;
      i += 1;
      continue;
    }
    if (tq) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (raw.startsWith(tq, i)) {
        tq = null;
        i += 3;
        continue;
      }
      i += 1;
      continue;
    }
    if (raw.startsWith('"""', i) || raw.startsWith("'''", i)) {
      tq = raw.slice(i, i + 3);
      i += 3;
      continue;
    }
    if (ch === "'" || ch === '"') {
      inSingle = ch;
      i += 1;
      continue;
    }
    if (ch === "(") parenDelta += 1;
    else if (ch === ")") parenDelta -= 1;
    i += 1;
  }
  return { tripleQuote: tq, parenDelta };
}

function maskPythonDowngradeSpans(lines) {
  const forwardLines = [];
  const scopes = [];
  let downIndent = null;
  let downHeaderParenDepth = 0;
  let tripleQuote = null;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const raw = lines[idx];
    const trimmed = raw.trim();

    if (tripleQuote) {
      forwardLines.push(downIndent !== null ? "" : raw);
      const scanned = scanPythonLineStringsAndParens(raw, tripleQuote);
      tripleQuote = scanned.tripleQuote;
      if (downHeaderParenDepth > 0) {
        downHeaderParenDepth = Math.max(0, downHeaderParenDepth + scanned.parenDelta);
      }
      continue;
    }

    if (downHeaderParenDepth > 0) {
      forwardLines.push("");
      const scanned = scanPythonLineStringsAndParens(raw, null);
      tripleQuote = scanned.tripleQuote;
      downHeaderParenDepth = Math.max(0, downHeaderParenDepth + scanned.parenDelta);
      continue;
    }

    const indent = raw.length - raw.trimStart().length;
    if (trimmed && !trimmed.startsWith("#")) {
      while (scopes.length > 0 && indent <= scopes[scopes.length - 1].indent) {
        scopes.pop();
      }
      if (downIndent !== null && indent <= downIndent) {
        downIndent = null;
      }

      const classMatch = /^(\s*)class\s+[A-Za-z_][A-Za-z0-9_]*\b/.exec(raw);
      if (classMatch) {
        scopes.push({ kind: "class", indent: classMatch[1].length });
      } else {
        const defMatch = /^(\s*)(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(raw);
        if (defMatch) {
          const defIndent = defMatch[1].length;
          const fnName = defMatch[2];
          const insideAnyDef = scopes.some((s) => s.kind === "def");
          scopes.push({ kind: "def", indent: defIndent });
          if (downIndent === null && (fnName === "downgrade" || fnName === "down") && !insideAnyDef) {
            downIndent = defIndent;
            const scanned = scanPythonLineStringsAndParens(raw, null);
            tripleQuote = scanned.tripleQuote;
            downHeaderParenDepth = Math.max(0, scanned.parenDelta);
            forwardLines.push("");
            continue;
          }
        }
      }
    }

    forwardLines.push(downIndent !== null ? "" : raw);
    const scanned = scanPythonLineStringsAndParens(raw, null);
    tripleQuote = scanned.tripleQuote;
  }
  return forwardLines;
}

function skipJsWsAndComments(src, pos) {
  let i = pos;
  while (i < src.length) {
    const ch = src[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i += 1;
      continue;
    }
    if (ch === "/" && src[i + 1] === "/") {
      i += 2;
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i += 1;
      if (i < src.length) i += 2;
      continue;
    }
    break;
  }
  return i;
}

function skipJsString(src, pos) {
  const quote = src[pos];
  let i = pos + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    if (ch === "\n") return i;
    i += 1;
  }
  return src.length;
}

function skipJsTemplate(src, pos) {
  let i = pos + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") return i + 1;
    if (ch === "$" && src[i + 1] === "{") {
      i = skipJsBalanced(src, i + 1, "{", "}");
      continue;
    }
    i += 1;
  }
  return src.length;
}

function skipJsRegexLiteral(src, pos) {
  let i = pos + 1;
  let inClass = false;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "\n") return pos + 1;
    if (inClass) {
      if (ch === "]") inClass = false;
      i += 1;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      i += 1;
      continue;
    }
    if (ch === "/") {
      i += 1;
      while (i < src.length && /[a-z]/i.test(src[i])) i += 1;
      return i;
    }
    i += 1;
  }
  return pos + 1;
}

const JS_REGEX_PREFIX_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "in",
  "of",
  "typeof",
  "void",
  "delete",
  "await",
  "yield",
  "else",
  "do",
]);

function skipJsBalanced(src, pos, openChar, closeChar) {
  if (src[pos] !== openChar) return pos;
  let depth = 0;
  let canStartRegex = true;
  let i = pos;
  while (i < src.length) {
    const ch = src[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i += 1;
      continue;
    }
    if (ch === "/" && src[i + 1] === "/") {
      i += 2;
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i += 1;
      if (i < src.length) i += 2;
      continue;
    }
    if (ch === "/" && canStartRegex) {
      i = skipJsRegexLiteral(src, i);
      canStartRegex = false;
      continue;
    }
    if (ch === "'" || ch === '"') {
      i = skipJsString(src, i);
      canStartRegex = false;
      continue;
    }
    if (ch === "`") {
      i = skipJsTemplate(src, i);
      canStartRegex = false;
      continue;
    }
    if (ch === openChar) {
      depth += 1;
      canStartRegex = true;
      i += 1;
      continue;
    }
    if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) return i + 1;
      canStartRegex = closeChar === "}";
      i += 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      while (i < src.length && /[A-Za-z0-9_$]/.test(src[i])) i += 1;
      canStartRegex = JS_REGEX_PREFIX_KEYWORDS.has(src.slice(start, i));
      continue;
    }
    if (/[0-9]/.test(ch)) {
      while (i < src.length && /[0-9._a-fA-FxXoObBn]/.test(src[i])) i += 1;
      canStartRegex = false;
      continue;
    }
    canStartRegex = ch !== ")" && ch !== "]";
    i += 1;
  }
  return src.length;
}

function skipOptionalTsTypeAnnotation(src, pos, stopAtEquals) {
  let p = skipJsWsAndComments(src, pos);
  if (src[p] !== ":") return p;
  p += 1;
  let parenDepth = 0;
  let bracketDepth = 0;
  let angleDepth = 0;
  let braceDepth = 0;
  while (p < src.length) {
    const ch = src[p];
    if (ch === "/" && src[p + 1] === "/") {
      p += 2;
      while (p < src.length && src[p] !== "\n") p += 1;
      continue;
    }
    if (ch === "/" && src[p + 1] === "*") {
      p += 2;
      while (p < src.length && !(src[p] === "*" && src[p + 1] === "/")) p += 1;
      if (p < src.length) p += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      p = skipJsString(src, p);
      continue;
    }
    if (ch === "`") {
      p = skipJsTemplate(src, p);
      continue;
    }
    if (parenDepth === 0 && bracketDepth === 0 && angleDepth === 0 && braceDepth === 0) {
      if (stopAtEquals) {
        if (ch === "=" && src[p + 1] !== ">" && src[p + 1] !== "=") return p;
        if (ch === ";" || ch === "\n") return p;
      } else {
        if (ch === "{" || (ch === "=" && src[p + 1] === ">")) return p;
        if (ch === ";") return p;
      }
    }
    if (ch === "(") parenDepth += 1;
    else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === "[") bracketDepth += 1;
    else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === "<") angleDepth += 1;
    else if (ch === ">" && !(p > 0 && src[p - 1] === "=")) angleDepth = Math.max(0, angleDepth - 1);
    else if (ch === "{") braceDepth += 1;
    else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
    p += 1;
  }
  return p;
}

function findJsArrowExprEnd(src, startPos) {
  let p = startPos;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let lastToken = "";
  let canStartRegex = true;

  const CONTINUATION_END_TOKENS = new Set([
    "=>",
    ".",
    "?.",
    "+",
    "-",
    "*",
    "/",
    "%",
    "?",
    ":",
    "&&",
    "||",
    "??",
    ",",
    "=",
  ]);

  while (p < src.length) {
    const ch = src[p];
    if (ch === " " || ch === "\t" || ch === "\r") {
      p += 1;
      continue;
    }
    if (ch === "/" && src[p + 1] === "/") {
      p += 2;
      while (p < src.length && src[p] !== "\n") p += 1;
      continue;
    }
    if (ch === "/" && src[p + 1] === "*") {
      p += 2;
      while (p < src.length && !(src[p] === "*" && src[p + 1] === "/")) p += 1;
      if (p < src.length) p += 2;
      continue;
    }
    if (ch === "/" && canStartRegex) {
      p = skipJsRegexLiteral(src, p);
      lastToken = "lit";
      canStartRegex = false;
      continue;
    }
    if (ch === "'" || ch === '"') {
      p = skipJsString(src, p);
      lastToken = "lit";
      canStartRegex = false;
      continue;
    }
    if (ch === "`") {
      p = skipJsTemplate(src, p);
      lastToken = "lit";
      canStartRegex = false;
      continue;
    }
    if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      if (ch === ";") return p + 1;
      if (ch === "," || ch === "}") return p;
      if (ch === "\n") {
        if (!CONTINUATION_END_TOKENS.has(lastToken)) {
          const nextPos = skipJsWsAndComments(src, p + 1);
          const nextRest = src.slice(nextPos, nextPos + 3);
          const startsContinuation =
            nextRest.startsWith(".") ||
            nextRest.startsWith("?.") ||
            nextRest.startsWith("?") ||
            nextRest.startsWith(":") ||
            nextRest.startsWith("&&") ||
            nextRest.startsWith("||") ||
            nextRest.startsWith("??");
          if (!startsContinuation) {
            return p;
          }
        }
        p += 1;
        continue;
      }
    }
    if (ch === "(") {
      parenDepth += 1;
      lastToken = "(";
      canStartRegex = true;
      p += 1;
      continue;
    }
    if (ch === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      lastToken = ")";
      canStartRegex = false;
      p += 1;
      continue;
    }
    if (ch === "[") {
      bracketDepth += 1;
      lastToken = "[";
      canStartRegex = true;
      p += 1;
      continue;
    }
    if (ch === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      lastToken = "]";
      canStartRegex = false;
      p += 1;
      continue;
    }
    if (ch === "{") {
      braceDepth += 1;
      lastToken = "{";
      canStartRegex = true;
      p += 1;
      continue;
    }
    if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      lastToken = "}";
      canStartRegex = true;
      p += 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const start = p;
      while (p < src.length && /[A-Za-z0-9_$]/.test(src[p])) p += 1;
      const ident = src.slice(start, p);
      lastToken = ident;
      canStartRegex = JS_REGEX_PREFIX_KEYWORDS.has(ident);
      continue;
    }
    if (/[0-9]/.test(ch)) {
      while (p < src.length && /[0-9._a-fA-FxXoObBn]/.test(src[p])) p += 1;
      lastToken = "num";
      canStartRegex = false;
      continue;
    }
    const two = src.slice(p, p + 2);
    if (two === "=>" || two === "?." || two === "&&" || two === "||" || two === "??") {
      lastToken = two;
      canStartRegex = true;
      p += 2;
      continue;
    }
    lastToken = ch;
    canStartRegex = true;
    p += 1;
  }
  return src.length;
}

function findJsDownDeclSpan(src, pos, scopeKind) {
  const rest = src.slice(pos);
  let bodyStartMode = null; // "paren" or "expr_rhs"
  let p = pos;

  if (scopeKind === "top") {
    let m = /^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*down\b/.exec(rest);
    if (m) {
      p = skipJsWsAndComments(src, pos + m[0].length);
      if (src[p] !== "(") return null;
      bodyStartMode = "paren";
    } else {
      m = /^(?:export\s+)?(?:const|let|var)\s+down\b/.exec(rest);
      if (m) {
        p = skipOptionalTsTypeAnnotation(src, pos + m[0].length, true);
        p = skipJsWsAndComments(src, p);
        if (src[p] !== "=" || src[p + 1] === "=" || src[p + 1] === ">") return null;
        p += 1;
        bodyStartMode = "expr_rhs";
      } else {
        m = /^(?:(?:exports|module\.exports)\.)down\s*=(?![=>])/.exec(rest);
        if (m) {
          p = pos + m[0].length;
          bodyStartMode = "expr_rhs";
        }
      }
    }
  } else if (scopeKind === "class") {
    let m = /^(?:public\s+|private\s+|protected\s+)?(?:static\s+)?(?:async\s+)?down\b/.exec(rest);
    if (m) {
      const afterName = skipJsWsAndComments(src, pos + m[0].length);
      if (src[afterName] === "(") {
        p = afterName;
        bodyStartMode = "paren";
      } else {
        let eqPos = skipOptionalTsTypeAnnotation(src, pos + m[0].length, true);
        eqPos = skipJsWsAndComments(src, eqPos);
        if (src[eqPos] === "=" && src[eqPos + 1] !== "=" && src[eqPos + 1] !== ">") {
          p = eqPos + 1;
          bodyStartMode = "expr_rhs";
        }
      }
    }
  } else if (scopeKind === "export_obj") {
    let m = /^(?:async\s+)?down\b/.exec(rest);
    if (m) {
      const afterName = skipJsWsAndComments(src, pos + m[0].length);
      if (src[afterName] === "(") {
        p = afterName;
        bodyStartMode = "paren";
      } else if (src[afterName] === ":") {
        p = afterName + 1;
        bodyStartMode = "expr_rhs";
      }
    }
  }

  if (!bodyStartMode) return null;

  if (bodyStartMode === "paren") {
    p = skipJsBalanced(src, p, "(", ")");
    p = skipOptionalTsTypeAnnotation(src, p, false);
    p = skipJsWsAndComments(src, p);
    if (src[p] !== "{") return null;
    return { endPos: skipJsBalanced(src, p, "{", "}") };
  }

  // bodyStartMode === "expr_rhs"
  p = skipJsWsAndComments(src, p);
  const asyncMatch = /^async\b/.exec(src.slice(p));
  if (asyncMatch) {
    p = skipJsWsAndComments(src, p + asyncMatch[0].length);
  }
  const fnMatch = /^function\b(?:\s*\*)?(?:\s+[A-Za-z_$][A-Za-z0-9_$]*)?/.exec(src.slice(p));
  if (fnMatch) {
    p = skipJsWsAndComments(src, p + fnMatch[0].length);
    if (src[p] !== "(") return null;
    p = skipJsBalanced(src, p, "(", ")");
    p = skipOptionalTsTypeAnnotation(src, p, false);
    p = skipJsWsAndComments(src, p);
    if (src[p] !== "{") return null;
    return { endPos: skipJsBalanced(src, p, "{", "}") };
  }

  // Arrow function: (...) [: Ret] => ... OR ident => ...
  if (src[p] === "(") {
    p = skipJsBalanced(src, p, "(", ")");
    p = skipOptionalTsTypeAnnotation(src, p, false);
    p = skipJsWsAndComments(src, p);
  } else {
    const singleParam = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(p));
    if (!singleParam) return null;
    p = skipJsWsAndComments(src, p + singleParam[0].length);
  }
  if (!src.startsWith("=>", p)) return null;
  p = skipJsWsAndComments(src, p + 2);
  if (src[p] === "{") {
    return { endPos: skipJsBalanced(src, p, "{", "}") };
  }
  return { endPos: findJsArrowExprEnd(src, p) };
}

function maskRangePreservingNewlines(chars, start, end) {
  for (let i = start; i < end && i < chars.length; i += 1) {
    if (chars[i] !== "\n") chars[i] = " ";
  }
}

function maskJsTsDowngradeSpans(lines) {
  const src = lines.join("\n");
  const chars = Array.from(src);
  const braceStack = [];
  let pendingBraceKind = "other";
  let atBoundary = true;
  let canStartRegex = true;
  let i = 0;

  while (i < src.length) {
    const ch = src[i];
    if (ch === " " || ch === "\t" || ch === "\r") {
      i += 1;
      continue;
    }
    if (ch === "\n") {
      atBoundary = true;
      i += 1;
      continue;
    }
    if (ch === "/" && src[i + 1] === "/") {
      i += 2;
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i += 1;
      if (i < src.length) i += 2;
      continue;
    }
    if (ch === "/" && canStartRegex) {
      i = skipJsRegexLiteral(src, i);
      atBoundary = false;
      canStartRegex = false;
      continue;
    }
    if (ch === "'" || ch === '"') {
      i = skipJsString(src, i);
      atBoundary = false;
      canStartRegex = false;
      continue;
    }
    if (ch === "`") {
      i = skipJsTemplate(src, i);
      atBoundary = false;
      canStartRegex = false;
      continue;
    }

    if (atBoundary) {
      let scopeKind = null;
      if (braceStack.length === 0) {
        scopeKind = "top";
      } else if (braceStack.length === 1 && (braceStack[0] === "class" || braceStack[0] === "export_obj")) {
        scopeKind = braceStack[0];
      }
      if (scopeKind !== null) {
        const span = findJsDownDeclSpan(src, i, scopeKind);
        if (span) {
          maskRangePreservingNewlines(chars, i, span.endPos);
          i = span.endPos;
          atBoundary = true;
          canStartRegex = true;
          if (braceStack.length === 0) pendingBraceKind = "other";
          continue;
        }
      }
    }

    if (braceStack.length === 0) {
      if (atBoundary) {
        const exportObjMatch = /^(?:export\s+default|(?:module\.exports|exports)\s*=)(?=\s*\{)/.exec(
          src.slice(i),
        );
        if (exportObjMatch) {
          pendingBraceKind = "export_obj";
          i += exportObjMatch[0].length;
          atBoundary = false;
          canStartRegex = true;
          continue;
        }
      }
      if (/^class\b/.test(src.slice(i)) && (i === 0 || !/[A-Za-z0-9_$.]/.test(src[i - 1]))) {
        pendingBraceKind = "class";
        i += 5;
        atBoundary = false;
        canStartRegex = false;
        continue;
      }
    }

    if (ch === "{") {
      braceStack.push(braceStack.length === 0 ? pendingBraceKind : "other");
      pendingBraceKind = "other";
      atBoundary = true;
      canStartRegex = true;
      i += 1;
      continue;
    }
    if (ch === "}") {
      if (braceStack.length > 0) braceStack.pop();
      if (braceStack.length === 0) pendingBraceKind = "other";
      atBoundary = true;
      canStartRegex = true;
      i += 1;
      continue;
    }
    if (ch === ";" || ch === ",") {
      if (braceStack.length === 0) pendingBraceKind = "other";
      atBoundary = true;
      canStartRegex = true;
      i += 1;
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      while (i < src.length && /[A-Za-z0-9_$]/.test(src[i])) i += 1;
      const ident = src.slice(start, i);
      atBoundary = false;
      canStartRegex = JS_REGEX_PREFIX_KEYWORDS.has(ident);
      continue;
    }
    if (/[0-9]/.test(ch)) {
      while (i < src.length && /[0-9._a-fA-FxXoObBn]/.test(src[i])) i += 1;
      atBoundary = false;
      canStartRegex = false;
      continue;
    }
    atBoundary = false;
    canStartRegex = ch !== ")" && ch !== "]";
    i += 1;
  }

  return chars.join("").split("\n");
}

function maskRubyDowngradeSpans(lines) {
  const src = lines.join("\n");
  const chars = Array.from(src);
  const stack = [];
  const pendingHeredocs = [];
  let atStmtStart = true;
  let canStartRegex = true;
  let i = 0;
  const RUBY_REGEX_PREFIX_KEYWORDS = new Set([
    "return",
    "when",
    "if",
    "unless",
    "while",
    "until",
    "and",
    "or",
    "not",
    "in",
    "then",
    "else",
    "elsif",
    "do",
    "begin",
    "rescue",
    "ensure",
  ]);

  const isPrevDotOrColon = (idx) => {
    let k = idx - 1;
    while (k >= 0 && (src[k] === " " || src[k] === "\t")) k -= 1;
    return k >= 0 && (src[k] === "." || src[k] === ":");
  };

  const skipRubyWs = (pos) => {
    let k = pos;
    while (k < src.length && (src[k] === " " || src[k] === "\t")) k += 1;
    return k;
  };

  const popMatchingBlock = (isBrace) => {
    for (let idx = stack.length - 1; idx >= 0; idx -= 1) {
      if (stack[idx].isBrace === isBrace) {
        return stack.splice(idx, 1)[0];
      }
    }
    return null;
  };

  const findActiveReversibleParam = () => {
    for (let idx = stack.length - 1; idx >= 0; idx -= 1) {
      if (stack[idx].kind === "reversible") return stack[idx].dirParam;
    }
    return null;
  };

  while (i < src.length) {
    const ch = src[i];
    if (ch === " " || ch === "\t" || ch === "\r") {
      i += 1;
      continue;
    }
    if (ch === "\n") {
      atStmtStart = true;
      canStartRegex = true;
      i += 1;
      if (pendingHeredocs.length > 0) {
        const queue = pendingHeredocs.splice(0, pendingHeredocs.length);
        for (const hd of queue) {
          while (i < src.length) {
            let nl = src.indexOf("\n", i);
            if (nl === -1) nl = src.length;
            const rawLine = src.slice(i, nl).replace(/\r$/, "");
            const candidate = hd.allowIndent ? rawLine.trim() : rawLine;
            i = nl < src.length ? nl + 1 : src.length;
            if (candidate === hd.term) break;
          }
        }
      }
      continue;
    }
    if (ch === ";") {
      atStmtStart = true;
      canStartRegex = true;
      i += 1;
      continue;
    }
    if (ch === "<" && src[i + 1] === "<" && (i === 0 || !/[A-Za-z0-9_)\]]/.test(src[i - 1]))) {
      const hdMatch = /^<<([-~])?(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2/.exec(src.slice(i));
      if (hdMatch) {
        pendingHeredocs.push({ term: hdMatch[3], allowIndent: Boolean(hdMatch[1]) });
        i += hdMatch[0].length;
        atStmtStart = false;
        canStartRegex = false;
        continue;
      }
    }
    if (ch === "#") {
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && canStartRegex) {
      i = skipJsRegexLiteral(src, i);
      atStmtStart = false;
      canStartRegex = false;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < src.length) {
        if (src[i] === "\\") {
          i += 2;
          continue;
        }
        if (src[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      atStmtStart = false;
      canStartRegex = false;
      continue;
    }
    if (ch === "{") {
      stack.push({ kind: "other", isBrace: true, maskStart: null, dirParam: null });
      atStmtStart = true;
      canStartRegex = true;
      i += 1;
      continue;
    }
    if (ch === "}") {
      const popped = popMatchingBlock(true);
      if (popped && popped.maskStart !== null) {
        maskRangePreservingNewlines(chars, popped.maskStart, i + 1);
      }
      atStmtStart = false;
      canStartRegex = false;
      i += 1;
      continue;
    }
    if (ch === "(" || ch === "=" || ch === "|") {
      atStmtStart = true;
      canStartRegex = true;
      i += 1;
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      const wordStart = i;
      while (i < src.length && /[A-Za-z0-9_?!]/.test(src[i])) i += 1;
      const word = src.slice(wordStart, i);
      const precededByDotOrColon = isPrevDotOrColon(wordStart);

      if (!precededByDotOrColon) {
        if (word === "def") {
          const namePos = skipRubyWs(i);
          const nameMatch = /^(?:(self)\s*\.\s*)?([A-Za-z_][A-Za-z0-9_?!]*)/.exec(src.slice(namePos));
          const rawMethodName = nameMatch ? nameMatch[2] : "";
          const nameEnd = nameMatch ? namePos + nameMatch[0].length : i;
          // Setter method `def down=(val)` has `=` immediately attached to method name (no space)
          const isSetter = nameMatch !== null && src[nameEnd] === "=" && src[nameEnd + 1] !== "=" && src[nameEnd + 1] !== ">" && src[nameEnd + 1] !== "~";
          const methodName = isSetter ? `${rawMethodName}=` : rawMethodName;
          let sigPos = isSetter ? nameEnd + 1 : nameEnd;
          const afterNameWs = skipRubyWs(sigPos);
          let hadParens = false;
          if (src[afterNameWs] === "(") {
            hadParens = true;
            let pDepth = 0;
            let k = afterNameWs;
            while (k < src.length) {
              const c = src[k];
              if (c === "'" || c === '"') {
                const q = c;
                k += 1;
                while (k < src.length) {
                  if (src[k] === "\\") {
                    k += 2;
                    continue;
                  }
                  if (src[k] === q) {
                    k += 1;
                    break;
                  }
                  k += 1;
                }
                continue;
              }
              if (c === "(") pDepth += 1;
              else if (c === ")") {
                pDepth -= 1;
                if (pDepth === 0) {
                  sigPos = k + 1;
                  break;
                }
              }
              k += 1;
            }
          }
          const eqPos = skipRubyWs(sigPos);
          const isEndless =
            !isSetter &&
            (hadParens || eqPos > nameEnd) &&
            src[eqPos] === "=" &&
            src[eqPos + 1] !== "=" &&
            src[eqPos + 1] !== ">" &&
            src[eqPos + 1] !== "~";

          const insideForwardDef = stack.some((s) => s.kind === "forward_def");
          if (isEndless) {
            let p = skipRubyWs(eqPos + 1);
            let pDepth = 0;
            let bDepth = 0;
            let brDepth = 0;
            let kwDepth = 0;
            let endlessStmtStart = true;
            let endlessCanStartRegex = true;
            let lastTok = "";
            const RUBY_CONT_TOKENS = new Set(["\\", ",", ".", "+", "-", "*", "/", "&&", "||", "="]);
            while (p < src.length) {
              const c = src[p];
              if (c === " " || c === "\t" || c === "\r") {
                p += 1;
                continue;
              }
              if (c === "#") {
                while (p < src.length && src[p] !== "\n") p += 1;
                continue;
              }
              if (c === "/" && endlessCanStartRegex) {
                p = skipJsRegexLiteral(src, p);
                lastTok = "lit";
                endlessStmtStart = false;
                endlessCanStartRegex = false;
                continue;
              }
              if (c === "'" || c === '"') {
                const q = c;
                p += 1;
                while (p < src.length) {
                  if (src[p] === "\\") {
                    p += 2;
                    continue;
                  }
                  if (src[p] === q) {
                    p += 1;
                    break;
                  }
                  p += 1;
                }
                lastTok = "lit";
                endlessStmtStart = false;
                endlessCanStartRegex = false;
                continue;
              }
              if (pDepth === 0 && bDepth === 0 && brDepth === 0 && kwDepth === 0) {
                if (c === ";") break;
                if (c === "\n") {
                  if (!RUBY_CONT_TOKENS.has(lastTok)) break;
                  p += 1;
                  continue;
                }
              }
              if (c === "(") {
                pDepth += 1;
                lastTok = "(";
                endlessStmtStart = true;
                endlessCanStartRegex = true;
                p += 1;
                continue;
              }
              if (c === ")") {
                pDepth = Math.max(0, pDepth - 1);
                lastTok = ")";
                endlessStmtStart = false;
                endlessCanStartRegex = false;
                p += 1;
                continue;
              }
              if (c === "[") {
                bDepth += 1;
                lastTok = "[";
                endlessStmtStart = true;
                endlessCanStartRegex = true;
                p += 1;
                continue;
              }
              if (c === "]") {
                bDepth = Math.max(0, bDepth - 1);
                lastTok = "]";
                endlessStmtStart = false;
                endlessCanStartRegex = false;
                p += 1;
                continue;
              }
              if (c === "{") {
                brDepth += 1;
                lastTok = "{";
                endlessStmtStart = true;
                endlessCanStartRegex = true;
                p += 1;
                continue;
              }
              if (c === "}") {
                brDepth = Math.max(0, brDepth - 1);
                lastTok = "}";
                endlessStmtStart = false;
                endlessCanStartRegex = false;
                p += 1;
                continue;
              }
              if (/[A-Za-z_]/.test(c)) {
                const ws = p;
                while (p < src.length && /[A-Za-z0-9_?!]/.test(src[p])) p += 1;
                const w = src.slice(ws, p);
                if (!isPrevDotOrColon(ws)) {
                  if (w === "begin" || w === "case" || w === "for" || w === "do" || w === "class" || w === "module") {
                    kwDepth += 1;
                  } else if ((w === "if" || w === "unless" || w === "while" || w === "until") && endlessStmtStart) {
                    kwDepth += 1;
                  } else if (w === "end" && kwDepth > 0) {
                    kwDepth -= 1;
                  }
                }
                lastTok = w;
                endlessStmtStart = w === "then" || w === "else" || w === "do";
                endlessCanStartRegex = RUBY_REGEX_PREFIX_KEYWORDS.has(w);
                continue;
              }
              if (/[0-9]/.test(c)) {
                while (p < src.length && /[0-9._a-fA-FxXoObB]/.test(src[p])) p += 1;
                lastTok = "num";
                endlessStmtStart = false;
                endlessCanStartRegex = false;
                continue;
              }
              const two = src.slice(p, p + 2);
              if (two === "&&" || two === "||") {
                lastTok = two;
                endlessStmtStart = true;
                endlessCanStartRegex = true;
                p += 2;
                continue;
              }
              lastTok = c;
              endlessStmtStart = c === ";" || c === "=" || c === "|";
              endlessCanStartRegex = true;
              p += 1;
            }
            if (methodName === "down" && !insideForwardDef) {
              maskRangePreservingNewlines(chars, wordStart, p);
            }
            i = p;
            atStmtStart = false;
            canStartRegex = false;
            continue;
          }

          if (methodName === "down" && !insideForwardDef) {
            stack.push({ kind: "down_def", isBrace: false, maskStart: wordStart, dirParam: null });
          } else {
            stack.push({ kind: "forward_def", isBrace: false, maskStart: null, dirParam: null });
          }
          i = isSetter ? nameEnd + 1 : nameEnd;
          atStmtStart = false;
          continue;
        }

        if (word === "reversible") {
          const nextPos = skipRubyWs(i);
          const doMatch = /^do\b(?:\s*\|\s*([A-Za-z_][A-Za-z0-9_]*)\s*\|)?/.exec(src.slice(nextPos));
          if (doMatch) {
            stack.push({
              kind: "reversible",
              isBrace: false,
              maskStart: null,
              dirParam: doMatch[1] ?? "dir",
            });
            i = nextPos + doMatch[0].length;
            atStmtStart = true;
            continue;
          }
          const braceMatch = /^\{\s*(?:\|\s*([A-Za-z_][A-Za-z0-9_]*)\s*\|)?/.exec(src.slice(nextPos));
          if (braceMatch) {
            stack.push({
              kind: "reversible",
              isBrace: true,
              maskStart: null,
              dirParam: braceMatch[1] ?? "dir",
            });
            i = nextPos + braceMatch[0].length;
            atStmtStart = true;
            continue;
          }
        }

        const activeRevParam = findActiveReversibleParam();
        if (activeRevParam && (word === activeRevParam || word === "dir")) {
          const dirDownMatch = /^\s*\.\s*down\b\s*(do\b(?:\s*\|[^|]*\|)?|\{)/.exec(src.slice(i));
          if (dirDownMatch) {
            const isBrace = dirDownMatch[1] === "{";
            stack.push({
              kind: "dir_down",
              isBrace,
              maskStart: wordStart,
              dirParam: null,
            });
            i += dirDownMatch[0].length;
            atStmtStart = true;
            continue;
          }
        }

        if (word === "class" || word === "module" || word === "case" || word === "for" || word === "begin") {
          stack.push({ kind: word, isBrace: false, maskStart: null, dirParam: null });
          atStmtStart = false;
          continue;
        }

        if (word === "do") {
          stack.push({ kind: "other_do", isBrace: false, maskStart: null, dirParam: null });
          atStmtStart = true;
          continue;
        }

        if ((word === "if" || word === "unless" || word === "while" || word === "until") && atStmtStart) {
          stack.push({ kind: "other_kw", isBrace: false, maskStart: null, dirParam: null });
          atStmtStart = false;
          continue;
        }

        if (word === "end") {
          const popped = popMatchingBlock(false);
          if (popped && popped.maskStart !== null) {
            maskRangePreservingNewlines(chars, popped.maskStart, i);
          }
          atStmtStart = false;
          continue;
        }

        if (word === "then" || word === "else") {
          atStmtStart = true;
          canStartRegex = true;
          continue;
        }
      }

      atStmtStart = false;
      canStartRegex = !precededByDotOrColon && RUBY_REGEX_PREFIX_KEYWORDS.has(word);
      continue;
    }

    if (/[0-9]/.test(ch)) {
      while (i < src.length && /[0-9._a-fA-FxXoObB]/.test(src[i])) i += 1;
      atStmtStart = false;
      canStartRegex = false;
      continue;
    }

    atStmtStart = false;
    canStartRegex = ch !== ")" && ch !== "]";
    i += 1;
  }

  return chars.join("").split("\n");
}

function buildLineStartOffsets(lines) {
  const offsets = new Array(lines.length);
  let pos = 0;
  for (let i = 0; i < lines.length; i += 1) {
    offsets[i] = pos;
    pos += lines[i].length + 1;
  }
  return offsets;
}

function charOffsetToLineNo(lineOffsets, offset) {
  let lo = 0;
  let hi = lineOffsets.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineOffsets[mid] <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  return Math.max(1, hi + 1);
}

function rangeHasAddedLine(startLine, endLine, addedLineNos) {
  for (let ln = startLine; ln <= endLine; ln += 1) {
    if (addedLineNos.has(ln)) return true;
  }
  return false;
}

function isOffsetInsideLineComment(text, offset, lang) {
  const lineStart = text.lastIndexOf("\n", offset - 1) + 1;
  const prefix = text.slice(lineStart, offset);
  let inStr = null;
  for (let i = 0; i < prefix.length; i += 1) {
    const ch = prefix[i];
    if (inStr) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === inStr) inStr = null;
      continue;
    }
    if ((lang === "py" || lang === "rb") && ch === "#") return true;
    if (lang === "js" && ch === "/" && prefix[i + 1] === "/") return true;
    if (ch === "'" || ch === '"' || (lang === "js" && ch === "`")) {
      inStr = ch;
    }
  }
  return false;
}

function findMatchingCallCloseParen(text, openParenIdx, lang) {
  const limit = Math.min(text.length, openParenIdx + 32768);
  let depth = 0;
  let canStartRegex = true;
  let i = openParenIdx;
  while (i < limit) {
    const ch = text[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i += 1;
      continue;
    }
    if ((lang === "py" || lang === "rb") && ch === "#") {
      while (i < limit && text[i] !== "\n") i += 1;
      continue;
    }
    if (lang === "js" && ch === "/" && text[i + 1] === "/") {
      while (i < limit && text[i] !== "\n") i += 1;
      continue;
    }
    if (lang === "js" && ch === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < limit && !(text[i] === "*" && text[i + 1] === "/")) i += 1;
      if (i < limit) i += 2;
      continue;
    }
    if (lang === "js" && ch === "/" && canStartRegex) {
      i = skipJsRegexLiteral(text, i);
      canStartRegex = false;
      continue;
    }
    if (lang === "py" && (text.startsWith('"""', i) || text.startsWith("'''", i))) {
      const tq = text.slice(i, i + 3);
      i += 3;
      while (i < limit) {
        if (text[i] === "\\") {
          i += 2;
          continue;
        }
        if (text.startsWith(tq, i)) {
          i += 3;
          break;
        }
        i += 1;
      }
      canStartRegex = false;
      continue;
    }
    if (lang === "js" && ch === "`") {
      i = skipJsTemplate(text, i);
      canStartRegex = false;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < limit) {
        if (text[i] === "\\") {
          i += 2;
          continue;
        }
        if (text[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      canStartRegex = false;
      continue;
    }
    if (ch === "(") {
      depth += 1;
      canStartRegex = true;
      i += 1;
      continue;
    }
    if (ch === ")") {
      depth -= 1;
      if (depth === 0) return i;
      canStartRegex = false;
      i += 1;
      continue;
    }
    if (lang === "js" && /[A-Za-z_$]/.test(ch)) {
      const start = i;
      while (i < limit && /[A-Za-z0-9_$]/.test(text[i])) i += 1;
      canStartRegex = JS_REGEX_PREFIX_KEYWORDS.has(text.slice(start, i));
      continue;
    }
    if (lang === "js" && /[0-9]/.test(ch)) {
      while (i < limit && /[0-9._a-fA-FxXoObBn]/.test(text[i])) i += 1;
      canStartRegex = false;
      continue;
    }
    canStartRegex = ch !== ")" && ch !== "]";
    i += 1;
  }
  return -1;
}

function extractSqlStringsFromCallArgs(argsText, lang, isRunSql) {
  const args = [];
  let start = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let i = 0;
  while (i < argsText.length) {
    const ch = argsText[i];
    if ((lang === "py" || lang === "rb") && ch === "#") {
      while (i < argsText.length && argsText[i] !== "\n") i += 1;
      continue;
    }
    if (lang === "js" && ch === "/" && argsText[i + 1] === "/") {
      while (i < argsText.length && argsText[i] !== "\n") i += 1;
      continue;
    }
    if (lang === "js" && ch === "/" && argsText[i + 1] === "*") {
      i += 2;
      while (i < argsText.length && !(argsText[i] === "*" && argsText[i + 1] === "/")) i += 1;
      if (i < argsText.length) i += 2;
      continue;
    }
    if (lang === "py" && (argsText.startsWith('"""', i) || argsText.startsWith("'''", i))) {
      const tq = argsText.slice(i, i + 3);
      i += 3;
      while (i < argsText.length) {
        if (argsText[i] === "\\") {
          i += 2;
          continue;
        }
        if (argsText.startsWith(tq, i)) {
          i += 3;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (lang === "js" && ch === "`") {
      i = skipJsTemplate(argsText, i);
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < argsText.length) {
        if (argsText[i] === "\\") {
          i += 2;
          continue;
        }
        if (argsText[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "(") parenDepth += 1;
    else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === "[") bracketDepth += 1;
    else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === "{") braceDepth += 1;
    else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
    else if (ch === "," && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      args.push(argsText.slice(start, i));
      start = i + 1;
    }
    i += 1;
  }
  args.push(argsText.slice(start));

  const sqlTexts = [];
  let positionalIdx = 0;
  for (const rawArg of args) {
    const trimmedArg = rawArg.trim();
    if (!trimmedArg) continue;
    if (isRunSql) {
      const kwMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)/.exec(trimmedArg);
      if (kwMatch) {
        if (kwMatch[1] === "reverse_sql") continue;
      } else {
        const thisPos = positionalIdx;
        positionalIdx += 1;
        if (thisPos === 1) continue;
      }
    }
    const pieces = [];
    let p = 0;
    while (p < rawArg.length) {
      const ch = rawArg[p];
      if ((lang === "py" || lang === "rb") && ch === "#") {
        while (p < rawArg.length && rawArg[p] !== "\n") p += 1;
        continue;
      }
      if (lang === "js" && ch === "/" && rawArg[p + 1] === "/") {
        while (p < rawArg.length && rawArg[p] !== "\n") p += 1;
        continue;
      }
      if (lang === "js" && ch === "/" && rawArg[p + 1] === "*") {
        p += 2;
        while (p < rawArg.length && !(rawArg[p] === "*" && rawArg[p + 1] === "/")) p += 1;
        if (p < rawArg.length) p += 2;
        continue;
      }
      if (lang === "py" && (rawArg.startsWith('"""', p) || rawArg.startsWith("'''", p))) {
        const tq = rawArg.slice(p, p + 3);
        p += 3;
        let val = "";
        while (p < rawArg.length) {
          if (rawArg[p] === "\\" && p + 1 < rawArg.length) {
            val += rawArg[p + 1] === "n" ? "\n" : rawArg[p + 1];
            p += 2;
            continue;
          }
          if (rawArg.startsWith(tq, p)) {
            p += 3;
            break;
          }
          val += rawArg[p];
          p += 1;
        }
        pieces.push(val);
        continue;
      }
      if (lang === "js" && ch === "`") {
        p += 1;
        let val = "";
        while (p < rawArg.length) {
          if (rawArg[p] === "\\" && p + 1 < rawArg.length) {
            val += rawArg[p + 1] === "n" ? "\n" : rawArg[p + 1];
            p += 2;
            continue;
          }
          if (rawArg[p] === "`") {
            p += 1;
            break;
          }
          if (rawArg[p] === "$" && rawArg[p + 1] === "{") {
            p = skipJsBalanced(rawArg, p + 1, "{", "}");
            val += " _expr_ ";
            continue;
          }
          val += rawArg[p];
          p += 1;
        }
        pieces.push(val);
        continue;
      }
      if (ch === "'" || ch === '"') {
        const quote = ch;
        p += 1;
        let val = "";
        while (p < rawArg.length) {
          if (rawArg[p] === "\\" && p + 1 < rawArg.length) {
            val += rawArg[p + 1] === "n" ? "\n" : rawArg[p + 1];
            p += 2;
            continue;
          }
          if (rawArg[p] === quote) {
            p += 1;
            break;
          }
          val += rawArg[p];
          p += 1;
        }
        pieces.push(val);
        continue;
      }
      p += 1;
    }
    if (pieces.length > 0) {
      sqlTexts.push(pieces.join(""));
    }
  }
  return sqlTexts;
}

function inspectCodeMigrationDestructiveOps(
  repoDir,
  baseSha,
  headSha,
  relPath,
  { allowConstraintRelaxation = false } = {},
) {
  const diffRes = runGit(
    repoDir,
    ["-c", "diff.external=", "diff", "--no-ext-diff", "--no-textconv", "-U0", `${baseSha}..${headSha}`, "--", relPath],
    { allowFail: true },
  );
  if (!diffRes.ok) return [];
  const afterRaw = readCommittedText(repoDir, headSha, relPath);
  if (afterRaw === null) return [];

  const addedLineNos = collectAddedLineNumbersFromDiff(diffRes.stdout);
  if (addedLineNos.size === 0) return [];

  const lines = afterRaw.replace(/\r\n?/g, "\n").split("\n");
  let lang = "other";
  let forwardLines = lines;
  if (/\.py$/i.test(relPath)) {
    lang = "py";
    forwardLines = maskPythonDowngradeSpans(lines);
  } else if (/\.[mc]?[jt]s$/i.test(relPath)) {
    lang = "js";
    forwardLines = maskJsTsDowngradeSpans(lines);
  } else if (/\.rb$/i.test(relPath)) {
    lang = "rb";
    forwardLines = maskRubyDowngradeSpans(lines);
  }

  const hits = [];
  for (let idx = 0; idx < forwardLines.length; idx += 1) {
    const lineNo = idx + 1;
    if (!addedLineNos.has(lineNo)) continue;
    const code = forwardLines[idx].trim();
    if (!code || code.startsWith("#") || code.startsWith("//") || code.startsWith("*")) continue;

    const m = DESTRUCTIVE_CODE_MIGRATION_RE.exec(code);
    if (m) hits.push(m[0]);

    if (!allowConstraintRelaxation) {
      const cm = CONSTRAINT_RELAX_CODE_MIGRATION_RE.exec(code);
      if (cm) hits.push(cm[0]);
    }

    if (/\bop\.alter_column\s*\(/.test(code)) {
      const windowText = forwardLines.slice(idx, Math.min(forwardLines.length, idx + 8)).join(" ");
      if (/\bnullable\s*=\s*False\b/.test(windowText)) {
        hits.push("op.alter_column(nullable=False)");
      }
      if (/\bnew_column_name\s*=/.test(windowText)) {
        hits.push("op.alter_column(new_column_name=...)");
      }
    }

    if (/\bchange_column_null\b/.test(code) && /,\s*false\b/i.test(code)) {
      hits.push("change_column_null(..., false)");
    }

    if (lang === "rb" && /\bexecute\s+['"]/.test(code)) {
      const litMatches = code.matchAll(/(?:'([^']*)'|"([^"]*)")/g);
      for (const lm of litMatches) {
        const sqlText = lm[1] ?? lm[2] ?? "";
        if (!sqlText) continue;
        for (const stmt of splitSqlStatements(stripSqlCommentsAndLiterals(sqlText))) {
          if (classifySqlStatementForExpand(stmt, { allowConstraintRelaxation }) === "destructive") {
            hits.push(`raw SQL (${stmt.slice(0, 60)})`);
          }
        }
      }
    }
  }

  const forwardText = forwardLines.join("\n");
  const lineOffsets = buildLineStartOffsets(forwardLines);
  const rawSqlCallRe = /\b(op\.execute|RunSQL|queryRunner\.query|knex\.raw|execute)\s*\(/g;
  for (const callMatch of forwardText.matchAll(rawSqlCallRe)) {
    const callIdx = callMatch.index ?? 0;
    if (isOffsetInsideLineComment(forwardText, callIdx, lang)) continue;
    const openParenIdx = callIdx + callMatch[0].length - 1;
    const closeParenIdx = findMatchingCallCloseParen(forwardText, openParenIdx, lang);
    if (closeParenIdx === -1) continue;
    const startLine = charOffsetToLineNo(lineOffsets, callIdx);
    const endLine = charOffsetToLineNo(lineOffsets, closeParenIdx);
    if (!rangeHasAddedLine(startLine, endLine, addedLineNos)) continue;

    const argsText = forwardText.slice(openParenIdx + 1, closeParenIdx);
    const sqlTexts = extractSqlStringsFromCallArgs(argsText, lang, callMatch[1] === "RunSQL");
    for (const sqlText of sqlTexts) {
      for (const stmt of splitSqlStatements(stripSqlCommentsAndLiterals(sqlText))) {
        if (classifySqlStatementForExpand(stmt, { allowConstraintRelaxation }) === "destructive") {
          hits.push(`raw SQL (${stmt.slice(0, 60)})`);
        }
      }
    }
  }

  if (lang === "rb") {
    for (let idx = 0; idx < forwardLines.length; idx += 1) {
      const hdMatch = /\bexecute\s*<<[-~]?['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?/.exec(forwardLines[idx]);
      if (!hdMatch) continue;
      if (isOffsetInsideLineComment(forwardLines[idx], hdMatch.index, "rb")) continue;
      const terminator = hdMatch[1];
      const bodyLines = [];
      let endIdx = idx;
      for (let j = idx + 1; j < Math.min(forwardLines.length, idx + 120); j += 1) {
        if (forwardLines[j].trim() === terminator) {
          endIdx = j;
          break;
        }
        bodyLines.push(forwardLines[j]);
        endIdx = j;
      }
      if (!rangeHasAddedLine(idx + 1, endIdx + 1, addedLineNos)) continue;
      for (const stmt of splitSqlStatements(stripSqlCommentsAndLiterals(bodyLines.join("\n")))) {
        if (classifySqlStatementForExpand(stmt, { allowConstraintRelaxation }) === "destructive") {
          hits.push(`raw SQL (${stmt.slice(0, 60)})`);
        }
      }
    }
  }

  return hits;
}

function classifyReleasedContractPath(repoDir, baseSha, headSha, relPath) {
  const norm = normalizePosixPath(relPath);
  for (const matcher of RELEASED_CONTRACT_MATCHERS) {
    if (matcher.re.test(norm)) {
      return matcher.kind;
    }
  }
  if (/(?:^|\/)package\.json$/i.test(norm)) {
    const pkg = inspectPackageJsonContractDiff(repoDir, baseSha, headSha, norm);
    if (pkg.touchedContract) return "exported_sdk_entrypoint";
  }
  if (/\.sql$/i.test(norm) && sqlDiffContainsDdl(repoDir, baseSha, headSha, norm)) {
    return "ddl";
  }
  return null;
}

class GateError extends Error {
  constructor(exitCode, message) {
    super(message);
    this.exitCode = exitCode;
  }
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isFiniteNonNegative(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isNonNegativeInteger(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function assertHexSha(value, label, maxHexLen = 64) {
  if (typeof value !== "string" || !HEX_SHA_RE.test(value) || value.length > maxHexLen) {
    throw new GateError(
      2,
      `${label} must be a strict 7-${maxHexLen} character hex commit SHA/OID (got ${JSON.stringify(value)})`,
    );
  }
}

function detectRepoObjectFormat(repoDir) {
  const res = runGit(repoDir, ["rev-parse", "--show-object-format"], { allowFail: true });
  const fmt = res.ok ? res.stdout.trim().toLowerCase() : "sha1";
  if (fmt === "sha256") {
    return { format: "sha256", maxHexLen: 64 };
  }
  return { format: "sha1", maxHexLen: 40 };
}

function cleanEnv() {
  const env = { ...process.env };
  for (const key of GIT_ENV_LEAKS) {
    delete env[key];
  }
  for (const key of Object.keys(env)) {
    if (key.startsWith("GIT_CONFIG_KEY_") || key.startsWith("GIT_CONFIG_VALUE_")) {
      delete env[key];
    }
  }
  return env;
}

function runGit(repoDir, args, { allowFail = false } = {}) {
  const fullArgs = ["-c", "core.quotepath=false", "-c", "core.fsmonitor=false", ...args];
  try {
    return {
      ok: true,
      stdout: execFileSync("git", fullArgs, {
        cwd: repoDir,
        env: cleanEnv(),
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      }),
      stderr: "",
    };
  } catch (err) {
    if (allowFail) {
      return {
        ok: false,
        stdout: String(err.stdout ?? ""),
        stderr: String(err.stderr ?? err.message ?? ""),
      };
    }
    throw new GateError(1, `git ${args.join(" ")} failed: ${String(err.stderr ?? err.message ?? err).trim()}`);
  }
}

function runGitBuffer(repoDir, args, { input } = {}) {
  const fullArgs = ["-c", "core.quotepath=false", "-c", "core.fsmonitor=false", ...args];
  try {
    return execFileSync("git", fullArgs, {
      cwd: repoDir,
      env: cleanEnv(),
      input,
      maxBuffer: 64 * 1024 * 1024,
      stdio: [input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
    });
  } catch (err) {
    throw new GateError(1, `git ${args.join(" ")} failed: ${String(err.stderr ?? err.message ?? err).trim()}`);
  }
}

function parseCli(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: false,
      strict: true,
      options: {
        ledger: { type: "string" },
        batch: { type: "string" },
        repo: { type: "string" },
        "candidate-sha": { type: "string" },
        "allow-historical-sha": { type: "boolean", default: false },
        "pass3-receipt": { type: "string" },
        "check-legacy-pattern": { type: "string", multiple: true },
        "include-docs": { type: "boolean", default: false },
        "fail-on-truncated": { type: "boolean", default: false },
        "quarantine-allowlist": { type: "string" },
        "now-utc": { type: "string" },
        format: { type: "string", default: "json" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    throw new GateError(2, `Invalid CLI arguments: ${err.message}`);
  }

  const { values } = parsed;
  if (values.help) {
    return { help: true };
  }

  const format = values.format ?? "json";
  if (format !== "json" && format !== "text") {
    throw new GateError(2, `Invalid --format "${format}" (expected "json" or "text")`);
  }

  if (!isNonEmptyString(values.ledger)) {
    throw new GateError(2, "Missing required --ledger <path>");
  }
  if (values.batch !== undefined && !isNonEmptyString(values.batch)) {
    throw new GateError(2, "Missing required --batch <BATCH-ID>");
  }

  const nowIso = values["now-utc"] ?? new Date().toISOString();
  const nowMs = parseStrictRfc3339Ms(nowIso, "--now-utc");

  const repoDir = resolve(values.repo ?? process.cwd());
  if (!existsSync(repoDir) || !statSync(repoDir).isDirectory()) {
    throw new GateError(2, `Repository directory does not exist: ${repoDir}`);
  }
  const gitCheck = runGit(repoDir, ["rev-parse", "--is-inside-work-tree"], { allowFail: true });
  if (!gitCheck.ok || gitCheck.stdout.trim() !== "true") {
    throw new GateError(2, `Not a git worktree: ${repoDir}`);
  }
  const topLevelRes = runGit(repoDir, ["rev-parse", "--show-toplevel"]);
  const repoRoot = canonicalRealpath(topLevelRes.stdout.trim());
  const objectFormat = detectRepoObjectFormat(repoRoot);

  if (values["candidate-sha"] !== undefined && values["allow-historical-sha"]) {
    throw new GateError(2, "Cannot combine --candidate-sha with --allow-historical-sha");
  }
  const candidateSha =
    values["candidate-sha"] !== undefined ? values["candidate-sha"].trim() : null;
  if (candidateSha !== null) {
    assertHexSha(candidateSha, "--candidate-sha", objectFormat.maxHexLen);
  }

  const patterns = (values["check-legacy-pattern"] ?? []).map((raw) => compilePattern(raw));

  return {
    help: false,
    ledgerPath: resolve(values.ledger),
    batchId: values.batch ? values.batch.trim() : null,
    repoDir: repoRoot,
    objectFormat,
    candidateSha,
    allowHistoricalSha: Boolean(values["allow-historical-sha"]),
    pass3ReceiptPath: values["pass3-receipt"] ? resolve(values["pass3-receipt"]) : null,
    patterns,
    includeDocs: Boolean(values["include-docs"]),
    failOnTruncated: Boolean(values["fail-on-truncated"]),
    quarantineAllowlistPath: values["quarantine-allowlist"]
      ? resolve(values["quarantine-allowlist"])
      : null,
    nowIso,
    nowMs,
    format,
  };
}

const VALID_REGEX_FLAGS_RE = /^[dgimsuy]*$/;
const MAX_REGEX_PATTERN_LENGTH = 2048;
const MAX_REGEX_LINE_LENGTH = 16_384;

function makeCharSet(fill = 0) {
  const set = new Uint8Array(129);
  if (fill) set.fill(1);
  return set;
}

function addCodeToSet(set, code, ignoreCase) {
  if (code < 0) return;
  if (code >= 128) {
    set[128] = 1;
    return;
  }
  set[code] = 1;
  if (ignoreCase) {
    if (code >= 65 && code <= 90) set[code + 32] = 1;
    else if (code >= 97 && code <= 122) set[code - 32] = 1;
  }
}

function addRangeToSet(set, startCode, endCode, ignoreCase) {
  const hi = Math.min(endCode, 127);
  for (let c = Math.max(0, startCode); c <= hi; c += 1) {
    addCodeToSet(set, c, ignoreCase);
  }
  if (endCode >= 128) {
    set[128] = 1;
  }
}

function unionCharSets(target, source) {
  for (let i = 0; i < 129; i += 1) {
    if (source[i]) target[i] = 1;
  }
}

function charSetsOverlap(a, b) {
  for (let i = 0; i < 129; i += 1) {
    if (a[i] && b[i]) return true;
  }
  return false;
}

function invertCharSet(set) {
  const out = new Uint8Array(129);
  for (let i = 0; i < 128; i += 1) {
    out[i] = set[i] ? 0 : 1;
  }
  out[128] = 1;
  return out;
}

function addWordClass(set) {
  addRangeToSet(set, 48, 57, false);
  addRangeToSet(set, 65, 90, false);
  addRangeToSet(set, 97, 122, false);
  set[95] = 1;
}

function addSpaceClass(set) {
  for (const c of [9, 10, 11, 12, 13, 32]) set[c] = 1;
  set[128] = 1;
}

function findUnsafeRegexReason(body, flags) {
  if (flags.includes("v")) {
    return "regex v-flag (unicodeSets) is not allowed in --check-legacy-pattern";
  }
  if (body.length > MAX_REGEX_PATTERN_LENGTH) {
    return `regex pattern exceeds ${MAX_REGEX_PATTERN_LENGTH}-character safety cap`;
  }
  const ignoreCase = flags.includes("i");
  const dotAll = flags.includes("s");
  let pos = 0;
  let unsafeReason = null;
  let lookaroundDepth = 0;

  function fail(reason) {
    if (!unsafeReason) unsafeReason = reason;
  }

  function readEscapeInClass() {
    // Assumes body[pos] === '\\'
    pos += 1;
    if (pos >= body.length) return { kind: "char", code: 92 };
    const ch = body[pos];
    pos += 1;
    if (ch === "d" || ch === "D" || ch === "w" || ch === "W" || ch === "s" || ch === "S") {
      return { kind: "shorthand", ch };
    }
    if (ch === "p" || ch === "P") {
      if (body[pos] === "{") {
        const close = body.indexOf("}", pos + 1);
        if (close !== -1) pos = close + 1;
      }
      return { kind: "any" };
    }
    if (ch === "n") return { kind: "char", code: 10 };
    if (ch === "r") return { kind: "char", code: 13 };
    if (ch === "t") return { kind: "char", code: 9 };
    if (ch === "f") return { kind: "char", code: 12 };
    if (ch === "v") return { kind: "char", code: 11 };
    if (ch === "0") return { kind: "char", code: 0 };
    if (ch === "x" && /^[0-9a-fA-F]{2}/.test(body.slice(pos, pos + 2))) {
      const code = Number.parseInt(body.slice(pos, pos + 2), 16);
      pos += 2;
      return { kind: "char", code };
    }
    if (ch === "u") {
      if (body[pos] === "{") {
        const close = body.indexOf("}", pos + 1);
        if (close !== -1) {
          const code = Number.parseInt(body.slice(pos + 1, close), 16);
          pos = close + 1;
          return { kind: "char", code: Number.isFinite(code) ? code : 128 };
        }
      } else if (/^[0-9a-fA-F]{4}/.test(body.slice(pos, pos + 4))) {
        const code = Number.parseInt(body.slice(pos, pos + 4), 16);
        pos += 4;
        return { kind: "char", code };
      }
    }
    return { kind: "char", code: ch.charCodeAt(0) };
  }

  function applyShorthand(set, ch) {
    if (ch === "d") {
      addRangeToSet(set, 48, 57, false);
    } else if (ch === "D") {
      const d = makeCharSet();
      addRangeToSet(d, 48, 57, false);
      unionCharSets(set, invertCharSet(d));
    } else if (ch === "w") {
      addWordClass(set);
    } else if (ch === "W") {
      const w = makeCharSet();
      addWordClass(w);
      unionCharSets(set, invertCharSet(w));
    } else if (ch === "s") {
      addSpaceClass(set);
    } else if (ch === "S") {
      const s = makeCharSet();
      addSpaceClass(s);
      unionCharSets(set, invertCharSet(s));
    }
  }

  function parseCharClass() {
    // Assumes body[pos] === '['
    pos += 1;
    let negated = false;
    if (body[pos] === "^") {
      negated = true;
      pos += 1;
    }
    const set = makeCharSet();
    while (pos < body.length) {
      if (body[pos] === "]") {
        pos += 1;
        break;
      }
      let startToken;
      if (body[pos] === "\\") {
        startToken = readEscapeInClass();
      } else {
        startToken = { kind: "char", code: body.charCodeAt(pos) };
        pos += 1;
      }
      if (
        startToken.kind === "char" &&
        body[pos] === "-" &&
        pos + 1 < body.length &&
        body[pos + 1] !== "]"
      ) {
        pos += 1;
        const endToken =
          body[pos] === "\\"
            ? readEscapeInClass()
            : { kind: "char", code: body.charCodeAt(pos++) };
        if (endToken.kind === "char") {
          addRangeToSet(set, startToken.code, endToken.code, ignoreCase);
        } else {
          set.fill(1);
        }
      } else if (startToken.kind === "char") {
        addCodeToSet(set, startToken.code, ignoreCase);
      } else if (startToken.kind === "shorthand") {
        applyShorthand(set, startToken.ch);
      } else {
        set.fill(1);
      }
    }
    return negated ? invertCharSet(set) : set;
  }

  function parseQuantifier() {
    if (pos >= body.length) return null;
    const ch = body[pos];
    let q = null;
    if (ch === "*") {
      pos += 1;
      q = { min: 0, max: Infinity };
    } else if (ch === "+") {
      pos += 1;
      q = { min: 1, max: Infinity };
    } else if (ch === "?") {
      pos += 1;
      q = { min: 0, max: 1 };
    } else if (ch === "{") {
      const m = /^\{(\d+)(?:,(\d*))?\}/.exec(body.slice(pos));
      if (m) {
        pos += m[0].length;
        const min = Number.parseInt(m[1], 10);
        const max =
          m[2] === undefined ? min : m[2] === "" ? Infinity : Number.parseInt(m[2], 10);
        q = { min, max };
      }
    }
    if (q && body[pos] === "?") {
      pos += 1; // lazy modifier
    }
    return q;
  }

  function parseAtom() {
    const ch = body[pos];
    if (ch === "(") {
      pos += 1;
      let isLookaround = false;
      if (body[pos] === "?") {
        pos += 1;
        if (body[pos] === ":" || body[pos] === "=" || body[pos] === "!") {
          isLookaround = body[pos] === "=" || body[pos] === "!";
          pos += 1;
        } else if (body[pos] === "<") {
          pos += 1;
          if (body[pos] === "=" || body[pos] === "!") {
            isLookaround = true;
            pos += 1;
          } else {
            const close = body.indexOf(">", pos);
            if (close !== -1) pos = close + 1;
          }
        } else if (/^(?:[ims]+(?:-[ims]+)?|-[ims]+):/.test(body.slice(pos))) {
          // Inline modifier groups (?ims-ims:...) are rejected fail-closed before RegExp compilation (Node 22/24+ parity)
          fail("unsafe inline regex modifier group (?i:...) is not allowed; use top-level /pattern/i flags");
          const colon = body.indexOf(":", pos);
          if (colon !== -1) pos = colon + 1;
        }
      }
      if (isLookaround) {
        lookaroundDepth += 1;
        if (lookaroundDepth > 1) {
          fail("unsafe nested lookaround may cause catastrophic backtracking (ReDoS)");
        }
      }
      const inner = parseAlternation(true);
      if (isLookaround) {
        lookaroundDepth -= 1;
      }
      if (body[pos] === ")") pos += 1;
      const altInfo = inspectAlternationAmbiguity(inner.branches);
      if (altInfo.multiNullable) {
        fail("unsafe redundant nullable alternation may cause catastrophic backtracking (ReDoS)");
      }
      if (isLookaround) {
        return {
          isAnchor: true,
          isLookaround: true,
          hasLookaround: true,
          isSimpleCharSet: false,
          isBackref: false,
          nullable: true,
          firstSet: makeCharSet(),
          hasVariableQuantifier: inner.hasVariableQuantifier || altInfo.ambiguous,
          hasUnboundedQuantifier: inner.hasUnboundedQuantifier,
          hasBackref: inner.hasBackref,
          isAlternation: false,
          branches: [],
          leadingUnboundedSets: [],
          trailingUnboundedSets: [],
        };
      }
      const groupLeading = [...inner.leadingUnboundedSets];
      const groupTrailing = [...inner.trailingUnboundedSets];
      if (altInfo.ambiguous) {
        const choiceEntry = {
          set: inner.firstSet,
          weight: inner.branches.length,
          isHigh: false,
        };
        addChainEntry(groupLeading, choiceEntry);
        addChainEntry(groupTrailing, choiceEntry);
      }
      return {
        isAnchor: false,
        isLookaround: false,
        hasLookaround: inner.hasLookaround,
        isSimpleCharSet: false,
        isBackref: false,
        nullable: inner.nullable,
        firstSet: inner.firstSet,
        hasVariableQuantifier: inner.hasVariableQuantifier || altInfo.ambiguous,
        hasUnboundedQuantifier: inner.hasUnboundedQuantifier,
        hasBackref: inner.hasBackref,
        isAlternation: inner.branches.length > 1,
        branches: inner.branches,
        leadingUnboundedSets: groupLeading,
        trailingUnboundedSets: groupTrailing,
        ambiguousAltProduct: inner.ambiguousAltProduct * (altInfo.ambiguous ? inner.branches.length : 1),
      };
    }

    if (ch === "[") {
      return {
        isAnchor: false,
        isSimpleCharSet: true,
        isBackref: false,
        nullable: false,
        firstSet: parseCharClass(),
        hasVariableQuantifier: false,
        hasUnboundedQuantifier: false,
        hasBackref: false,
        isAlternation: false,
        branches: [],
        leadingUnboundedSets: [],
        trailingUnboundedSets: [],
      };
    }

    if (ch === "^" || ch === "$") {
      pos += 1;
      return {
        isAnchor: true,
        isSimpleCharSet: false,
        isBackref: false,
        nullable: true,
        firstSet: makeCharSet(),
        hasVariableQuantifier: false,
        hasUnboundedQuantifier: false,
        hasBackref: false,
        isAlternation: false,
        branches: [],
        leadingUnboundedSets: [],
        trailingUnboundedSets: [],
      };
    }

    if (ch === ".") {
      pos += 1;
      const dot = makeCharSet(1);
      if (!dotAll) {
        dot[10] = 0;
        dot[13] = 0;
      }
      return {
        isAnchor: false,
        isSimpleCharSet: true,
        isBackref: false,
        nullable: false,
        firstSet: dot,
        hasVariableQuantifier: false,
        hasUnboundedQuantifier: false,
        hasBackref: false,
        isAlternation: false,
        branches: [],
        leadingUnboundedSets: [],
        trailingUnboundedSets: [],
      };
    }

    if (ch === "\\") {
      const next = body[pos + 1];
      if (next === "b" || next === "B") {
        pos += 2;
        return {
          isAnchor: true,
          isSimpleCharSet: false,
          isBackref: false,
          nullable: true,
          firstSet: makeCharSet(),
          hasVariableQuantifier: false,
          hasUnboundedQuantifier: false,
          hasBackref: false,
          isAlternation: false,
          branches: [],
          leadingUnboundedSets: [],
          trailingUnboundedSets: [],
        };
      }
      if ((next >= "1" && next <= "9") || next === "k") {
        pos += 2;
        if (next === "k" && body[pos] === "<") {
          const close = body.indexOf(">", pos + 1);
          if (close !== -1) pos = close + 1;
        }
        return {
          isAnchor: false,
          isSimpleCharSet: false,
          isBackref: true,
          nullable: false,
          firstSet: makeCharSet(1),
          hasVariableQuantifier: false,
          hasUnboundedQuantifier: false,
          hasBackref: true,
          isAlternation: false,
          branches: [],
          leadingUnboundedSets: [],
          trailingUnboundedSets: [],
        };
      }
      const esc = readEscapeInClass();
      const set = makeCharSet();
      if (esc.kind === "char") addCodeToSet(set, esc.code, ignoreCase);
      else if (esc.kind === "shorthand") applyShorthand(set, esc.ch);
      else set.fill(1);
      return {
        isAnchor: false,
        isSimpleCharSet: true,
        isBackref: false,
        nullable: false,
        firstSet: set,
        hasVariableQuantifier: false,
        hasUnboundedQuantifier: false,
        hasBackref: false,
        isAlternation: false,
        branches: [],
        leadingUnboundedSets: [],
        trailingUnboundedSets: [],
      };
    }

    pos += 1;
    const set = makeCharSet();
    addCodeToSet(set, ch.charCodeAt(0), ignoreCase);
    return {
      isAnchor: false,
      isSimpleCharSet: true,
      isBackref: false,
      nullable: false,
      firstSet: set,
      hasVariableQuantifier: false,
      hasUnboundedQuantifier: false,
      hasBackref: false,
      isAlternation: false,
      branches: [],
      leadingUnboundedSets: [],
      trailingUnboundedSets: [],
    };
  }

const MAX_VARIABLE_CHAIN_PRODUCT = 64;
const MAX_AMBIGUOUS_ALT_PRODUCT = 1024;
const MAX_CARRIED_CHAIN_BUCKETS = 32;

function inspectAlternationAmbiguity(branches) {
  if (branches.length <= 1) return { ambiguous: false, multiNullable: false };
  let nullableCount = 0;
  let ambiguous = false;
  for (let i = 0; i < branches.length; i += 1) {
    if (branches[i].nullable) nullableCount += 1;
    for (let j = i + 1; j < branches.length; j += 1) {
      const a = branches[i];
      const b = branches[j];
      if (a.nullable || b.nullable || charSetsOverlap(a.firstSet, b.firstSet)) {
        ambiguous = true;
      }
    }
  }
  return { ambiguous, multiNullable: nullableCount >= 2 };
}

function charSetsEqual(a, b) {
  for (let i = 0; i < 129; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function addChainEntry(list, entry) {
  for (let i = 0; i < list.length; i += 1) {
    if (charSetsEqual(list[i].set, entry.set)) {
      list[i] = {
        set: list[i].set,
        weight: Math.max(list[i].weight, entry.weight),
        isHigh: list[i].isHigh || entry.isHigh,
      };
      return;
    }
  }
  if (list.length >= MAX_CARRIED_CHAIN_BUCKETS) {
    const mergedSet = makeCharSet();
    let maxWeight = entry.weight;
    let anyHigh = entry.isHigh;
    unionCharSets(mergedSet, entry.set);
    for (const item of list) {
      unionCharSets(mergedSet, item.set);
      if (item.weight > maxWeight) maxWeight = item.weight;
      if (item.isHigh) anyHigh = true;
    }
    list.length = 0;
    list.push({ set: mergedSet, weight: maxWeight, isHigh: anyHigh });
    return;
  }
  list.push(entry);
}

function parseBranch(stopAtCloseParen) {
    let nullable = true;
    const firstSet = makeCharSet();
    let hasVariableQuantifier = false;
    let hasUnboundedQuantifier = false;
    let hasBackref = false;
    let hasLookaround = false;
    let carriedVarChains = [];
    const leadingVarChains = [];
    let ambiguousAltProduct = 1;

    function propagateNonVariableChains(atom, itemNullable, incomingOverlapBoost, incomingOverlapHigh) {
      if (nullable && atom.leadingUnboundedSets.length > 0) {
        for (const lead of atom.leadingUnboundedSets) {
          addChainEntry(leadingVarChains, lead);
        }
      }
      const prevChainsBeforeAtom = carriedVarChains;
      if (!itemNullable && atom.isSimpleCharSet) {
        carriedVarChains = carriedVarChains.filter((prev) =>
          charSetsOverlap(prev.set, atom.firstSet),
        );
      }
      for (const trail of atom.trailingUnboundedSets) {
        let boostedWeight = trail.weight;
        let boostedHigh = trail.isHigh;
        for (const prev of prevChainsBeforeAtom) {
          if (charSetsOverlap(prev.set, trail.set)) {
            const prod = prev.weight * trail.weight;
            if (prod > boostedWeight) boostedWeight = prod;
            if (prev.isHigh) boostedHigh = true;
          }
        }
        if (incomingOverlapBoost > 1 && trail.weight * incomingOverlapBoost > boostedWeight) {
          boostedWeight = trail.weight * incomingOverlapBoost;
          if (incomingOverlapHigh) boostedHigh = true;
        }
        addChainEntry(carriedVarChains, {
          set: trail.set,
          weight: boostedWeight,
          isHigh: boostedHigh,
        });
      }
    }

    while (pos < body.length) {
      const ch = body[pos];
      if (ch === "|" || (stopAtCloseParen && ch === ")")) break;

      const atom = parseAtom();
      const q = atom.isAnchor && !atom.isLookaround ? null : parseQuantifier();

      let itemNullable = atom.nullable;
      let itemVariable = atom.hasVariableQuantifier;
      let itemUnbounded = atom.hasUnboundedQuantifier;

      if (!atom.isAnchor && (!q || q.max > 0)) {
        let atomAltProduct = atom.ambiguousAltProduct ?? 1;
        if (
          atomAltProduct === 1 &&
          atom.isAlternation &&
          carriedVarChains.some((prev) => charSetsOverlap(prev.set, atom.firstSet))
        ) {
          atomAltProduct = 2;
        }
        if (atomAltProduct > 1) {
          ambiguousAltProduct *= atomAltProduct;
          if (ambiguousAltProduct > MAX_AMBIGUOUS_ALT_PRODUCT) {
            fail("unsafe chained ambiguous alternation exceeds backtracking safety budget (ReDoS)");
          }
        }
      }

      // Check incoming group's leading variable chains against carried chains from earlier in this branch
      let incomingOverlapBoost = 1;
      let incomingOverlapHigh = false;
      for (const lead of atom.leadingUnboundedSets) {
        for (const prev of carriedVarChains) {
          if (charSetsOverlap(prev.set, lead.set)) {
            if (prev.isHigh && lead.isHigh) {
              fail("unsafe overlapping polynomial quantifier chain may cause backtracking (ReDoS)");
            } else if (prev.weight * lead.weight > MAX_VARIABLE_CHAIN_PRODUCT) {
              fail("unsafe overlapping variable quantifier chain exceeds backtracking safety budget (ReDoS)");
            }
            if (prev.weight > incomingOverlapBoost) incomingOverlapBoost = prev.weight;
            if (prev.isHigh) incomingOverlapHigh = true;
          }
        }
      }

      if (q) {
        const qVariable = q.max > q.min;
        const qUnbounded = q.max === Infinity;
        const qRepeating = q.max > 1;
        const qHighRepeat = qUnbounded || (qVariable && q.max >= 8);

        if (q.min === 0) itemNullable = true;
        if (qVariable) itemVariable = true;
        if (qUnbounded) itemUnbounded = true;

        if ((atom.isBackref || atom.hasBackref) && (qRepeating || qUnbounded)) {
          fail("unsafe quantified backreference may cause catastrophic backtracking (ReDoS)");
        }
        if ((atom.isLookaround || atom.hasLookaround) && (qRepeating || qUnbounded)) {
          fail("unsafe lookaround inside quantified group may cause catastrophic backtracking (ReDoS)");
        }
        if ((qRepeating && atom.hasVariableQuantifier) || (q.max > 1 && atom.hasUnboundedQuantifier)) {
          fail("unsafe nested quantifier may cause catastrophic backtracking (ReDoS)");
        }
        if (qRepeating && atom.nullable) {
          fail("unsafe quantified nullable group may cause catastrophic backtracking (ReDoS)");
        }
        if (qRepeating && atom.isAlternation) {
          for (let i = 0; i < atom.branches.length; i += 1) {
            for (let j = i + 1; j < atom.branches.length; j += 1) {
              const a = atom.branches[i];
              const b = atom.branches[j];
              if (a.nullable || b.nullable || charSetsOverlap(a.firstSet, b.firstSet)) {
                fail("unsafe overlapping alternation inside quantified group may cause catastrophic backtracking (ReDoS)");
              }
            }
          }
        }
        if (qVariable) {
          const weight = qUnbounded ? Infinity : q.max - q.min + 1;
          let maxCombinedWeight = weight;
          let combinedHigh = qHighRepeat;
          for (const prev of carriedVarChains) {
            if (charSetsOverlap(prev.set, atom.firstSet)) {
              if (prev.isHigh && qHighRepeat) {
                fail("unsafe overlapping polynomial quantifier chain may cause backtracking (ReDoS)");
              }
              const prod = prev.weight * weight;
              if (prod > MAX_VARIABLE_CHAIN_PRODUCT) {
                fail("unsafe overlapping variable quantifier chain exceeds backtracking safety budget (ReDoS)");
              }
              if (prod > maxCombinedWeight) maxCombinedWeight = prod;
              if (prev.isHigh) combinedHigh = true;
            }
          }
          if (nullable) {
            addChainEntry(leadingVarChains, { set: atom.firstSet, weight, isHigh: qHighRepeat });
          }
          carriedVarChains = carriedVarChains.filter(
            (prev) => itemNullable || !atom.isSimpleCharSet || charSetsOverlap(prev.set, atom.firstSet),
          );
          addChainEntry(carriedVarChains, {
            set: atom.firstSet,
            weight: maxCombinedWeight,
            isHigh: combinedHigh,
          });
        } else {
          propagateNonVariableChains(atom, itemNullable, incomingOverlapBoost, incomingOverlapHigh);
        }
      } else if (!atom.isAnchor) {
        propagateNonVariableChains(atom, itemNullable, incomingOverlapBoost, incomingOverlapHigh);
      }

      if (nullable && !atom.isAnchor) {
        unionCharSets(firstSet, atom.firstSet);
      }
      if (!itemNullable) {
        nullable = false;
      }
      if (itemVariable) hasVariableQuantifier = true;
      if (itemUnbounded) hasUnboundedQuantifier = true;
      if (atom.isBackref || atom.hasBackref) hasBackref = true;
      if (atom.isLookaround || atom.hasLookaround) hasLookaround = true;
    }

    return {
      nullable,
      firstSet,
      hasVariableQuantifier,
      hasUnboundedQuantifier,
      hasBackref,
      hasLookaround,
      leadingUnboundedSets: leadingVarChains,
      trailingUnboundedSets: carriedVarChains,
      ambiguousAltProduct,
    };
  }

  function parseAlternation(stopAtCloseParen) {
    const branches = [parseBranch(stopAtCloseParen)];
    while (pos < body.length && body[pos] === "|") {
      pos += 1;
      branches.push(parseBranch(stopAtCloseParen));
    }
    const firstSet = makeCharSet();
    let nullable = false;
    let hasVariableQuantifier = false;
    let hasUnboundedQuantifier = false;
    let hasBackref = false;
    let hasLookaround = false;
    let ambiguousAltProduct = 1;
    const leadingUnboundedSets = [];
    const trailingUnboundedSets = [];
    for (const br of branches) {
      unionCharSets(firstSet, br.firstSet);
      if (br.nullable) nullable = true;
      if (br.hasVariableQuantifier) hasVariableQuantifier = true;
      if (br.hasUnboundedQuantifier) hasUnboundedQuantifier = true;
      if (br.hasBackref) hasBackref = true;
      if (br.hasLookaround) hasLookaround = true;
      if (br.ambiguousAltProduct > ambiguousAltProduct) {
        ambiguousAltProduct = br.ambiguousAltProduct;
      }
      leadingUnboundedSets.push(...br.leadingUnboundedSets);
      trailingUnboundedSets.push(...br.trailingUnboundedSets);
    }
    return {
      branches,
      nullable,
      firstSet,
      hasVariableQuantifier,
      hasUnboundedQuantifier,
      hasBackref,
      hasLookaround,
      leadingUnboundedSets,
      trailingUnboundedSets,
      ambiguousAltProduct,
    };
  }

  parseAlternation(false);
  return unsafeReason;
}

function compilePattern(raw) {
  if (!isNonEmptyString(raw)) {
    throw new GateError(2, "--check-legacy-pattern must be a non-empty string");
  }
  if (raw.startsWith("/") && raw.length >= 2) {
    const lastSlash = raw.lastIndexOf("/");
    if (lastSlash > 0) {
      const body = raw.slice(1, lastSlash);
      const flags = raw.slice(lastSlash + 1);
      if (body.length === 0) {
        throw new GateError(2, `Empty regex in --check-legacy-pattern: "${raw}"`);
      }
      if (
        !VALID_REGEX_FLAGS_RE.test(flags) ||
        new Set(flags).size !== flags.length
      ) {
        throw new GateError(
          2,
          `Invalid regex flags "${flags}" in --check-legacy-pattern "${raw}" (allowed flags: d, g, i, m, s, u, y)`,
        );
      }
      const safeFlags = flags.replace(/[gy]/g, "");
      const unsafeReason = findUnsafeRegexReason(body, safeFlags);
      if (unsafeReason) {
        throw new GateError(
          2,
          `Rejected --check-legacy-pattern "${raw}": ${unsafeReason}`,
        );
      }
      let regex;
      try {
        regex = new RegExp(body, safeFlags);
      } catch (err) {
        throw new GateError(2, `Invalid regex in --check-legacy-pattern "${raw}": ${err.message}`);
      }
      return { raw, kind: "regex", regex };
    }
  }
  return { raw, kind: "literal", literal: raw };
}

function readJsonFile(filePath, label) {
  let raw;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (err) {
    throw new GateError(2, `Unable to read ${label} (${filePath}): ${err.message}`);
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new GateError(2, `Malformed JSON in ${label} (${filePath}): ${err.message}`);
  }
}

function validatePass3ReceiptSchema(raw, label, maxHexLen) {
  if (!isPlainObject(raw)) {
    throw new GateError(2, `${label} must be a JSON object`);
  }
  if (raw.schema_version !== undefined && raw.schema_version !== "1.0") {
    throw new GateError(
      2,
      `${label}.schema_version must be "1.0" (got ${JSON.stringify(raw.schema_version)})`,
    );
  }
  assertHexSha(raw.head_sha, `${label}.head_sha`, maxHexLen);
  if (raw.reviewed_sha !== undefined && raw.reviewed_sha !== null) {
    assertHexSha(raw.reviewed_sha, `${label}.reviewed_sha`, maxHexLen);
  }
  if (raw.head_tree_oid !== undefined && raw.head_tree_oid !== null) {
    assertHexSha(raw.head_tree_oid, `${label}.head_tree_oid`, maxHexLen);
  }
  if (raw.base_sha !== undefined && raw.base_sha !== null) {
    assertHexSha(raw.base_sha, `${label}.base_sha`, maxHexLen);
  }
  if (raw.merge_base_sha !== undefined && raw.merge_base_sha !== null) {
    assertHexSha(raw.merge_base_sha, `${label}.merge_base_sha`, maxHexLen);
  }
  if (!isNonEmptyString(raw.status)) {
    throw new GateError(2, `${label}.status must be a non-empty string`);
  }
  return raw;
}

function collectPass3Receipts(batch, cliPass3Receipt, maxHexLen) {
  const receipts = [];
  if (cliPass3Receipt !== null) {
    receipts.push({
      label: "--pass3-receipt",
      receipt: validatePass3ReceiptSchema(cliPass3Receipt, "--pass3-receipt", maxHexLen),
    });
  }
  if (batch && batch.pass3_receipt !== undefined && batch.pass3_receipt !== null) {
    receipts.push({
      label: `Batch "${batch.batch_id}" pass3_receipt`,
      receipt: validatePass3ReceiptSchema(
        batch.pass3_receipt,
        `Batch "${batch.batch_id}" pass3_receipt`,
        maxHexLen,
      ),
    });
  }
  const nested =
    batch &&
    isPlainObject(batch.loop_receipts) &&
    isPlainObject(batch.loop_receipts.step5_sha_locked_review)
      ? batch.loop_receipts.step5_sha_locked_review.pass3_receipt
      : undefined;
  if (nested !== undefined && nested !== null) {
    receipts.push({
      label: `Batch "${batch.batch_id}" step5_sha_locked_review.pass3_receipt`,
      receipt: validatePass3ReceiptSchema(
        nested,
        `Batch "${batch.batch_id}" step5_sha_locked_review.pass3_receipt`,
        maxHexLen,
      ),
    });
  }
  return receipts;
}

function evaluatePass3Receipts(
  pass3Receipts,
  violations,
  batch,
  canonicalPolicy = null,
  ledgerReleaseStatus = null,
  effectiveMode = "edit",
) {
  if (pass3Receipts.length === 0) {
    if (effectiveMode !== "diagnostic_noop") {
      violations.push({
        code: 13,
        check: "pass3_receipt_required",
        message:
          'Edit batch requires an independent Pass 3 receipt (--pass3-receipt <path> or batch.pass3_receipt); self-attested step5_sha_locked_review flags alone are insufficient',
      });
    }
    return null;
  }
  const step5Review = isPlainObject(batch?.loop_receipts?.step5_sha_locked_review)
    ? batch.loop_receipts.step5_sha_locked_review
    : null;
  let summary = null;
  for (const { label, receipt } of pass3Receipts) {
    if (receipt.artifact_type !== "pass3-gate-receipt") {
      violations.push({
        code: 13,
        check: "pass3_receipt_artifact_type",
        message: `${label}.artifact_type must be "pass3-gate-receipt" (got ${JSON.stringify(receipt.artifact_type ?? null)})`,
      });
    }
    if (receipt.mode !== "untangle") {
      violations.push({
        code: 13,
        check: "pass3_receipt_mode",
        message: `${label}.mode must be "untangle" (got ${JSON.stringify(receipt.mode ?? null)})`,
      });
    }
    if (canonicalPolicy) {
      const receiptReleaseStatus = isNonEmptyString(receipt.release_status)
        ? receipt.release_status.trim()
        : null;
      if (
        !receiptReleaseStatus ||
        !VALID_RELEASE_STATUSES.has(receiptReleaseStatus) ||
        receiptReleaseStatus !== canonicalPolicy.status ||
        (ledgerReleaseStatus && receiptReleaseStatus !== ledgerReleaseStatus)
      ) {
        violations.push({
          code: 13,
          check: "pass3_receipt_release_status_mismatch",
          message: `${label}.release_status (${JSON.stringify(receipt.release_status ?? null)}) must match canonical policy (${JSON.stringify(canonicalPolicy.status)} from ${canonicalPolicy.ref ?? "default"}) and ledger.release_status (${JSON.stringify(ledgerReleaseStatus)})`,
        });
      }
    }
    if (receipt.refuter_context_isolated !== true) {
      violations.push({
        code: 13,
        check: "pass3_receipt_independent_review",
        message: `${label}.refuter_context_isolated must be true (got ${JSON.stringify(receipt.refuter_context_isolated ?? null)}); Phase 4 review requires fresh independent context`,
      });
    }
    if (receipt.status !== "PASS" || (receipt.exit_code !== undefined && receipt.exit_code !== 0)) {
      violations.push({
        code: 13,
        check: "pass3_receipt_status",
        message: `${label} did not PASS (status=${JSON.stringify(receipt.status)}, exit_code=${JSON.stringify(receipt.exit_code ?? null)})`,
      });
    }
    if (
      isPlainObject(receipt.gate_summary) &&
      receipt.gate_summary.gate_status !== undefined &&
      receipt.gate_summary.gate_status !== "PASS"
    ) {
      violations.push({
        code: 13,
        check: "pass3_receipt_gate_summary",
        message: `${label}.gate_summary.gate_status must be "PASS" (got ${JSON.stringify(receipt.gate_summary.gate_status)})`,
      });
    }
    const anchorErrCount = Array.isArray(receipt.anchor_and_verdict_errors)
      ? receipt.anchor_and_verdict_errors.length
      : 0;
    const gateErrCount = Array.isArray(receipt.gate_errors) ? receipt.gate_errors.length : 0;
    if (anchorErrCount > 0 || gateErrCount > 0) {
      violations.push({
        code: 13,
        check: "pass3_receipt_errors",
        message: `${label} reported ${anchorErrCount} anchor/verdict error(s) and ${gateErrCount} gate error(s)`,
      });
    }

    const counters = isPlainObject(receipt.deterministic_counters)
      ? receipt.deterministic_counters
      : null;
    const recSummary = isPlainObject(receipt.summary) ? receipt.summary : null;
    const sev = isPlainObject(counters?.confirmed_by_severity) ? counters.confirmed_by_severity : null;
    const explicitBlockingSources = [];
    if (isNonNegativeInteger(receipt.blocking_findings)) {
      explicitBlockingSources.push(receipt.blocking_findings);
    }
    if (isNonNegativeInteger(receipt.blocking_findings_count)) {
      explicitBlockingSources.push(receipt.blocking_findings_count);
    }
    if (isNonNegativeInteger(recSummary?.blocking_findings)) {
      explicitBlockingSources.push(recSummary.blocking_findings);
    }
    if (isNonNegativeInteger(recSummary?.blocking_findings_count)) {
      explicitBlockingSources.push(recSummary.blocking_findings_count);
    }
    if (sev && isNonNegativeInteger(sev.P0) && isNonNegativeInteger(sev.P1)) {
      explicitBlockingSources.push(sev.P0 + sev.P1);
    }
    let confirmedBlockingFromFindings = 0;
    if (Array.isArray(receipt.findings)) {
      confirmedBlockingFromFindings = receipt.findings.filter((f) => {
        if (!isPlainObject(f)) return false;
        if (f.verdict !== undefined && f.verdict !== "CONFIRMED_EVIDENCE") return false;
        const sevVal = f.final_severity ?? f.severity;
        return sevVal === "P0" || sevVal === "P1";
      }).length;
      if (
        isNonNegativeInteger(receipt.blocking_findings_count) &&
        receipt.blocking_findings_count < confirmedBlockingFromFindings
      ) {
        violations.push({
          code: 13,
          check: "pass3_receipt_blocking_findings_consistency",
          message: `${label}.blocking_findings_count (${receipt.blocking_findings_count}) is lower than confirmed P0/P1 findings in findings[] (${confirmedBlockingFromFindings})`,
        });
      }
    }

    let blockingFindings = null;
    if (explicitBlockingSources.length === 0) {
      violations.push({
        code: 13,
        check: "pass3_receipt_blocking_findings",
        message: `${label} is missing explicit non-negative integer blocking_findings_count`,
      });
    } else {
      blockingFindings = Math.max(...explicitBlockingSources, confirmedBlockingFromFindings);
      if (!Number.isFinite(blockingFindings) || blockingFindings > 0) {
        violations.push({
          code: 13,
          check: "pass3_receipt_blocking_findings",
          message: `${label} has ${blockingFindings} blocking finding(s); merge requires 0 blocking findings`,
        });
      }
    }

    const deletionsRescued =
      typeof recSummary?.deletions_rescued === "number"
        ? recSummary.deletions_rescued
        : typeof counters?.deletions_rescued === "number"
          ? counters.deletions_rescued
          : 0;
    const undeclaredDeletionsCount = Array.isArray(receipt.undeclared_deletions)
      ? receipt.undeclared_deletions.length
      : typeof recSummary?.undeclared_deletions === "number"
        ? recSummary.undeclared_deletions
        : 0;
    const presStatus = isNonEmptyString(receipt.preservation_status)
      ? receipt.preservation_status.trim().toUpperCase()
      : null;
    const preservationPassed =
      receipt.preservation_passed === true &&
      deletionsRescued === 0 &&
      undeclaredDeletionsCount === 0 &&
      (presStatus === null || presStatus === "PASS" || presStatus === "PASSED");
    if (!preservationPassed) {
      violations.push({
        code: 13,
        check: "pass3_receipt_preservation",
        message: `${label} failed deletion preservation (preservation_passed=${JSON.stringify(receipt.preservation_passed ?? null)}, deletions_rescued=${deletionsRescued}, undeclared_deletions=${undeclaredDeletionsCount})`,
      });
    }

    let unresolvedBlockingProbes = 0;
    if (!Array.isArray(receipt.unverified_runtime_probes)) {
      violations.push({
        code: 13,
        check: "pass3_receipt_unverified_runtime_probes",
        message: `${label}.unverified_runtime_probes must be an array`,
      });
    } else {
      for (const probe of receipt.unverified_runtime_probes) {
        if (
          isPlainObject(probe) &&
          (probe.resolved === true ||
            probe.status === "RESOLVED" ||
            probe.blocking === false)
        ) {
          continue;
        }
        // Fail closed: blocking === true OR missing/non-boolean blocking field blocks merge
        unresolvedBlockingProbes += 1;
      }
      if (unresolvedBlockingProbes > 0) {
        violations.push({
          code: 13,
          check: "pass3_receipt_unverified_runtime_probes",
          message: `${label} has ${unresolvedBlockingProbes} unresolved blocking unverified_runtime_probes entry/entries`,
        });
      }
    }

    const nfStatus = isNonEmptyString(receipt.non_functional_gates_status)
      ? receipt.non_functional_gates_status.trim().toUpperCase()
      : null;
    let nonFunctionalGatesPassed = false;
    if (
      receipt.non_functional_gates_passed === false ||
      nfStatus === "FAILED" ||
      (nfStatus !== null && !["PASS", "PASSED", "NOT_RECORDED"].includes(nfStatus))
    ) {
      violations.push({
        code: 13,
        check: "pass3_receipt_non_functional_gates",
        message: `${label} reported failed non-functional gates`,
      });
    } else if (receipt.non_functional_gates_passed === true) {
      nonFunctionalGatesPassed = true;
    } else if (
      nfStatus === "NOT_RECORDED" &&
      (receipt.non_functional_gates_passed === null || receipt.non_functional_gates_passed === undefined)
    ) {
      const step5NonFuncPassed = step5Review?.non_functional_gates_passed === true;
      if (!step5NonFuncPassed) {
        violations.push({
          code: 13,
          check: "pass3_receipt_non_functional_gates",
          message: `${label} reported non_functional_gates_status=NOT_RECORDED and step5_sha_locked_review.non_functional_gates_passed is not true`,
        });
      } else {
        nonFunctionalGatesPassed = true;
      }
    } else {
      violations.push({
        code: 13,
        check: "pass3_receipt_non_functional_gates",
        message: `${label} is missing required non_functional_gates_passed === true`,
      });
    }

    let migrationCompletenessPassed = false;
    if (receipt.migration_completeness_passed === false) {
      violations.push({
        code: 13,
        check: "pass3_receipt_migration_completeness",
        message: `${label} reported migration_completeness_passed === false`,
      });
    } else if (receipt.migration_completeness_passed === true) {
      migrationCompletenessPassed = true;
    } else if (step5Review?.migration_completeness_passed === true) {
      migrationCompletenessPassed = true;
    } else {
      violations.push({
        code: 13,
        check: "pass3_receipt_migration_completeness",
        message: `${label} omitted migration_completeness_passed and step5_sha_locked_review.migration_completeness_passed is not true`,
      });
    }

    summary = {
      imported: true,
      artifact_type: receipt.artifact_type ?? null,
      mode: receipt.mode ?? null,
      status: receipt.status,
      head_sha: receipt.head_sha,
      head_tree_oid: receipt.head_tree_oid ?? null,
      release_status: receipt.release_status ?? null,
      refuter_context_isolated: receipt.refuter_context_isolated === true,
      blocking_findings: blockingFindings,
      unresolved_blocking_probes: unresolvedBlockingProbes,
      preservation_passed: preservationPassed,
      non_functional_gates_passed: nonFunctionalGatesPassed,
      migration_completeness_passed: migrationCompletenessPassed,
    };
  }
  return summary;
}

function hasDiagnosticEvidence(ledger, batch) {
  if (batch && isNonEmptyString(batch.diagnostic_reason)) return true;
  if (isNonEmptyString(ledger.diagnostic_reason)) return true;
  if (isPlainObject(ledger.stop_budget) && isNonEmptyString(ledger.stop_budget.stop_reason)) {
    return true;
  }
  if (Array.isArray(ledger.deferred_cold_paths) && ledger.deferred_cold_paths.length > 0) {
    return true;
  }
  if (Array.isArray(ledger.route_queue) && ledger.route_queue.length > 0) {
    return true;
  }
  return false;
}

function validateLedgerHeader(ledger, maxHexLen) {
  if (!isPlainObject(ledger)) {
    throw new GateError(2, "untangle-ledger root must be a JSON object");
  }
  if (ledger.schema_version !== "1.0") {
    throw new GateError(
      2,
      `untangle-ledger schema_version must be "1.0" (got ${JSON.stringify(ledger.schema_version)})`,
    );
  }
  if (ledger.artifact_type !== "untangle-ledger") {
    throw new GateError(
      2,
      `untangle-ledger artifact_type must be "untangle-ledger" (got ${JSON.stringify(ledger.artifact_type)})`,
    );
  }
  if (!VALID_RELEASE_STATUSES.has(ledger.release_status)) {
    throw new GateError(
      2,
      `release_status must be "pre-release" or "released" (got ${JSON.stringify(ledger.release_status)})`,
    );
  }
  if (ledger.mode !== undefined && !VALID_MODES.has(ledger.mode)) {
    throw new GateError(
      2,
      `untangle-ledger mode must be "edit" or "diagnostic_noop" (got ${JSON.stringify(ledger.mode)})`,
    );
  }

  let maxAllowedCoverageDropPp = 2.5;
  if (ledger.max_allowed_coverage_drop_pp !== undefined) {
    if (!isFiniteNonNegative(ledger.max_allowed_coverage_drop_pp)) {
      throw new GateError(2, "max_allowed_coverage_drop_pp must be a finite non-negative number");
    }
    if (ledger.max_allowed_coverage_drop_pp > MAX_COVERAGE_DROP_CEILING_PP) {
      throw new GateError(
        2,
        `max_allowed_coverage_drop_pp (${ledger.max_allowed_coverage_drop_pp}) exceeds hard policy ceiling of ${MAX_COVERAGE_DROP_CEILING_PP.toFixed(1)} pp`,
      );
    }
    maxAllowedCoverageDropPp = ledger.max_allowed_coverage_drop_pp;
  }

  if (!isPlainObject(ledger.stop_budget)) {
    throw new GateError(2, "stop_budget must be a JSON object");
  }
  const budget = ledger.stop_budget;
  for (const field of [
    "max_diff_loc_per_pr",
    "max_deleted_loc_per_pr",
    "max_files_changed",
    "max_open_prs",
    "current_open_prs",
  ]) {
    if (budget[field] !== undefined && !isNonNegativeInteger(budget[field])) {
      throw new GateError(2, `stop_budget.${field} must be a non-negative integer`);
    }
  }
  if (budget.max_branch_age_hours !== undefined && !isFiniteNonNegative(budget.max_branch_age_hours)) {
    throw new GateError(2, "stop_budget.max_branch_age_hours must be a finite non-negative number");
  }
  if (budget.max_batches !== undefined && !isNonNegativeInteger(budget.max_batches)) {
    throw new GateError(2, "stop_budget.max_batches must be a non-negative integer");
  }

  if (isNonEmptyString(ledger.base_branch)) {
    const trimmedBase = ledger.base_branch.trim();
    if (trimmedBase.startsWith("-") || /[\s\0]/.test(ledger.base_branch)) {
      throw new GateError(
        2,
        `Invalid base_branch (${JSON.stringify(ledger.base_branch)}): unsafe git ref`,
      );
    }
  }
  if (ledger.characterization_baseline_sha !== undefined && ledger.characterization_baseline_sha !== null) {
    assertHexSha(ledger.characterization_baseline_sha, "characterization_baseline_sha", maxHexLen);
  }
  if (ledger.diagnostic_start_sha !== undefined && ledger.diagnostic_start_sha !== null) {
    assertHexSha(ledger.diagnostic_start_sha, "diagnostic_start_sha", maxHexLen);
  }
  if (ledger.characterization_baseline_tree !== undefined && ledger.characterization_baseline_tree !== null) {
    assertHexSha(ledger.characterization_baseline_tree, "characterization_baseline_tree", maxHexLen);
  }

  const lockedBaselineTestPaths = [];
  if (ledger.locked_baseline_test_paths !== undefined) {
    if (!Array.isArray(ledger.locked_baseline_test_paths)) {
      throw new GateError(2, "locked_baseline_test_paths must be an array of non-empty strings");
    }
    for (let i = 0; i < ledger.locked_baseline_test_paths.length; i += 1) {
      lockedBaselineTestPaths.push(
        canonicalizeUserRepoRelPath(
          ledger.locked_baseline_test_paths[i],
          `locked_baseline_test_paths[${i}]`,
        ),
      );
    }
  }

  if (!Array.isArray(ledger.pr_batches)) {
    throw new GateError(2, "pr_batches must be an array");
  }

  return { maxAllowedCoverageDropPp, lockedBaselineTestPaths };
}

function validateLedgerAndPickBatch(ledger, batchId, nowMs, nowIso, maxHexLen = 64) {
  const { maxAllowedCoverageDropPp, lockedBaselineTestPaths } = validateLedgerHeader(
    ledger,
    maxHexLen,
  );

  const matches = ledger.pr_batches.filter(
    (item) => isPlainObject(item) && item.batch_id === batchId,
  );
  if (matches.length === 0) {
    throw new GateError(2, `Batch "${batchId}" not found in pr_batches[]`);
  }
  if (matches.length > 1) {
    throw new GateError(2, `Duplicate batch_id "${batchId}" found in pr_batches[]`);
  }

  const batch = matches[0];
  if (batch.mode !== undefined && !VALID_MODES.has(batch.mode)) {
    throw new GateError(
      2,
      `Batch "${batchId}" mode must be "edit" or "diagnostic_noop" (got ${JSON.stringify(batch.mode)})`,
    );
  }
  const effectiveMode = batch.mode ?? ledger.mode ?? "edit";
  const createdMs = parseStrictRfc3339Ms(batch.created_at_utc, `Batch "${batchId}" created_at_utc`);
  if (createdMs > nowMs + MAX_CLOCK_SKEW_MS) {
    throw new GateError(
      2,
      `Batch "${batchId}" created_at_utc (${batch.created_at_utc}) is in the future beyond 60s clock-skew tolerance relative to ${nowIso}`,
    );
  }
  if (!VALID_STAGES.has(batch.expand_contract_stage)) {
    throw new GateError(
      2,
      `Batch "${batchId}" has invalid expand_contract_stage ${JSON.stringify(batch.expand_contract_stage)}`,
    );
  }
  if (!Array.isArray(batch.chesterton_deletions)) {
    throw new GateError(2, `Batch "${batchId}" chesterton_deletions must be an array`);
  }
  for (let i = 0; i < batch.chesterton_deletions.length; i += 1) {
    const entry = batch.chesterton_deletions[i];
    if (!isPlainObject(entry)) {
      throw new GateError(2, `chesterton_deletions[${i}] must be an object`);
    }
    if (!isNonEmptyString(entry.symbol) || !isNonEmptyString(entry.path)) {
      throw new GateError(2, `chesterton_deletions[${i}] requires non-empty symbol and path`);
    }
    entry.path = canonicalizeUserRepoRelPath(entry.path, `chesterton_deletions[${i}].path`);
    if (typeof entry.tier !== "string" || !VALID_TIER_RE.test(entry.tier)) {
      throw new GateError(
        2,
        `chesterton_deletions[${i}].tier invalid (${JSON.stringify(entry.tier)})`,
      );
    }
  }
  if (!isPlainObject(batch.loop_receipts)) {
    throw new GateError(2, `Batch "${batchId}" loop_receipts must be an object`);
  }
  assertHexSha(
    batch.loop_receipts.step1_migrate_sha,
    `Batch "${batchId}" loop_receipts.step1_migrate_sha`,
    maxHexLen,
  );
  assertHexSha(
    batch.loop_receipts.step3_delete_sha,
    `Batch "${batchId}" loop_receipts.step3_delete_sha`,
    maxHexLen,
  );
  if (
    batch.loop_receipts.candidate_sha !== undefined &&
    batch.loop_receipts.candidate_sha !== null
  ) {
    assertHexSha(
      batch.loop_receipts.candidate_sha,
      `Batch "${batchId}" loop_receipts.candidate_sha`,
      maxHexLen,
    );
  }
  for (const stepName of ["step2_verify_after_migrate", "step4_verify_after_delete"]) {
    const rec = batch.loop_receipts[stepName];
    if (!isPlainObject(rec)) continue;
    if (rec.tested_sha !== undefined && rec.tested_sha !== null) {
      assertHexSha(rec.tested_sha, `Batch "${batchId}" loop_receipts.${stepName}.tested_sha`, maxHexLen);
    }
    if (rec.tested_tree_oid !== undefined && rec.tested_tree_oid !== null) {
      assertHexSha(
        rec.tested_tree_oid,
        `Batch "${batchId}" loop_receipts.${stepName}.tested_tree_oid`,
        maxHexLen,
      );
    }
    if (rec.baseline_tree_oid !== undefined && rec.baseline_tree_oid !== null) {
      assertHexSha(
        rec.baseline_tree_oid,
        `Batch "${batchId}" loop_receipts.${stepName}.baseline_tree_oid`,
        maxHexLen,
      );
    }
  }
  if (
    isPlainObject(batch.loop_receipts.step5_sha_locked_review) &&
    batch.loop_receipts.step5_sha_locked_review.reviewed_sha !== undefined
  ) {
    assertHexSha(
      batch.loop_receipts.step5_sha_locked_review.reviewed_sha,
      `Batch "${batchId}" loop_receipts.step5_sha_locked_review.reviewed_sha`,
      maxHexLen,
    );
  }

  return { batch, effectiveMode, maxAllowedCoverageDropPp, lockedBaselineTestPaths, createdMs };
}

function resolveCommitOid(repoDir, ref, { requireCommitObject = false } = {}) {
  if (!isNonEmptyString(ref)) return null;
  const trimmed = ref.trim();
  if (trimmed.startsWith("-") || /[\s\0]/.test(ref)) return null;
  if (requireCommitObject) {
    const typeRes = runGit(repoDir, ["cat-file", "-t", "--", trimmed], { allowFail: true });
    if (!typeRes.ok || typeRes.stdout.trim() !== "commit") return null;
  }
  const res = runGit(repoDir, ["rev-parse", "--verify", "--end-of-options", `${trimmed}^{commit}`], {
    allowFail: true,
  });
  return res.ok ? res.stdout.trim() : null;
}

function resolveTreeOid(repoDir, commitOid) {
  if (!isNonEmptyString(commitOid)) return null;
  const trimmed = commitOid.trim();
  if (trimmed.startsWith("-") || /[\s\0]/.test(commitOid)) return null;
  const res = runGit(repoDir, ["rev-parse", "--verify", "--end-of-options", `${trimmed}^{tree}`], {
    allowFail: true,
  });
  return res.ok ? res.stdout.trim() : null;
}

function resolveTreeObjectOid(repoDir, treeRef) {
  if (!isNonEmptyString(treeRef)) return null;
  const trimmed = treeRef.trim();
  if (trimmed.startsWith("-") || /[\s\0]/.test(treeRef)) return null;
  const typeRes = runGit(repoDir, ["cat-file", "-t", "--", trimmed], { allowFail: true });
  if (!typeRes.ok || typeRes.stdout.trim() !== "tree") return null;
  const res = runGit(repoDir, ["rev-parse", "--verify", "--end-of-options", `${trimmed}^{tree}`], {
    allowFail: true,
  });
  return res.ok ? res.stdout.trim() : null;
}

function isAncestor(repoDir, olderSha, newerSha) {
  const res = runGit(repoDir, ["merge-base", "--is-ancestor", olderSha, newerSha], { allowFail: true });
  return res.ok;
}

function checkGitAncestryAndParity(repoDir, ledger, batch, opts, effectiveMode, pass3Receipts) {
  const violations = [];
  const receipts = batch.loop_receipts;
  const isDiagnosticNoop = effectiveMode === "diagnostic_noop";

  const rawMigrate = receipts.step1_migrate_sha;
  const rawDelete = receipts.step3_delete_sha;
  const rawCandidate =
    receipts.candidate_sha !== undefined && receipts.candidate_sha !== null
      ? receipts.candidate_sha
      : rawDelete;
  const reviewObj = isPlainObject(receipts.step5_sha_locked_review)
    ? receipts.step5_sha_locked_review
    : null;
  const rawReviewed =
    reviewObj && isNonEmptyString(reviewObj.reviewed_sha)
      ? reviewObj.reviewed_sha
      : pass3Receipts.length > 0
        ? pass3Receipts[0].receipt.head_sha
        : null;

  const migrateOid = resolveCommitOid(repoDir, rawMigrate, { requireCommitObject: true });
  if (!migrateOid) {
    violations.push({
      code: 3,
      check: "git_commit_step1_migrate",
      message: `step1_migrate_sha (${JSON.stringify(rawMigrate)}) is missing or not a valid git commit`,
    });
  }

  const deleteOid = resolveCommitOid(repoDir, rawDelete, { requireCommitObject: true });
  if (!deleteOid) {
    violations.push({
      code: 3,
      check: "git_commit_step3_delete",
      message: `step3_delete_sha (${JSON.stringify(rawDelete)}) is missing or not a valid git commit`,
    });
  }

  const candidateOid =
    rawCandidate === rawDelete
      ? deleteOid
      : resolveCommitOid(repoDir, rawCandidate, { requireCommitObject: true });
  if (rawCandidate !== rawDelete && !candidateOid) {
    violations.push({
      code: 3,
      check: "git_commit_candidate",
      message: `candidate_sha (${JSON.stringify(rawCandidate)}) is missing or not a valid git commit`,
    });
  }

  if (migrateOid && deleteOid && !isAncestor(repoDir, migrateOid, deleteOid)) {
    violations.push({
      code: 3,
      check: "git_ancestry_migrate_to_delete",
      message: `Inverted loop order: step1_migrate_sha (${migrateOid.slice(0, 12)}) is not an ancestor of step3_delete_sha (${deleteOid.slice(0, 12)})`,
    });
  }

  if (deleteOid && candidateOid && !isAncestor(repoDir, deleteOid, candidateOid)) {
    violations.push({
      code: 3,
      check: "git_ancestry_delete_to_candidate",
      message: `step3_delete_sha (${deleteOid.slice(0, 12)}) is not an ancestor of candidate_sha (${candidateOid.slice(0, 12)})`,
    });
  }

  // Bind batch candidate SHA to live HEAD or explicit --candidate-sha unless --allow-historical-sha is set
  let expectedCandidateOid = null;
  if (opts.candidateSha) {
    expectedCandidateOid = resolveCommitOid(repoDir, opts.candidateSha, { requireCommitObject: true });
    if (!expectedCandidateOid) {
      violations.push({
        code: 3,
        check: "git_commit_candidate",
        message: `--candidate-sha (${JSON.stringify(opts.candidateSha)}) is not a valid git commit`,
      });
    }
  } else if (!opts.allowHistoricalSha) {
    expectedCandidateOid = resolveCommitOid(repoDir, "HEAD");
    if (!expectedCandidateOid) {
      violations.push({
        code: 3,
        check: "git_commit_candidate",
        message: "Unable to resolve live repository HEAD commit",
      });
    }
  }
  if (expectedCandidateOid && candidateOid && candidateOid !== expectedCandidateOid) {
    violations.push({
      code: 3,
      check: "candidate_head_parity",
      message: `Batch candidate commit (${candidateOid.slice(0, 12)}) does not match expected candidate/HEAD (${expectedCandidateOid.slice(0, 12)}); re-verify and re-review the current candidate commit or pass --allow-historical-sha for explicit historical audit`,
    });
  }

  const reviewedOid = resolveCommitOid(repoDir, rawReviewed, { requireCommitObject: true });
  if (!isDiagnosticNoop || isNonEmptyString(rawReviewed)) {
    if (!isNonEmptyString(rawReviewed) || !reviewedOid || !candidateOid || reviewedOid !== candidateOid) {
      violations.push({
        code: 3,
        check: "sha_locked_review_parity",
        message: `step5_sha_locked_review.reviewed_sha (${JSON.stringify(rawReviewed)}) must resolve to candidate commit (${JSON.stringify(rawCandidate)})`,
      });
    }
  }

  // Bind imported pass3-verify-gate.mjs receipts to exact candidate SHA, tree OID, and base SHA
  const candidateTreeOid = candidateOid ? resolveTreeOid(repoDir, candidateOid) : null;
  for (const { label, receipt } of pass3Receipts) {
    const p3HeadOid = resolveCommitOid(repoDir, receipt.head_sha, { requireCommitObject: true });
    if (!p3HeadOid || (candidateOid && p3HeadOid !== candidateOid)) {
      violations.push({
        code: 3,
        check: "pass3_receipt_sha_parity",
        message: `${label}.head_sha (${JSON.stringify(receipt.head_sha)}) does not match candidate commit (${candidateOid ? candidateOid.slice(0, 12) : "unresolved"})`,
      });
    }
    if (isNonEmptyString(receipt.reviewed_sha)) {
      const p3RevOid = resolveCommitOid(repoDir, receipt.reviewed_sha, { requireCommitObject: true });
      if (!p3RevOid || (candidateOid && p3RevOid !== candidateOid)) {
        violations.push({
          code: 3,
          check: "pass3_receipt_sha_parity",
          message: `${label}.reviewed_sha (${JSON.stringify(receipt.reviewed_sha)}) does not match candidate commit (${candidateOid ? candidateOid.slice(0, 12) : "unresolved"})`,
        });
      }
    }
    if (!isNonEmptyString(receipt.head_tree_oid)) {
      violations.push({
        code: 3,
        check: "pass3_receipt_tree_parity",
        message: `${label}.head_tree_oid is required to bind imported Pass 3 receipt to candidate commit tree`,
      });
    } else if (candidateTreeOid) {
      const resolvedP3Tree = resolveTreeObjectOid(repoDir, receipt.head_tree_oid);
      if (!resolvedP3Tree || resolvedP3Tree !== candidateTreeOid) {
        violations.push({
          code: 3,
          check: "pass3_receipt_tree_parity",
          message: `${label}.head_tree_oid (${JSON.stringify(receipt.head_tree_oid)}) does not match candidate commit tree (${JSON.stringify(candidateTreeOid)})`,
        });
      }
    }
  }

  let baselineOid = null;
  let baselineTreeOid = null;
  let branchOid = null;
  let prMergeBaseOid = null;
  let baselineMergeBaseOid = null;
  const hasBaselineSha =
    ledger.characterization_baseline_sha !== undefined && ledger.characterization_baseline_sha !== null;
  const hasBaseBranch = isNonEmptyString(ledger.base_branch);

  if (!isDiagnosticNoop && !hasBaseBranch) {
    throw new GateError(
      2,
      "Edit batch requires non-empty base_branch to resolve PR merge-base and canonical release_status policy",
    );
  }
  if (!hasBaselineSha && !hasBaseBranch) {
    throw new GateError(
      2,
      "Ledger must specify either characterization_baseline_sha or base_branch",
    );
  }

  if (hasBaselineSha) {
    baselineOid = resolveCommitOid(repoDir, ledger.characterization_baseline_sha, {
      requireCommitObject: true,
    });
    if (!baselineOid) {
      violations.push({
        code: 3,
        check: "git_commit_characterization_baseline",
        message: `characterization_baseline_sha (${JSON.stringify(ledger.characterization_baseline_sha)}) is not a valid git commit`,
      });
    } else {
      baselineTreeOid = resolveTreeOid(repoDir, baselineOid);
      if (migrateOid && !isAncestor(repoDir, baselineOid, migrateOid)) {
        violations.push({
          code: 3,
          check: "git_ancestry_baseline_to_migrate",
          message: `characterization_baseline_sha (${baselineOid.slice(0, 12)}) is not an ancestor of step1_migrate_sha (${migrateOid.slice(0, 12)})`,
        });
      }
      if (
        ledger.characterization_baseline_tree !== undefined &&
        ledger.characterization_baseline_tree !== null
      ) {
        const resolvedLedgerBaselineTree = resolveTreeObjectOid(
          repoDir,
          ledger.characterization_baseline_tree,
        );
        if (!resolvedLedgerBaselineTree || baselineTreeOid !== resolvedLedgerBaselineTree) {
          violations.push({
            code: 3,
            check: "baseline_tree_parity",
            message: `characterization_baseline_tree (${JSON.stringify(ledger.characterization_baseline_tree)}) does not match baseline commit tree (${JSON.stringify(baselineTreeOid)})`,
          });
        }
      }
    }
  }

  if (hasBaseBranch) {
    branchOid = resolveCommitOid(repoDir, ledger.base_branch);
    if (!branchOid) {
      violations.push({
        code: 3,
        check: "git_base_branch",
        message: `base_branch (${JSON.stringify(ledger.base_branch)}) could not be resolved to a commit`,
      });
    } else {
      if (candidateOid) {
        const mb = runGit(repoDir, ["merge-base", branchOid, candidateOid], { allowFail: true });
        if (!mb.ok || !mb.stdout.trim()) {
          violations.push({
            code: 3,
            check: "git_base_branch",
            message: `Could not compute merge-base between base_branch "${ledger.base_branch}" and candidate commit`,
          });
        } else {
          prMergeBaseOid = mb.stdout.trim();
          if (!hasBaselineSha && migrateOid && !isAncestor(repoDir, prMergeBaseOid, migrateOid)) {
            violations.push({
              code: 3,
              check: "git_ancestry_baseline_to_migrate",
              message: `base_branch merge-base (${prMergeBaseOid.slice(0, 12)}) is not an ancestor of step1_migrate_sha (${migrateOid.slice(0, 12)})`,
            });
          }
        }
      }
      if (baselineOid) {
        const bmb = runGit(repoDir, ["merge-base", branchOid, baselineOid], { allowFail: true });
        if (!bmb.ok || !bmb.stdout.trim()) {
          violations.push({
            code: 3,
            check: "git_base_branch",
            message: `Could not compute merge-base between base_branch "${ledger.base_branch}" and characterization_baseline_sha`,
          });
        } else {
          baselineMergeBaseOid = bmb.stdout.trim();
        }
      }
    }
  }

  const baseOid = isDiagnosticNoop ? (prMergeBaseOid ?? baselineOid) : prMergeBaseOid;
  const baseTreeOid = baselineTreeOid ?? (baseOid ? resolveTreeOid(repoDir, baseOid) : null);

  // Verify base_sha / merge_base_sha on imported Pass 3 receipts when present
  for (const { label, receipt } of pass3Receipts) {
    if (isNonEmptyString(receipt.merge_base_sha)) {
      const recMbOid = resolveCommitOid(repoDir, receipt.merge_base_sha, {
        requireCommitObject: true,
      });
      if (!recMbOid || (baseOid && recMbOid !== baseOid)) {
        violations.push({
          code: 3,
          check: "pass3_receipt_base_parity",
          message: `${label}.merge_base_sha (${JSON.stringify(receipt.merge_base_sha)}) does not match PR merge-base (${baseOid ? baseOid.slice(0, 12) : "unresolved"})`,
        });
      }
    }
    if (isNonEmptyString(receipt.base_sha)) {
      const recBaseOid = resolveCommitOid(repoDir, receipt.base_sha, {
        requireCommitObject: true,
      });
      let baseMatches = false;
      if (recBaseOid && baseOid) {
        if (recBaseOid === baseOid || (branchOid && recBaseOid === branchOid)) {
          baseMatches = true;
        } else if (candidateOid) {
          const mbCheck = runGit(repoDir, ["merge-base", recBaseOid, candidateOid], { allowFail: true });
          if (mbCheck.ok && mbCheck.stdout.trim() === baseOid) {
            baseMatches = true;
          }
        }
      }
      if (!recBaseOid || (baseOid && !baseMatches)) {
        violations.push({
          code: 3,
          check: "pass3_receipt_base_parity",
          message: `${label}.base_sha (${JSON.stringify(receipt.base_sha)}) does not reconcile with PR base (${baseOid ? baseOid.slice(0, 12) : "unresolved"})`,
        });
      }
    }
  }

  // Bind step2 / step4 verification receipts to exact tested commit SHA and tree OIDs
  const receiptBindings = [
    ["step2_verify_after_migrate", receipts.step2_verify_after_migrate, migrateOid],
    ["step4_verify_after_delete", receipts.step4_verify_after_delete, candidateOid],
  ];
  for (const [stepName, rec, expectedOid] of receiptBindings) {
    if (!isPlainObject(rec)) continue;
    if (isNonEmptyString(rec.tested_sha)) {
      const testedOid = resolveCommitOid(repoDir, rec.tested_sha, { requireCommitObject: true });
      if (!testedOid || (expectedOid && testedOid !== expectedOid)) {
        violations.push({
          code: 3,
          check: "verify_receipt_sha_parity",
          message: `${stepName}.tested_sha (${JSON.stringify(rec.tested_sha)}) does not match expected commit (${expectedOid ? expectedOid.slice(0, 12) : "unresolved"})`,
        });
      }
    }
    if (isNonEmptyString(rec.tested_tree_oid) && expectedOid) {
      const expectedTree = resolveTreeOid(repoDir, expectedOid);
      const resolvedTestedTree = resolveTreeObjectOid(repoDir, rec.tested_tree_oid);
      if (!resolvedTestedTree || resolvedTestedTree !== expectedTree) {
        violations.push({
          code: 3,
          check: "verify_receipt_tree_parity",
          message: `${stepName}.tested_tree_oid (${JSON.stringify(rec.tested_tree_oid)}) does not match commit tree (${JSON.stringify(expectedTree)})`,
        });
      }
    }
    if (isNonEmptyString(rec.baseline_tree_oid) && baseTreeOid) {
      const resolvedRecBaseTree = resolveTreeObjectOid(repoDir, rec.baseline_tree_oid);
      if (!resolvedRecBaseTree || resolvedRecBaseTree !== baseTreeOid) {
        violations.push({
          code: 3,
          check: "baseline_tree_parity",
          message: `${stepName}.baseline_tree_oid (${JSON.stringify(rec.baseline_tree_oid)}) does not match baseline commit tree (${JSON.stringify(baseTreeOid)})`,
        });
      }
    }
  }

  return {
    violations,
    shas: {
      base_sha: baseOid,
      pr_merge_base_sha: prMergeBaseOid,
      base_branch_tip_sha: branchOid,
      characterization_baseline_sha: baselineOid,
      baseline_merge_base_sha: baselineMergeBaseOid,
      step1_migrate_sha: migrateOid,
      step3_delete_sha: deleteOid,
      candidate_sha: candidateOid,
      reviewed_sha: reviewedOid,
    },
  };
}

function getWorkingTreeDirtyPaths(repoDir) {
  const res = runGit(repoDir, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  const tokens = res.stdout.split("\0");
  const dirty = [];
  const isScratchPath = (p) => !p || p === ".scratch" || p.startsWith(".scratch/");
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const destPath = normalizePosixPath(entry.slice(3));
    let srcPath = null;
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      srcPath = tokens[i + 1] ? normalizePosixPath(tokens[i + 1]) : null;
      i += 1;
    }
    if (!isScratchPath(destPath)) {
      dirty.push(destPath);
    }
    if (srcPath && !isScratchPath(srcPath)) {
      dirty.push(srcPath);
    }
  }
  return dirty;
}

function getChangedFiles(repoDir, baseSha, headSha) {
  const res = runGit(repoDir, [
    "-c",
    "diff.external=",
    "-c",
    "core.fsmonitor=false",
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--name-only",
    "--no-renames",
    "-z",
    `${baseSha}..${headSha}`,
  ]);
  return res.stdout
    .split("\0")
    .filter((p) => p.length > 0)
    .map((p) => normalizePosixPath(p));
}

function getDeletedFiles(repoDir, baseSha, headSha) {
  const res = runGit(repoDir, [
    "-c",
    "diff.external=",
    "-c",
    "core.fsmonitor=false",
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--diff-filter=D",
    "--name-only",
    "-z",
    `${baseSha}..${headSha}`,
  ]);
  return res.stdout
    .split("\0")
    .filter((p) => p.length > 0)
    .map((p) => normalizePosixPath(p));
}

function getIntermediateDeletedBaselineFiles(repoDir, baseSha, headSha) {
  if (baseSha === headSha) return [];
  const logRes = runGit(
    repoDir,
    [
      "-c",
      "diff.external=",
      "-c",
      "core.fsmonitor=false",
      "log",
      "--no-renames",
      "--diff-filter=D",
      "--name-only",
      "-z",
      "--format=",
      `${baseSha}..${headSha}`,
    ],
    { allowFail: true },
  );
  if (!logRes.ok || !logRes.stdout) return [];
  const rawDeleted = new Set(
    logRes.stdout
      .split("\0")
      .map((p) => p.replace(/^\n+|\n+$/g, ""))
      .filter((p) => p.length > 0)
      .map((p) => normalizePosixPath(p)),
  );
  if (rawDeleted.size === 0) return [];
  const basePaths = getCommittedTreePaths(repoDir, baseSha);
  return [...rawDeleted].filter((p) => basePaths.has(p));
}

function validateVerifyReceipt(receipt, stepName, maxAllowedCoverageDropPp, violations) {
  if (!isPlainObject(receipt)) {
    violations.push({
      code: 13,
      check: stepName,
      message: `Missing required ${stepName} verification receipt`,
    });
    return;
  }
  if (!isNonEmptyString(receipt.tested_sha)) {
    violations.push({
      code: 13,
      check: stepName,
      message: `${stepName}.tested_sha is required to bind verification to the exact tested commit SHA`,
    });
  }
  if (receipt.exit_code !== 0) {
    violations.push({
      code: 13,
      check: stepName,
      message: `${stepName}.exit_code must be 0 (got ${JSON.stringify(receipt.exit_code)})`,
    });
  }
  if (!Number.isInteger(receipt.executed_tests) || receipt.executed_tests < 1) {
    violations.push({
      code: 13,
      check: stepName,
      message: `${stepName}.executed_tests must be an integer >= 1 (got ${JSON.stringify(receipt.executed_tests)})`,
    });
  }
  if (receipt.baseline_tests_untouched !== true) {
    violations.push({
      code: 13,
      check: stepName,
      message: `${stepName}.baseline_tests_untouched must be true (got ${JSON.stringify(receipt.baseline_tests_untouched)})`,
    });
  }
  if (
    typeof receipt.coverage_delta_pp !== "number" ||
    !Number.isFinite(receipt.coverage_delta_pp) ||
    receipt.coverage_delta_pp < -maxAllowedCoverageDropPp
  ) {
    violations.push({
      code: 13,
      check: stepName,
      message: `${stepName}.coverage_delta_pp (${JSON.stringify(receipt.coverage_delta_pp)}) drops below -${maxAllowedCoverageDropPp} pp floor`,
    });
  }
}

function getCommittedTreePaths(repoDir, treeSha) {
  const res = runGit(repoDir, ["ls-tree", "-r", "-z", "--name-only", "--full-tree", treeSha]);
  return new Set(
    res.stdout
      .split("\0")
      .filter((p) => p.length > 0)
      .map((p) => normalizePosixPath(p)),
  );
}

function isProductionEnvironment(rawEnv) {
  if (!isNonEmptyString(rawEnv)) return false;
  const env = rawEnv.trim().toLowerCase();
  if (/(?:staging|stage|dev|development|test|testing|qa|preprod|pre-prod|nonprod|non-prod|sandbox|local|preview|uat|canary)/i.test(env)) {
    return false;
  }
  return /^prod(?:uction)?(?:[-_/:.][a-z0-9._-]+)*$/i.test(env);
}

function readJsonReceiptSingleFd(repoDir, ledgerPath, deployRef) {
  const candidatePaths = isAbsolute(deployRef)
    ? [deployRef]
    : [
        resolve(repoDir, deployRef),
        ...(ledgerPath ? [resolve(dirname(ledgerPath), deployRef)] : []),
      ];
  for (const p of candidatePaths) {
    let fd = null;
    try {
      fd = openSync(p, "r");
      if (!fstatSync(fd).isFile()) {
        continue;
      }
      const raw = readFileSync(fd, "utf8");
      try {
        const parsed = JSON.parse(raw);
        return { found: true, validJson: isPlainObject(parsed), receipt: isPlainObject(parsed) ? parsed : null };
      } catch {
        return { found: true, validJson: false, receipt: null };
      }
    } catch {
      continue;
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          // ignore close errors
        }
      }
    }
  }
  return { found: false, validJson: false, receipt: null };
}

function checkLoopExpandContractAndChesterton(
  repoDir,
  ledger,
  batch,
  shas,
  maxAllowedCoverageDropPp,
  lockedBaselineTestPaths,
  effectiveMode,
  pass3Receipts,
  allowlist,
  allowHistoricalSha = false,
  nowMs = Date.now(),
  ledgerPath = null,
) {
  const violations = [];
  const receipts = batch.loop_receipts;
  const targetSha = shas.candidate_sha ?? shas.step3_delete_sha;
  const prDiffBaseSha =
    effectiveMode === "diagnostic_noop"
      ? (shas.pr_merge_base_sha ?? shas.base_sha)
      : shas.pr_merge_base_sha;
  const baselineLockSha = shas.characterization_baseline_sha ?? shas.base_sha;
  const changedFiles = getChangedFiles(repoDir, prDiffBaseSha, targetSha);
  const changedFileSet = new Set(changedFiles);

  const canonicalPolicy = resolveCanonicalReleasePolicy(
    repoDir,
    ledger.base_branch,
    shas.base_branch_tip_sha,
  );
  if (effectiveMode !== "diagnostic_noop") {
    if (canonicalPolicy.contradictory) {
      violations.push({
        code: 13,
        check: "release_status_policy_contradiction",
        message: `AGENTS.md at ${canonicalPolicy.ref ?? "base"} (${canonicalPolicy.sha ? canonicalPolicy.sha.slice(0, 12) : "unresolved"}) declares contradictory release_status values; failing closed to "released"`,
      });
    }
    if (ledger.release_status !== canonicalPolicy.status) {
      const originDetail = canonicalPolicy.found
        ? canonicalPolicy.declared
          ? `declared "${canonicalPolicy.status}" in ${canonicalPolicy.ref}:AGENTS.md`
          : `unstated in ${canonicalPolicy.ref}:AGENTS.md (defaults to "released")`
        : `AGENTS.md absent at ${canonicalPolicy.ref ?? "base"} (defaults to "released")`;
      violations.push({
        code: 13,
        check: "release_status_policy_mismatch",
        message: `ledger.release_status (${JSON.stringify(ledger.release_status)}) disagrees with canonical policy "${canonicalPolicy.status}" (${originDetail})`,
      });
    }
  }

  const pass3Summary = evaluatePass3Receipts(
    pass3Receipts,
    violations,
    batch,
    effectiveMode !== "diagnostic_noop" ? canonicalPolicy : null,
    ledger.release_status,
    effectiveMode,
  );

  if (effectiveMode === "diagnostic_noop") {
    const dirtyPaths = allowHistoricalSha ? [] : getWorkingTreeDirtyPaths(repoDir);
    const hasEdits =
      shas.step1_migrate_sha !== prDiffBaseSha ||
      shas.step3_delete_sha !== prDiffBaseSha ||
      targetSha !== prDiffBaseSha ||
      changedFiles.length > 0 ||
      batch.chesterton_deletions.length > 0 ||
      dirtyPaths.length > 0;
    if (hasEdits) {
      violations.push({
        code: 13,
        check: "diagnostic_noop_has_edits",
        message: `Batch "${batch.batch_id}" declares mode "diagnostic_noop" but contains committed or working-tree edits (${changedFiles.length} changed file(s), ${batch.chesterton_deletions.length} deletion(s), ${dirtyPaths.length} dirty path(s))`,
      });
    }
    if (!hasDiagnosticEvidence(ledger, batch)) {
      violations.push({
        code: 13,
        check: "diagnostic_noop_missing_reason",
        message: `Batch "${batch.batch_id}" in mode "diagnostic_noop" requires diagnostic_reason, stop_budget.stop_reason, deferred_cold_paths[], or route_queue[]`,
      });
    }
    return { violations, changedFiles, pass3Summary, canonicalPolicy };
  }

  const hasEdits =
    shas.step1_migrate_sha !== prDiffBaseSha ||
    targetSha !== prDiffBaseSha ||
    changedFiles.length > 0 ||
    batch.chesterton_deletions.length > 0;

  if (hasEdits) {
    if (
      ledger.characterization_baseline_sha === undefined ||
      ledger.characterization_baseline_sha === null
    ) {
      violations.push({
        code: 13,
        check: "characterization_baseline_required",
        message:
          "Edit batch requires explicit characterization_baseline_sha (use mode: \"diagnostic_noop\" only when zero edits occurred)",
      });
    }
    if (lockedBaselineTestPaths.length === 0) {
      violations.push({
        code: 13,
        check: "locked_baseline_tests_required",
        message:
          "Edit batch requires non-empty locked_baseline_test_paths[] (use mode: \"diagnostic_noop\" only when zero edits occurred)",
      });
    }
  }

  // Reject non-test, contract/DDL, or deletion edits smuggled inside mergeBase..characterization_baseline_sha
  if (
    shas.characterization_baseline_sha &&
    shas.baseline_merge_base_sha &&
    shas.baseline_merge_base_sha !== shas.characterization_baseline_sha
  ) {
    const baselineDeleted = getDeletedFiles(
      repoDir,
      shas.baseline_merge_base_sha,
      shas.characterization_baseline_sha,
    );
    if (baselineDeleted.length > 0) {
      violations.push({
        code: 13,
        check: "baseline_commit_contains_deletions",
        message: `characterization_baseline_sha (${shas.characterization_baseline_sha.slice(0, 12)}) deleted ${baselineDeleted.length} file(s) relative to base_branch: ${baselineDeleted.slice(0, 5).join(", ")}`,
      });
    }
    const baselineChanged = getChangedFiles(
      repoDir,
      shas.baseline_merge_base_sha,
      shas.characterization_baseline_sha,
    );
    const nonTestBaselineEdits = [];
    for (const relPath of baselineChanged) {
      const kind = classifyReleasedContractPath(
        repoDir,
        shas.baseline_merge_base_sha,
        shas.characterization_baseline_sha,
        relPath,
      );
      if (kind !== null) {
        violations.push({
          code: 13,
          check: "baseline_commit_contains_contract_or_ddl",
          message: `characterization_baseline_sha (${shas.characterization_baseline_sha.slice(0, 12)}) modifies ${kind} "${relPath}" relative to base_branch; baseline commits may add characterization tests/fixtures only`,
        });
      }
      if (!isAllowedBaselineTestPath(relPath)) {
        nonTestBaselineEdits.push(relPath);
      }
    }
    if (nonTestBaselineEdits.length > 0) {
      violations.push({
        code: 13,
        check: "baseline_commit_non_test_edits",
        message: `characterization_baseline_sha (${shas.characterization_baseline_sha.slice(0, 12)}) modifies ${nonTestBaselineEdits.length} non-test file(s) relative to base_branch: ${nonTestBaselineEdits.slice(0, 5).join(", ")}`,
      });
    }
  }

  validateVerifyReceipt(
    receipts.step2_verify_after_migrate,
    "step2_verify_after_migrate",
    maxAllowedCoverageDropPp,
    violations,
  );
  validateVerifyReceipt(
    receipts.step4_verify_after_delete,
    "step4_verify_after_delete",
    maxAllowedCoverageDropPp,
    violations,
  );

  // Reconcile actual git-deleted files across ALL commits (not only same-commit batches)
  const deletedFiles = getDeletedFiles(repoDir, prDiffBaseSha, targetSha);
  const nonQuarantinedDeletions = batch.chesterton_deletions.filter(
    (d) => d.tier !== "tier2_quarantined",
  );

  if (
    (nonQuarantinedDeletions.length > 0 || deletedFiles.length > 0) &&
    shas.step1_migrate_sha === shas.step3_delete_sha
  ) {
    violations.push({
      code: 13,
      check: "separate_migrate_and_delete_commits",
      message:
        "Batch contains non-quarantined deletions (or git-deleted files) but step1_migrate_sha equals step3_delete_sha; delete must occur in a separate commit after Verify #1",
    });
  }

  const declaredDeletedPaths = new Set(
    nonQuarantinedDeletions.map((d) => normalizePosixPath(d.path)),
  );
  const undeclaredDeletedFiles = deletedFiles.filter((p) => !declaredDeletedPaths.has(p));
  if (undeclaredDeletedFiles.length > 0) {
    violations.push({
      code: 13,
      check: "untracked_chesterton_deletions",
      message: `Git diff deleted ${undeclaredDeletedFiles.length} file(s) missing from non-quarantined chesterton_deletions[]: ${undeclaredDeletedFiles.slice(0, 5).join(", ")}`,
    });
  }

  if (shas.step1_migrate_sha !== shas.step3_delete_sha) {
    const earlyDeletedEndpoint = getDeletedFiles(repoDir, prDiffBaseSha, shas.step1_migrate_sha);
    const earlyDeletedIntermediate = getIntermediateDeletedBaselineFiles(
      repoDir,
      prDiffBaseSha,
      shas.step1_migrate_sha,
    );
    const earlyDeletedFiles = [...new Set([...earlyDeletedEndpoint, ...earlyDeletedIntermediate])];
    if (earlyDeletedFiles.length > 0) {
      violations.push({
        code: 13,
        check: "delete_before_verify1",
        message: `step1_migrate_sha deleted ${earlyDeletedFiles.length} file(s) before Verify #1: ${earlyDeletedFiles.slice(0, 5).join(", ")}`,
      });
    }
  }

  const review = receipts.step5_sha_locked_review;
  if (!isPlainObject(review)) {
    if (!pass3Summary) {
      violations.push({
        code: 13,
        check: "step5_sha_locked_review",
        message: "Missing required step5_sha_locked_review receipt",
      });
    }
  } else {
    if (
      review.review_status === "PENDING_INDEPENDENT_REVIEW" ||
      review.independent_review_pending === true
    ) {
      violations.push({
        code: 13,
        check: "pending_independent_review",
        message: "step5_sha_locked_review is marked PENDING_INDEPENDENT_REVIEW; independent review must complete before merge",
      });
    }
    for (const flag of [
      "migration_completeness_passed",
      "deletion_preservation_passed",
      "non_functional_gates_passed",
    ]) {
      const fallbackFromPass3 =
        pass3Summary && flag === "deletion_preservation_passed"
          ? pass3Summary.preservation_passed
          : pass3Summary && flag === "migration_completeness_passed"
            ? pass3Summary.migration_completeness_passed
            : pass3Summary && flag === "non_functional_gates_passed"
              ? pass3Summary.non_functional_gates_passed
              : undefined;
      const effectiveVal = review[flag] !== undefined ? review[flag] : fallbackFromPass3;
      if (effectiveVal !== true) {
        violations.push({
          code: 13,
          check: "step5_sha_locked_review",
          message: `step5_sha_locked_review.${flag} must be true (got ${JSON.stringify(review[flag])})`,
        });
      }
    }
  }

  // Independently verify locked_baseline_test_paths exist at baseline and were not modified in ANY commit
  const postBaselineChangedSet =
    baselineLockSha === prDiffBaseSha
      ? changedFileSet
      : new Set(getChangedFiles(repoDir, baselineLockSha, targetSha));
  for (const locked of lockedBaselineTestPaths) {
    if (!isAllowedBaselineTestPath(locked)) {
      violations.push({
        code: 13,
        check: "locked_baseline_tests_non_test_path",
        message: `Locked characterization baseline path "${locked}" is not a recognized test or fixture path`,
      });
    }
    const existsAtBase = runGit(repoDir, ["ls-tree", "-z", baselineLockSha, "--", locked], {
      allowFail: true,
    });
    const lsEntry = existsAtBase.ok
      ? existsAtBase.stdout.split("\0").find((e) => e.length > 0) ?? ""
      : "";
    if (!lsEntry) {
      violations.push({
        code: 13,
        check: "locked_baseline_tests_missing",
        message: `Locked characterization baseline test "${locked}" does not exist at baseline commit ${baselineLockSha.slice(0, 12)}`,
      });
      continue;
    }
    const tabIdx = lsEntry.indexOf("\t");
    const lsMeta = tabIdx !== -1 ? lsEntry.slice(0, tabIdx).trim().split(/\s+/) : [];
    const [lsMode, lsType] = lsMeta;
    if (lsType !== "blob" || (lsMode !== "100644" && lsMode !== "100755")) {
      violations.push({
        code: 13,
        check: "locked_baseline_tests_non_regular",
        message: `Locked characterization baseline test "${locked}" at ${baselineLockSha.slice(0, 12)} must be a regular file (100644/100755), got mode=${JSON.stringify(lsMode ?? null)} type=${JSON.stringify(lsType ?? null)}`,
      });
      continue;
    }
    const touchingLog = runGit(
      repoDir,
      ["log", "--full-history", "--format=%H", `${baselineLockSha}..${targetSha}`, "--", locked],
      { allowFail: true },
    );
    const touchingCommits = touchingLog.ok
      ? touchingLog.stdout.split(/\r?\n/).filter((line) => line.trim().length > 0)
      : [];
    if (postBaselineChangedSet.has(locked) || touchingCommits.length > 0) {
      const commitHint =
        touchingCommits.length > 0
          ? ` (touched by commit ${touchingCommits[0].slice(0, 12)})`
          : "";
      violations.push({
        code: 13,
        check: "locked_baseline_tests_immutable",
        message: `Locked characterization baseline test "${locked}" was modified in ${baselineLockSha.slice(0, 12)}..${targetSha.slice(0, 12)}${commitHint}`,
      });
    }
  }

  // Release-status vs Expand-Contract guard (always enforce against strict canonical policy!)
  const effectiveReleaseStatus =
    canonicalPolicy.status === "released" || ledger.release_status === "released"
      ? "released"
      : "pre-release";

  if (
    effectiveReleaseStatus === "pre-release" &&
    batch.expand_contract_stage !== "in_place_prerelease"
  ) {
    const hasExplicitPromise =
      batch.explicit_contract_promise === true ||
      isNonEmptyString(batch.explicit_contract_promise_ref);
    if (!hasExplicitPromise) {
      violations.push({
        code: 13,
        check: "prerelease_in_place_required",
        message: `release_status is "pre-release" with expand_contract_stage "${batch.expand_contract_stage}"; use "in_place_prerelease" unless explicit_contract_promise is declared`,
      });
    }
  }

  const isContractGoverned =
    effectiveReleaseStatus === "released" ||
    batch.explicit_contract_promise === true ||
    isNonEmptyString(batch.explicit_contract_promise_ref);

  if (isContractGoverned && batch.expand_contract_stage === "in_place_prerelease") {
    for (const relPath of changedFiles) {
      const kind = classifyReleasedContractPath(repoDir, prDiffBaseSha, targetSha, relPath);
      if (kind !== null) {
        violations.push({
          code: 13,
          check: "released_expand_contract_required",
          message: `release_status is "${effectiveReleaseStatus}"${batch.explicit_contract_promise ? " (explicit_contract_promise)" : ""} and diff touches ${kind} "${relPath}"; expand_contract_stage "in_place_prerelease" is forbidden (use expand/backfill/switch/relax_legacy_constraints/stop_legacy_writes/contract)`,
        });
      }
    }
  }

  // Under released (or explicit contract promise), reject destructive DDL & public contract/SDK removals during pre-contract stages
  const isPreContractStage =
    batch.expand_contract_stage === "expand" ||
    batch.expand_contract_stage === "backfill" ||
    batch.expand_contract_stage === "switch" ||
    batch.expand_contract_stage === "relax_legacy_constraints" ||
    batch.expand_contract_stage === "stop_legacy_writes";
  const allowConstraintRelaxation = batch.expand_contract_stage === "relax_legacy_constraints";
  if (isContractGoverned && isPreContractStage) {
    const deletedSet = new Set(deletedFiles);
    const hasHumanMigrationJudgment =
      isNonEmptyString(batch.migration_judgment_ref) ||
      isNonEmptyString(batch.human_migration_review_ref);

    for (const relPath of changedFiles) {
      const kind = classifyReleasedContractPath(repoDir, prDiffBaseSha, targetSha, relPath);
      if (kind === null) continue;

      if (deletedSet.has(relPath)) {
        violations.push({
          code: 13,
          check: "released_contract_removal_in_expand",
          message: `Cannot delete ${kind} "${relPath}" during stage "${batch.expand_contract_stage}" under release_status "${ledger.release_status}"; retire in stage "contract" with resolved contract_proof`,
        });
        continue;
      }

      if (/(?:^|\/)package\.json$/i.test(relPath)) {
        const pkg = inspectPackageJsonContractDiff(repoDir, prDiffBaseSha, targetSha, relPath);
        if (pkg.removals.length > 0) {
          violations.push({
            code: 13,
            check: "released_contract_removal_in_expand",
            message: `Breaking package.json contract removal in "${relPath}" during stage "${batch.expand_contract_stage}": ${pkg.removals.join(", ")}`,
          });
        }
        continue;
      }

      if (/\.prisma$/i.test(relPath)) {
        const beforePrisma = readCommittedText(repoDir, prDiffBaseSha, relPath) ?? "";
        const afterPrisma = readCommittedText(repoDir, targetSha, relPath) ?? "";
        const prismaRemovals = inspectPrismaRemovals(beforePrisma, afterPrisma);
        if (prismaRemovals.length > 0) {
          violations.push({
            code: 13,
            check: "released_destructive_ddl_in_expand",
            message: `Destructive Prisma schema removal in "${relPath}" during stage "${batch.expand_contract_stage}": ${prismaRemovals.join(", ")}`,
          });
        }
        continue;
      }

      if (/\.sql$/i.test(relPath)) {
        const { beforeStmts, afterStmts, added } = getChangedSqlStatements(
          repoDir,
          prDiffBaseSha,
          targetSha,
          relPath,
        );
        const beforeTables = new Map();
        for (const s of beforeStmts) {
          const parsed = extractCreateTableColumns(s);
          if (parsed) beforeTables.set(parsed.tableName, parsed.cols);
        }
        const afterTables = new Map();
        for (const s of afterStmts) {
          const parsed = extractCreateTableColumns(s);
          if (parsed) afterTables.set(parsed.tableName, parsed.cols);
        }
        for (const [tableName, oldCols] of beforeTables.entries()) {
          if (!afterTables.has(tableName)) {
            violations.push({
              code: 13,
              check: "released_destructive_ddl_in_expand",
              message: `Declarative DDL "${relPath}" drops table "${tableName}" during stage "${batch.expand_contract_stage}"`,
            });
            continue;
          }
          const newCols = afterTables.get(tableName);
          const droppedCols = [...oldCols].filter((c) => !newCols.has(c));
          if (droppedCols.length > 0) {
            violations.push({
              code: 13,
              check: "released_destructive_ddl_in_expand",
              message: `Declarative DDL "${relPath}" drops column(s) (${droppedCols.join(", ")}) from table "${tableName}" during stage "${batch.expand_contract_stage}"`,
            });
          }
        }
        for (const stmt of added) {
          const cls = classifySqlStatementForExpand(stmt, { allowConstraintRelaxation });
          if (cls === "destructive") {
            violations.push({
              code: 13,
              check: "released_destructive_ddl_in_expand",
              message: `Destructive or narrowing SQL in "${relPath}" during stage "${batch.expand_contract_stage}": ${stmt.slice(0, 120)}`,
            });
          } else if (cls === "unclassifiable" && !hasHumanMigrationJudgment) {
            violations.push({
              code: 13,
              check: "released_unclassifiable_sql_requires_human_judgment",
              message: `Unclassifiable SQL in "${relPath}" during stage "${batch.expand_contract_stage}" requires explicit human migration judgment (migration_judgment_ref or route_queue[]): ${stmt.slice(0, 120)}`,
            });
          }
        }
        continue;
      }

      if (kind === "ddl" && /\.(?:py|rb|[mc]?[jt]s)$/i.test(relPath)) {
        const hits = inspectCodeMigrationDestructiveOps(repoDir, prDiffBaseSha, targetSha, relPath, {
          allowConstraintRelaxation,
        });
        if (hits.length > 0) {
          violations.push({
            code: 13,
            check: "released_destructive_ddl_in_expand",
            message: `Destructive migration operation(s) (${hits.join(", ")}) in "${relPath}" during stage "${batch.expand_contract_stage}"`,
          });
        }
      }
    }
  }

  // Released (or explicitly promised) Phase 4 stage 1: relax_legacy_constraints requires grounded backfill + switch production proof
  if (batch.expand_contract_stage === "relax_legacy_constraints" && isContractGoverned) {
    const proof = isPlainObject(batch.phase4_proof)
      ? batch.phase4_proof
      : isPlainObject(batch.contract_proof)
        ? batch.contract_proof
        : batch;
    const missing = [];
    const transitionId = isNonEmptyString(proof.transition_id)
      ? proof.transition_id.trim()
      : isNonEmptyString(batch.transition_id)
        ? batch.transition_id.trim()
        : null;
    if (!transitionId) {
      missing.push("non-empty transition_id tying constraint relaxation to its logical transition");
    }
    if (proof.backfill_verified !== true && proof.backfill_completed !== true) {
      missing.push("backfill_verified === true (or backfill_completed === true)");
    }
    if (proof.switch_verified !== true) {
      missing.push("switch_verified === true");
    }
    const deployRef = isNonEmptyString(proof.deployment_proof_ref)
      ? proof.deployment_proof_ref.trim()
      : isNonEmptyString(proof.rollout_proof_ref)
        ? proof.rollout_proof_ref.trim()
        : isNonEmptyString(proof.switch_proof_ref)
          ? proof.switch_proof_ref.trim()
          : null;
    if (!deployRef) {
      missing.push("resolvable deployment_proof_ref JSON receipt proving backfill + production switch");
    } else {
      const loaded = readJsonReceiptSingleFd(repoDir, ledgerPath, deployRef);
      if (!loaded.found) {
        missing.push(`deployment_proof_ref "${deployRef}" could not be resolved to an existing receipt file`);
      } else if (!loaded.validJson || !loaded.receipt) {
        missing.push(`deployment_proof_ref "${deployRef}" must contain a valid JSON object`);
      } else {
        const deployReceipt = loaded.receipt;
        if (transitionId && deployReceipt.transition_id !== transitionId) {
          missing.push(
            `deployment receipt transition_id (${JSON.stringify(deployReceipt.transition_id ?? null)}) must match "${transitionId}"`,
          );
        }
        const rawExpandSha =
          deployReceipt.expand_sha ?? deployReceipt.deployed_sha ?? deployReceipt.deployed_revision ?? null;
        const receiptExpandOid = resolveCommitOid(repoDir, rawExpandSha, { requireCommitObject: true });
        if (
          !receiptExpandOid ||
          !shas.pr_merge_base_sha ||
          !isAncestor(repoDir, receiptExpandOid, shas.pr_merge_base_sha) ||
          receiptExpandOid === targetSha
        ) {
          missing.push(
            `deployment receipt expand_sha (${JSON.stringify(rawExpandSha)}) must resolve to a prior deployed commit already merged into base_branch`,
          );
        }
        if (!isProductionEnvironment(deployReceipt.target_environment) || deployReceipt.staging_only === true || proof.staging_only === true) {
          missing.push(
            `deployment receipt target_environment (${JSON.stringify(deployReceipt.target_environment ?? null)}) must be an explicit production environment (staging-only proof is insufficient)`,
          );
        }
        if (
          deployReceipt.backfill_verified !== true &&
          deployReceipt.backfill_completed !== true &&
          !isNonEmptyString(deployReceipt.backfill_observation)
        ) {
          missing.push("deployment receipt backfill_verified === true (or non-empty backfill_observation)");
        }
        if (deployReceipt.switch_verified !== true || !isNonEmptyString(deployReceipt.switch_observation)) {
          missing.push("deployment receipt switch_verified === true and non-empty switch_observation");
        }
        try {
          const switchMs = parseStrictRfc3339Ms(
            deployReceipt.switch_verified_at_utc,
            "deployment receipt switch_verified_at_utc",
          );
          if (switchMs > nowMs + MAX_CLOCK_SKEW_MS) {
            missing.push("deployment receipt switch_verified_at_utc cannot be in the future");
          }
        } catch {
          missing.push("deployment receipt valid switch_verified_at_utc timestamp");
        }
      }
    }
    if (missing.length > 0) {
      violations.push({
        code: 13,
        check: "released_relax_constraints_prerequisites_required",
        message: `relax_legacy_constraints batch "${batch.batch_id}" under release_status "${effectiveReleaseStatus}" lacks grounded backfill+switch production proof: ${missing.join("; ")}`,
      });
    }
  }

  // Released (or explicitly promised) Phase 4 stage 2: stop_legacy_writes requires stopped-writers proof & explicit rollback point-of-no-return
  if (batch.expand_contract_stage === "stop_legacy_writes" && isContractGoverned) {
    const proof = isPlainObject(batch.phase4_proof)
      ? batch.phase4_proof
      : isPlainObject(batch.contract_proof)
        ? batch.contract_proof
        : batch;
    const missing = [];
    const transitionId = isNonEmptyString(proof.transition_id)
      ? proof.transition_id.trim()
      : isNonEmptyString(batch.transition_id)
        ? batch.transition_id.trim()
        : null;
    if (!transitionId) {
      missing.push("non-empty transition_id tying stop_legacy_writes to its logical transition");
    }
    if (
      proof.legacy_constraints_relaxed !== true &&
      !isNonEmptyString(proof.legacy_constraints_na_reason)
    ) {
      missing.push("legacy_constraints_relaxed === true (or explicit legacy_constraints_na_reason)");
    }
    if (proof.legacy_writers_stopped !== true && proof.drain_completed !== true) {
      missing.push("legacy_writers_stopped === true (or drain_completed === true)");
    }
    let rollbackPonr = isNonEmptyString(proof.rollback_point_of_no_return)
      ? proof.rollback_point_of_no_return.trim()
      : isNonEmptyString(proof.point_of_no_return)
        ? proof.point_of_no_return.trim()
        : null;

    const deployRef = isNonEmptyString(proof.deployment_proof_ref)
      ? proof.deployment_proof_ref.trim()
      : isNonEmptyString(proof.rollout_proof_ref)
        ? proof.rollout_proof_ref.trim()
        : isNonEmptyString(proof.drain_proof_ref)
          ? proof.drain_proof_ref.trim()
          : null;
    if (!deployRef) {
      missing.push("resolvable deployment_proof_ref JSON receipt verifying legacy writers stopped in production");
    } else {
      const loaded = readJsonReceiptSingleFd(repoDir, ledgerPath, deployRef);
      if (!loaded.found) {
        missing.push(`deployment_proof_ref "${deployRef}" could not be resolved to an existing receipt file`);
      } else if (!loaded.validJson || !loaded.receipt) {
        missing.push(`deployment_proof_ref "${deployRef}" must contain a valid JSON object`);
      } else {
        const deployReceipt = loaded.receipt;
        if (transitionId && deployReceipt.transition_id !== transitionId) {
          missing.push(
            `deployment receipt transition_id (${JSON.stringify(deployReceipt.transition_id ?? null)}) must match "${transitionId}"`,
          );
        }
        const rawExpandSha =
          deployReceipt.expand_sha ?? deployReceipt.deployed_sha ?? deployReceipt.deployed_revision ?? null;
        const receiptExpandOid = resolveCommitOid(repoDir, rawExpandSha, { requireCommitObject: true });
        if (
          !receiptExpandOid ||
          !shas.pr_merge_base_sha ||
          !isAncestor(repoDir, receiptExpandOid, shas.pr_merge_base_sha) ||
          receiptExpandOid === targetSha
        ) {
          missing.push(
            `deployment receipt expand_sha (${JSON.stringify(rawExpandSha)}) must resolve to a prior deployed commit already merged into base_branch`,
          );
        }
        if (!isProductionEnvironment(deployReceipt.target_environment) || deployReceipt.staging_only === true || proof.staging_only === true) {
          missing.push(
            `deployment receipt target_environment (${JSON.stringify(deployReceipt.target_environment ?? null)}) must be an explicit production environment (staging-only proof is insufficient)`,
          );
        }
        if (deployReceipt.switch_verified !== true || !isNonEmptyString(deployReceipt.switch_observation)) {
          missing.push("deployment receipt switch_verified === true and non-empty switch_observation");
        }
        try {
          const switchMs = parseStrictRfc3339Ms(
            deployReceipt.switch_verified_at_utc,
            "deployment receipt switch_verified_at_utc",
          );
          if (switchMs > nowMs + MAX_CLOCK_SKEW_MS) {
            missing.push("deployment receipt switch_verified_at_utc cannot be in the future");
          }
        } catch {
          missing.push("deployment receipt valid switch_verified_at_utc timestamp");
        }
        const writersStopped =
          deployReceipt.legacy_writers_stopped === true || deployReceipt.drain_completed === true;
        const stoppedObs = isNonEmptyString(deployReceipt.legacy_writers_stopped_observation)
          ? deployReceipt.legacy_writers_stopped_observation.trim()
          : isNonEmptyString(deployReceipt.drain_observation)
            ? deployReceipt.drain_observation.trim()
            : null;
        if (!writersStopped || !stoppedObs) {
          missing.push(
            "deployment receipt legacy_writers_stopped === true (or drain_completed === true) with non-empty observation",
          );
        }
        if (!rollbackPonr) {
          rollbackPonr = isNonEmptyString(deployReceipt.rollback_point_of_no_return)
            ? deployReceipt.rollback_point_of_no_return.trim()
            : isNonEmptyString(deployReceipt.point_of_no_return)
              ? deployReceipt.point_of_no_return.trim()
              : null;
        }
      }
    }
    if (!rollbackPonr) {
      missing.push("non-empty rollback_point_of_no_return naming the first new-only write closing N-1 rollback");
    }
    if (missing.length > 0) {
      violations.push({
        code: 13,
        check: "released_stop_legacy_writes_prerequisites_required",
        message: `stop_legacy_writes batch "${batch.batch_id}" under release_status "${effectiveReleaseStatus}" lacks stopped-writers / rollback point-of-no-return proof: ${missing.join("; ")}`,
      });
    }
  }

  // Released (or explicitly promised) contract batches MUST carry resolved prior expand deployment & grounded switch/drain proof
  if (batch.expand_contract_stage === "contract" && isContractGoverned) {
    const proof = isPlainObject(batch.contract_proof) ? batch.contract_proof : batch;
    const missing = [];
    const expandBatchId = isNonEmptyString(proof.expand_batch_id)
      ? proof.expand_batch_id.trim()
      : null;
    const transitionId = isNonEmptyString(proof.transition_id)
      ? proof.transition_id.trim()
      : isNonEmptyString(batch.transition_id)
        ? batch.transition_id.trim()
        : null;

    if (!transitionId) {
      missing.push("non-empty transition_id tying contract to its logical transition");
    }

    let resolvedPriorExpandOid = null;
    if (expandBatchId) {
      if (expandBatchId === batch.batch_id) {
        missing.push("expand_batch_id must reference a prior batch (cannot reference self)");
      } else {
        const priorBatch = ledger.pr_batches.find(
          (item) => isPlainObject(item) && item.batch_id === expandBatchId,
        );
        if (!priorBatch) {
          missing.push(`expand_batch_id "${expandBatchId}" not found in pr_batches[]`);
        } else {
          if (
            priorBatch.expand_contract_stage !== "expand" &&
            priorBatch.expand_contract_stage !== "backfill" &&
            priorBatch.expand_contract_stage !== "switch" &&
            priorBatch.expand_contract_stage !== "relax_legacy_constraints" &&
            priorBatch.expand_contract_stage !== "stop_legacy_writes"
          ) {
            missing.push(
              `expand_batch_id "${expandBatchId}" must be a prior expand/backfill/switch/relax_legacy_constraints/stop_legacy_writes batch (got stage "${priorBatch.expand_contract_stage}")`,
            );
          }
          if (priorBatch.pr_status !== "MERGED") {
            missing.push(
              `prior batch "${expandBatchId}" must be MERGED before contract (got pr_status=${JSON.stringify(priorBatch.pr_status ?? null)})`,
            );
          }
          const priorTransitionId = isNonEmptyString(priorBatch.transition_id)
            ? priorBatch.transition_id.trim()
            : isPlainObject(priorBatch.contract_proof) &&
                isNonEmptyString(priorBatch.contract_proof.transition_id)
              ? priorBatch.contract_proof.transition_id.trim()
              : null;
          if (transitionId && priorTransitionId !== transitionId) {
            missing.push(
              `prior batch "${expandBatchId}" transition_id (${JSON.stringify(priorTransitionId)}) does not match contract transition_id (${JSON.stringify(transitionId)})`,
            );
          }
          const priorRawSha = isPlainObject(priorBatch.loop_receipts)
            ? (priorBatch.loop_receipts.candidate_sha ??
              priorBatch.loop_receipts.step3_delete_sha ??
              priorBatch.loop_receipts.step1_migrate_sha)
            : null;
          const priorOid = resolveCommitOid(repoDir, priorRawSha, { requireCommitObject: true });
          if (
            !priorOid ||
            !shas.pr_merge_base_sha ||
            !isAncestor(repoDir, priorOid, shas.pr_merge_base_sha) ||
            priorOid === targetSha
          ) {
            missing.push(
              `prior batch "${expandBatchId}" commit (${JSON.stringify(priorRawSha)}) must resolve to a git commit already merged into base_branch before this contract PR`,
            );
          } else {
            resolvedPriorExpandOid = priorOid;
          }
        }
      }
    }

    if (proof.switch_verified !== true) {
      missing.push("switch_verified === true");
    }
    if (proof.drain_completed !== true) {
      missing.push("drain_completed === true");
    }

    const deployRef = isNonEmptyString(proof.deployment_proof_ref)
      ? proof.deployment_proof_ref.trim()
      : isNonEmptyString(proof.drain_proof_ref)
        ? proof.drain_proof_ref.trim()
        : isNonEmptyString(proof.rollout_proof_ref)
          ? proof.rollout_proof_ref.trim()
          : null;

    if (!deployRef) {
      missing.push("resolvable deployment_proof_ref JSON receipt");
    } else {
      const loaded = readJsonReceiptSingleFd(repoDir, ledgerPath, deployRef);
      if (!loaded.found) {
        missing.push(`deployment_proof_ref "${deployRef}" could not be resolved to an existing receipt file`);
      } else if (!loaded.validJson || !loaded.receipt) {
        missing.push(`deployment_proof_ref "${deployRef}" must contain a valid JSON object`);
      } else {
        const deployReceipt = loaded.receipt;
        if (transitionId && deployReceipt.transition_id !== transitionId) {
          missing.push(
            `deployment receipt transition_id (${JSON.stringify(deployReceipt.transition_id ?? null)}) must match "${transitionId}"`,
          );
        }
        const rawExpandSha =
          deployReceipt.expand_sha ??
          deployReceipt.deployed_sha ??
          deployReceipt.deployed_revision ??
          null;
        const receiptExpandOid = resolveCommitOid(repoDir, rawExpandSha, {
          requireCommitObject: true,
        });
        if (
          !receiptExpandOid ||
          !shas.pr_merge_base_sha ||
          !isAncestor(repoDir, receiptExpandOid, shas.pr_merge_base_sha) ||
          receiptExpandOid === targetSha
        ) {
          missing.push(
            `deployment receipt expand_sha (${JSON.stringify(rawExpandSha)}) must resolve to a prior deployed commit already merged into base_branch (unmerged same-PR expand_sha is forbidden)`,
          );
        } else if (resolvedPriorExpandOid && receiptExpandOid !== resolvedPriorExpandOid) {
          missing.push(
            `deployment receipt expand_sha (${receiptExpandOid.slice(0, 12)}) does not match prior expand batch commit (${resolvedPriorExpandOid.slice(0, 12)})`,
          );
        }
        if (!isProductionEnvironment(deployReceipt.target_environment) || deployReceipt.staging_only === true || proof.staging_only === true) {
          missing.push(
            `deployment receipt target_environment (${JSON.stringify(deployReceipt.target_environment ?? null)}) must be an explicit production environment (staging-only verification is insufficient for contract drops)`,
          );
        }
        if (
          deployReceipt.legacy_writes_stopped === false ||
          deployReceipt.legacy_writers_stopped === false
        ) {
          missing.push("deployment receipt reports legacy writers are not stopped");
        }
        if (deployReceipt.switch_verified !== true || !isNonEmptyString(deployReceipt.switch_observation)) {
          missing.push("deployment receipt switch_verified === true and non-empty switch_observation");
        }
        if (deployReceipt.drain_completed !== true || !isNonEmptyString(deployReceipt.drain_observation)) {
          missing.push("deployment receipt drain_completed === true and non-empty drain_observation");
        }
        let switchMs = null;
        let drainMs = null;
        try {
          switchMs = parseStrictRfc3339Ms(
            deployReceipt.switch_verified_at_utc,
            "deployment receipt switch_verified_at_utc",
          );
          if (switchMs > nowMs + MAX_CLOCK_SKEW_MS) {
            missing.push("deployment receipt switch_verified_at_utc cannot be in the future");
          }
        } catch {
          missing.push("deployment receipt valid switch_verified_at_utc timestamp");
        }
        try {
          drainMs = parseStrictRfc3339Ms(
            deployReceipt.drain_completed_at_utc,
            "deployment receipt drain_completed_at_utc",
          );
          if (drainMs > nowMs + MAX_CLOCK_SKEW_MS) {
            missing.push("deployment receipt drain_completed_at_utc cannot be in the future");
          }
        } catch {
          missing.push("deployment receipt valid drain_completed_at_utc timestamp");
        }
        if (switchMs !== null && drainMs !== null && drainMs < switchMs) {
          missing.push("deployment receipt drain_completed_at_utc cannot precede switch_verified_at_utc");
        }
      }
    }

    if (missing.length > 0) {
      violations.push({
        code: 13,
        check: "released_contract_prerequisites_required",
        message: `contract batch "${batch.batch_id}" under release_status "${ledger.release_status}" lacks grounded rollout/switch/drain proof: ${missing.join("; ")}`,
      });
    }
  }

  // Verify quarantined paths (--quarantine-allowlist AND tier2_quarantined) actually exist at targetSha
  const hasQuarantinedDeletions = batch.chesterton_deletions.some(
    (d) => d.tier === "tier2_quarantined",
  );
  const needsTreePaths =
    allowlist.exact.size > 0 ||
    allowlist.prefixes.length > 0 ||
    allowlist.scoped.size > 0 ||
    hasQuarantinedDeletions;
  const committedPaths = needsTreePaths ? getCommittedTreePaths(repoDir, targetSha) : null;

  if (committedPaths) {
    for (const exactPath of allowlist.exact) {
      if (!committedPaths.has(exactPath)) {
        violations.push({
          code: 13,
          check: "quarantine_allowlist_missing_path",
          message: `Quarantine allowlist path "${exactPath}" does not exist at ${targetSha.slice(0, 12)}; quarantined code must remain on disk until explicitly deleted`,
        });
      }
    }
    for (const [scopedPath, syms] of allowlist.scoped.entries()) {
      if (!committedPaths.has(scopedPath)) {
        violations.push({
          code: 13,
          check: "quarantine_allowlist_missing_path",
          message: `Quarantine allowlist path "${scopedPath}" does not exist at ${targetSha.slice(0, 12)}; quarantined code must remain on disk until explicitly deleted`,
        });
      } else {
        const blobText = readCommittedText(repoDir, targetSha, scopedPath);
        for (const sym of syms) {
          if (blobText === null || !blobRetainsSymbol(blobText, scopedPath, sym)) {
            violations.push({
              code: 13,
              check: "quarantine_symbol_missing",
              message: `Quarantine allowlist symbol "${sym}" was not found in non-comment code of "${scopedPath}" at ${targetSha.slice(0, 12)}`,
            });
          }
        }
      }
    }
    for (const prefix of allowlist.prefixes) {
      let matched = false;
      for (const committed of committedPaths) {
        if (committed.startsWith(prefix)) {
          matched = true;
          break;
        }
      }
      if (!matched) {
        violations.push({
          code: 13,
          check: "quarantine_allowlist_missing_path",
          message: `Quarantine allowlist directory prefix "${prefix}" matches zero committed files at ${targetSha.slice(0, 12)}`,
        });
      }
    }
  }

  // Chesterton's Fence 2-tier deletion audit
  for (const del of batch.chesterton_deletions) {
    if (!del.tier.startsWith("tier2_")) continue;
    if (del.git_blame_checked !== true) {
      violations.push({
        code: 13,
        check: "chesterton_tier2_proof",
        message: `Tier-2 deletion "${del.symbol}" (${del.path}) lacks git_blame_checked === true`,
      });
      continue;
    }
    const isQuarantined = del.tier === "tier2_quarantined";
    const isTelemetryProven =
      del.tier === "tier2_telemetry_proven" && isNonEmptyString(del.telemetry_proof_ref);
    if (!isQuarantined && !isTelemetryProven) {
      violations.push({
        code: 13,
        check: "chesterton_tier2_proof",
        message: `Tier-2 deletion "${del.symbol}" (${del.path}, tier=${del.tier}) requires tier2_quarantined or tier2_telemetry_proven with non-empty telemetry_proof_ref`,
      });
    }
    if (isQuarantined && committedPaths) {
      const normDelPath = normalizePosixPath(del.path);
      if (!committedPaths.has(normDelPath)) {
        violations.push({
          code: 13,
          check: "quarantine_path_missing",
          message: `Tier-2 quarantined path "${del.path}" (${del.symbol}) does not exist at ${targetSha.slice(0, 12)}; physically deleted code cannot be labeled tier2_quarantined`,
        });
      } else {
        const blobText = readCommittedText(repoDir, targetSha, normDelPath);
        if (blobText === null || !blobRetainsSymbol(blobText, normDelPath, del.symbol)) {
          violations.push({
            code: 13,
            check: "quarantine_symbol_missing",
            message: `Tier-2 quarantined symbol "${del.symbol}" was not found in non-comment code of "${del.path}" at ${targetSha.slice(0, 12)}; physically deleted symbols cannot be labeled tier2_quarantined`,
          });
        }
      }
    }
  }

  return { violations, changedFiles, pass3Summary, canonicalPolicy };
}

const MAX_SCAN_FILE_BYTES = 2 * 1024 * 1024;
const MAX_REPORTED_LEGACY_MATCHES = 200;
const CAT_FILE_BATCH_MAX_BYTES = 32 * 1024 * 1024;
const CAT_FILE_BATCH_MAX_ITEMS = 500;

function canonicalRealpath(p) {
  const resolved =
    typeof realpathSync.native === "function" ? realpathSync.native(p) : realpathSync(p);
  const stripped = process.platform === "win32" ? resolved.replace(/^\\\\\?\\/, "") : resolved;
  return process.platform === "win32" && /^[A-Z]:/.test(stripped)
    ? stripped[0].toLowerCase() + stripped.slice(1)
    : stripped;
}

function toRepoRelativePosix(realRepoRoot, candidatePath) {
  let rel = relative(realRepoRoot, candidatePath);
  if (
    process.platform === "win32" &&
    (!rel || isAbsolute(rel) || rel.startsWith(".."))
  ) {
    const rootLower = realRepoRoot.toLowerCase();
    const candLower = candidatePath.toLowerCase();
    const prefix = rootLower.endsWith("\\") ? rootLower : `${rootLower}\\`;
    if (candLower.startsWith(prefix)) {
      rel = candidatePath.slice(prefix.length);
    }
  }
  if (!rel || rel === "." || isAbsolute(rel)) return null;
  const norm = posix.normalize(rel.replaceAll("\\", "/")).replace(/^(?:\.\/)+/, "");
  if (!norm || norm === "." || norm === ".." || norm.startsWith("../")) return null;
  return norm;
}

function computeSkipRelPaths(repoDir, filePaths) {
  const realRepoRoot = canonicalRealpath(repoDir);
  const skipRelPaths = new Set();
  for (const filePath of filePaths) {
    if (!filePath) continue;
    if (existsSync(filePath)) {
      try {
        const realFile = canonicalRealpath(filePath);
        const rel = toRepoRelativePosix(realRepoRoot, realFile);
        if (rel) skipRelPaths.add(rel);
      } catch {
        // Fall through to parent-dir check below.
      }
    }
    const parentDir = dirname(filePath);
    if (existsSync(parentDir)) {
      try {
        const realParent = canonicalRealpath(parentDir);
        const linkRel = toRepoRelativePosix(realRepoRoot, resolve(realParent, basename(filePath)));
        if (linkRel) skipRelPaths.add(linkRel);
      } catch {
        // Ignore unresolvable paths outside the repository.
      }
    }
  }
  return skipRelPaths;
}

function readGitBlobsInBatches(repoDir, candidates, onBlob) {
  let idx = 0;
  while (idx < candidates.length) {
    const batch = [];
    let estBytes = 0;
    while (
      idx < candidates.length &&
      batch.length < CAT_FILE_BATCH_MAX_ITEMS &&
      (batch.length === 0 || estBytes + candidates[idx].size + 128 <= CAT_FILE_BATCH_MAX_BYTES)
    ) {
      batch.push(candidates[idx]);
      estBytes += candidates[idx].size + 128;
      idx += 1;
    }

    const input = `${batch.map((item) => item.oid).join("\n")}\n`;
    const buf = runGitBuffer(repoDir, ["cat-file", "--batch"], { input });

    let offset = 0;
    for (const item of batch) {
      const nl = buf.indexOf(0x0a, offset);
      if (nl === -1) {
        throw new GateError(1, `Unexpected truncated git cat-file --batch header for ${item.relPath}`);
      }
      const header = buf.subarray(offset, nl).toString("utf8");
      const parts = header.split(" ");
      if (parts.length < 3 || parts[0] !== item.oid || parts[1] !== "blob") {
        throw new GateError(1, `Unable to read committed blob ${item.oid} (${item.relPath}): ${header}`);
      }
      const byteLen = Number.parseInt(parts[2], 10);
      const contentStart = nl + 1;
      const contentEnd = contentStart + byteLen;
      if (!Number.isFinite(byteLen) || byteLen < 0 || contentEnd > buf.length) {
        throw new GateError(1, `Unexpected truncated git cat-file --batch body for ${item.relPath}`);
      }
      onBlob(item, buf.subarray(contentStart, contentEnd));
      offset = contentEnd + 1;
    }
  }
}

function stripSourceCommentsForSymbolCheck(text, relPath) {
  const hashComments = /\.(?:py|rb|sh|bash|zsh|ya?ml|toml|pl|r|conf|ini)$/i.test(relPath);
  const sqlComments = /\.sql$/i.test(relPath);
  if (sqlComments) {
    return stripSqlCommentsAndLiterals(text);
  }
  let out = "";
  let i = 0;
  let inString = null;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (ch === "\\" && i + 1 < text.length) {
        out += text[i + 1];
        i += 2;
        continue;
      }
      if (ch === inString) {
        inString = null;
      }
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      inString = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (!hashComments && ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      continue;
    }
    if (!hashComments && ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1;
      i = Math.min(text.length, i + 2);
      out += " ";
      continue;
    }
    if (hashComments && ch === "#") {
      while (i < text.length && text[i] !== "\n") i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function blobRetainsSymbol(blobText, relPath, symbol) {
  if (!isNonEmptyString(symbol) || typeof blobText !== "string") return false;
  const stripped = stripSourceCommentsForSymbolCheck(blobText, relPath);
  const sym = symbol.trim();
  const escaped = sym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const startBoundary = /^[A-Za-z0-9_$]/.test(sym) ? "(?<![A-Za-z0-9_$])" : "";
  const endBoundary = /[A-Za-z0-9_$]$/.test(sym) ? "(?![A-Za-z0-9_$])" : "";
  return new RegExp(`${startBoundary}${escaped}${endBoundary}`).test(stripped);
}

function loadQuarantineAllowlist(allowlistPath) {
  if (!allowlistPath) {
    return { exact: new Set(), prefixes: [], scoped: new Map() };
  }
  const raw = readJsonFile(allowlistPath, "quarantine-allowlist");
  let entries;
  if (Array.isArray(raw)) {
    entries = raw;
  } else if (isPlainObject(raw) && Array.isArray(raw.paths)) {
    entries = raw.paths;
  } else if (isPlainObject(raw) && Array.isArray(raw.entries)) {
    entries = raw.entries;
  } else {
    throw new GateError(
      2,
      'quarantine-allowlist must be a JSON array or an object with a "paths" or "entries" array',
    );
  }

  const exact = new Set();
  const prefixes = [];
  const scoped = new Map();

  function addScoped(normPath, sym) {
    if (!isNonEmptyString(sym)) {
      throw new GateError(2, `quarantine-allowlist symbol for "${normPath}" must be a non-empty string`);
    }
    let set = scoped.get(normPath);
    if (!set) {
      set = new Set();
      scoped.set(normPath, set);
    }
    set.add(sym.trim());
  }

  for (let i = 0; i < entries.length; i += 1) {
    const item = entries[i];
    if (isPlainObject(item)) {
      const norm = canonicalizeUserRepoRelPath(item.path, `quarantine-allowlist entry [${i}].path`);
      const hasSingleSym = item.symbol !== undefined && item.symbol !== null;
      const hasMultiSyms = Array.isArray(item.symbols);
      if (hasSingleSym || hasMultiSyms) {
        if (norm.endsWith("/")) {
          throw new GateError(2, `quarantine-allowlist symbol-scoped entry [${i}] cannot use a directory prefix: ${JSON.stringify(item.path)}`);
        }
        if (hasSingleSym) addScoped(norm, item.symbol);
        if (hasMultiSyms) {
          if (item.symbols.length === 0) {
            throw new GateError(2, `quarantine-allowlist entry [${i}].symbols must be non-empty`);
          }
          for (const s of item.symbols) addScoped(norm, s);
        }
      } else if (norm.endsWith("/")) {
        prefixes.push(norm);
      } else {
        exact.add(norm);
      }
      continue;
    }
    if (typeof item === "string" && item.includes("::")) {
      const sepIdx = item.indexOf("::");
      const pathPart = item.slice(0, sepIdx);
      const symPart = item.slice(sepIdx + 2);
      const norm = canonicalizeUserRepoRelPath(pathPart, `quarantine-allowlist entry [${i}]`);
      if (norm.endsWith("/")) {
        throw new GateError(2, `quarantine-allowlist symbol-scoped entry [${i}] cannot use a directory prefix: ${JSON.stringify(item)}`);
      }
      addScoped(norm, symPart);
      continue;
    }
    const norm = canonicalizeUserRepoRelPath(item, `quarantine-allowlist entry [${i}]`);
    if (norm.endsWith("/")) {
      prefixes.push(norm);
    } else {
      exact.add(norm);
    }
  }
  return { exact, prefixes, scoped };
}

function isQuarantinedPath(relPath, allowlist) {
  if (allowlist.exact.has(relPath)) return true;
  for (const prefix of allowlist.prefixes) {
    if (relPath.startsWith(prefix)) return true;
  }
  return false;
}

function decodeSourceBlobText(blobBuf) {
  if (blobBuf.length >= 2 && blobBuf[0] === 0xff && blobBuf[1] === 0xfe) {
    return blobBuf.subarray(2).toString("utf16le");
  }
  if (blobBuf.length >= 2 && blobBuf[0] === 0xfe && blobBuf[1] === 0xff) {
    const body = Buffer.from(blobBuf.subarray(2));
    if (body.length % 2 === 0) {
      body.swap16();
      return body.toString("utf16le");
    }
  }
  const probeLen = Math.min(blobBuf.length, 8192);
  if (blobBuf.subarray(0, probeLen).includes(0x00)) {
    return null;
  }
  if (blobBuf.length >= 3 && blobBuf[0] === 0xef && blobBuf[1] === 0xbb && blobBuf[2] === 0xbf) {
    return blobBuf.subarray(3).toString("utf8");
  }
  return blobBuf.toString("utf8");
}

function scanLegacyPatterns(
  repoDir,
  treeSha,
  patterns,
  allowlist,
  skipRelPaths,
  includeDocs = false,
  failOnTruncated = false,
  batch = null,
) {
  const retiredSymbols = Array.isArray(batch?.chesterton_deletions)
    ? batch.chesterton_deletions
        .filter((d) => d.tier !== "tier2_quarantined")
        .map((d) => d.symbol)
    : [];
  if (patterns.length === 0) {
    return {
      violations: [],
      summary: {
        executed: false,
        include_docs: includeDocs,
        patterns: [],
        unverified_retired_symbols: retiredSymbols,
        files_scanned: 0,
        files_skipped_quarantine: 0,
        files_skipped_docs: 0,
        skipped_docs_paths: [],
        files_skipped_binary_or_oversized: 0,
        skipped_binary_or_oversized_paths: [],
        truncated_regex_lines_count: 0,
        total_matches: 0,
        matches: [],
      },
    };
  }

  const lsRes = runGit(repoDir, ["ls-tree", "-r", "-z", "-l", "--full-tree", treeSha]);
  const entries = lsRes.stdout.split("\0").filter((entry) => entry.length > 0);
  const hasRegexPatterns = patterns.some((p) => p.kind === "regex");

  let filesScanned = 0;
  let filesSkippedQuarantine = 0;
  let filesSkippedDocs = 0;
  const skippedDocsPaths = [];
  let filesSkippedBinaryOrOversized = 0;
  const skippedBinaryPaths = [];
  let truncatedRegexLinesCount = 0;
  let totalMatches = 0;
  const matches = [];
  const candidates = [];

  const batchQuarantinedByPath = new Map();
  if (Array.isArray(batch?.chesterton_deletions)) {
    for (const del of batch.chesterton_deletions) {
      if (del.tier !== "tier2_quarantined") continue;
      const p = normalizePosixPath(del.path);
      let syms = batchQuarantinedByPath.get(p);
      if (!syms) {
        syms = new Set();
        batchQuarantinedByPath.set(p, syms);
      }
      syms.add(del.symbol);
    }
  }

  for (const entry of entries) {
    const tabIdx = entry.indexOf("\t");
    if (tabIdx === -1) continue;
    const meta = entry.slice(0, tabIdx).trim().split(/\s+/);
    if (meta.length < 4) continue;
    const [mode, type, oid, sizeStr] = meta;
    const relPath = normalizePosixPath(entry.slice(tabIdx + 1));

    if (skipRelPaths.has(relPath)) continue;
    const explicitScopedSyms = allowlist.scoped.get(relPath) ?? null;
    const pathAllowlisted = isQuarantinedPath(relPath, allowlist);
    const batchScopedSyms = batchQuarantinedByPath.get(relPath) ?? null;
    let allowedSymbols = null;
    if (explicitScopedSyms || (pathAllowlisted && batchScopedSyms)) {
      allowedSymbols = new Set([
        ...(explicitScopedSyms ?? []),
        ...(pathAllowlisted && batchScopedSyms ? batchScopedSyms : []),
      ]);
    } else if (pathAllowlisted) {
      filesSkippedQuarantine += 1;
      continue;
    }
    if (!includeDocs && HISTORICAL_DOC_PATH_RE.test(relPath)) {
      filesSkippedDocs += 1;
      if (skippedDocsPaths.length < 50) skippedDocsPaths.push(relPath);
      continue;
    }
    if (type !== "blob" || (mode !== "100644" && mode !== "100755")) {
      filesSkippedBinaryOrOversized += 1;
      if (skippedBinaryPaths.length < 50) skippedBinaryPaths.push(relPath);
      continue;
    }
    const size = Number.parseInt(sizeStr, 10);
    if (!Number.isFinite(size) || size < 0 || size > MAX_SCAN_FILE_BYTES) {
      filesSkippedBinaryOrOversized += 1;
      if (skippedBinaryPaths.length < 50) skippedBinaryPaths.push(relPath);
      continue;
    }
    candidates.push({ relPath, oid, size, allowedSymbols });
  }

  readGitBlobsInBatches(repoDir, candidates, (item, blobBuf) => {
    const text = decodeSourceBlobText(blobBuf);
    if (text === null) {
      filesSkippedBinaryOrOversized += 1;
      if (skippedBinaryPaths.length < 50) skippedBinaryPaths.push(item.relPath);
      return;
    }

    filesScanned += 1;
    const lines = text.replace(/\r\n?/g, "\n").split("\n");

    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i];
      const isTruncatedForRegex = hasRegexPatterns && lineText.length > MAX_REGEX_LINE_LENGTH;
      if (isTruncatedForRegex) {
        truncatedRegexLinesCount += 1;
      }
      const regexLine =
        lineText.length > MAX_REGEX_LINE_LENGTH
          ? lineText.slice(0, MAX_REGEX_LINE_LENGTH)
          : lineText;
      for (const pat of patterns) {
        if (pat.kind === "literal") {
          if (item.allowedSymbols && item.allowedSymbols.has(pat.literal)) {
            continue;
          }
          if (!lineText.includes(pat.literal)) continue;
        } else {
          const m = pat.regex.exec(regexLine);
          if (!m) continue;
          if (
            item.allowedSymbols &&
            [...item.allowedSymbols].some((sym) => m[0].includes(sym) || sym === m[0])
          ) {
            continue;
          }
        }
        totalMatches += 1;
        if (matches.length < MAX_REPORTED_LEGACY_MATCHES) {
          matches.push({
            pattern: pat.raw,
            path: item.relPath,
            line: i + 1,
            excerpt: lineText.trim().slice(0, 160),
          });
        }
      }
    }
  });

  const violations = [];
  if (totalMatches > 0) {
    violations.push({
      code: 14,
      check: "stage1_migration_completeness",
      message: `Found ${totalMatches} residual legacy pattern match(es) across committed non-quarantined files at ${treeSha.slice(0, 12)}`,
    });
  }
  if (failOnTruncated && truncatedRegexLinesCount > 0) {
    violations.push({
      code: 14,
      check: "stage1_legacy_scan_truncated_lines",
      message: `Regex legacy scan truncated ${truncatedRegexLinesCount} line(s) exceeding ${MAX_REGEX_LINE_LENGTH} chars (--fail-on-truncated enabled)`,
    });
  }

  const unverifiedRetiredSymbols = retiredSymbols.filter(
    (sym) =>
      !patterns.some((pat) =>
        pat.kind === "literal" ? pat.literal === sym : pat.regex.test(sym),
      ),
  );

  return {
    violations,
    summary: {
      executed: true,
      include_docs: includeDocs,
      patterns: patterns.map((p) => p.raw),
      unverified_retired_symbols: unverifiedRetiredSymbols,
      files_scanned: filesScanned,
      files_skipped_quarantine: filesSkippedQuarantine,
      files_skipped_docs: filesSkippedDocs,
      skipped_docs_paths: skippedDocsPaths,
      files_skipped_binary_or_oversized: filesSkippedBinaryOrOversized,
      skipped_binary_or_oversized_paths: skippedBinaryPaths,
      truncated_regex_lines_count: truncatedRegexLinesCount,
      total_matches: totalMatches,
      matches,
    },
  };
}

function computeDiffLoc(repoDir, baseSha, headSha) {
  const deletedSet = new Set(getDeletedFiles(repoDir, baseSha, headSha));
  const res = runGit(repoDir, [
    "-c",
    "diff.external=",
    "-c",
    "core.fsmonitor=false",
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--numstat",
    "-z",
    `${baseSha}..${headSha}`,
  ]);
  const tokens = res.stdout.split("\0");
  let addedTotal = 0;
  let deletedTotal = 0;
  let pureDeletedFileLoc = 0;
  let filesChanged = 0;

  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry) continue;
    const parts = entry.split("\t");
    if (parts.length < 3) continue;
    const added = parts[0] === "-" ? 0 : Number.parseInt(parts[0], 10) || 0;
    const deleted = parts[1] === "-" ? 0 : Number.parseInt(parts[1], 10) || 0;
    const pathPart = parts.slice(2).join("\t");
    let normPath = null;
    if (pathPart === "") {
      // Rename/copy entry under -z: "<added>\t<deleted>\t\0<old>\0<new>\0"
      i += 2;
    } else {
      normPath = normalizePosixPath(pathPart);
    }
    addedTotal += added;
    deletedTotal += deleted;
    if (normPath && added === 0 && deletedSet.has(normPath)) {
      pureDeletedFileLoc += deleted;
    }
    filesChanged += 1;
  }

  const diffLoc = addedTotal + deletedTotal;
  const pureDeletionExempt = addedTotal === 0 && deletedTotal > 0;
  const effectiveDiffLoc = pureDeletionExempt ? 0 : Math.max(0, diffLoc - pureDeletedFileLoc);

  return {
    diff_loc: diffLoc,
    effective_diff_loc: effectiveDiffLoc,
    pure_deleted_file_loc: pureDeletedFileLoc,
    pure_deletion_exempt: pureDeletionExempt,
    added_loc: addedTotal,
    deleted_loc: deletedTotal,
    files_changed: filesChanged,
  };
}

function checkPrBatchCaps(repoDir, ledger, batch, shas, nowMs, createdMs) {
  const violations = [];
  const budget = ledger.stop_budget;
  const maxDiffLoc = budget.max_diff_loc_per_pr ?? DEFAULT_STOP_BUDGET.max_diff_loc_per_pr;
  const maxDeletedLoc = budget.max_deleted_loc_per_pr ?? null;
  const maxFilesChanged = budget.max_files_changed ?? DEFAULT_STOP_BUDGET.max_files_changed;
  const maxBranchAgeHours =
    budget.max_branch_age_hours ?? DEFAULT_STOP_BUDGET.max_branch_age_hours;
  const maxOpenPrs = budget.max_open_prs ?? DEFAULT_STOP_BUDGET.max_open_prs;
  const defaultOpenPrs = ledger.pr_batches.filter(
    (b) => isPlainObject(b) && b.pr_status !== "MERGED" && b.pr_status !== "CLOSED",
  ).length;
  const currentOpenPrs = Math.max(budget.current_open_prs ?? 0, defaultOpenPrs);
  const batchCount = ledger.pr_batches.length;
  const maxBatches = budget.max_batches ?? null;

  const diffStats = computeDiffLoc(
    repoDir,
    shas.pr_merge_base_sha ?? shas.base_sha,
    shas.candidate_sha ?? shas.step3_delete_sha,
  );

  const rawAgeHours = (nowMs - createdMs) / 3_600_000;
  const branchAgeHours = Number(Math.max(0, rawAgeHours).toFixed(4));

  if (!diffStats.pure_deletion_exempt && diffStats.effective_diff_loc > maxDiffLoc) {
    violations.push({
      code: 15,
      check: "pr_batch_diff_loc_cap",
      message: `Batch effective diff LOC (${diffStats.effective_diff_loc}; raw=${diffStats.diff_loc}, pure_deleted_file_loc=${diffStats.pure_deleted_file_loc}) exceeds stop_budget.max_diff_loc_per_pr (${maxDiffLoc})`,
    });
  }

  if (maxDeletedLoc !== null && diffStats.deleted_loc > maxDeletedLoc) {
    violations.push({
      code: 15,
      check: "pr_batch_deleted_loc_cap",
      message: `Batch deleted LOC (${diffStats.deleted_loc}) exceeds stop_budget.max_deleted_loc_per_pr (${maxDeletedLoc})`,
    });
  }

  if (diffStats.files_changed > maxFilesChanged) {
    violations.push({
      code: 15,
      check: "pr_batch_files_changed_cap",
      message: `Batch changed files (${diffStats.files_changed}) exceeds stop_budget.max_files_changed (${maxFilesChanged})`,
    });
  }

  if (branchAgeHours > maxBranchAgeHours) {
    violations.push({
      code: 15,
      check: "pr_batch_age_cap",
      message: `Branch age (${branchAgeHours}h) exceeds stop_budget.max_branch_age_hours (${maxBranchAgeHours}h)`,
    });
  }

  if (currentOpenPrs > maxOpenPrs) {
    violations.push({
      code: 15,
      check: "pr_batch_open_prs_cap",
      message: `Open PR count (${currentOpenPrs}) exceeds stop_budget.max_open_prs (${maxOpenPrs})`,
    });
  }

  if (maxBatches !== null && batchCount > maxBatches) {
    violations.push({
      code: 15,
      check: "pr_batch_max_batches_cap",
      message: `Batch count (${batchCount}) exceeds stop_budget.max_batches (${maxBatches})`,
    });
  }

  return {
    violations,
    summary: {
      diff_loc: diffStats.diff_loc,
      effective_diff_loc: diffStats.effective_diff_loc,
      pure_deleted_file_loc: diffStats.pure_deleted_file_loc,
      pure_deletion_exempt: diffStats.pure_deletion_exempt,
      added_loc: diffStats.added_loc,
      deleted_loc: diffStats.deleted_loc,
      files_changed: diffStats.files_changed,
      max_files_changed: maxFilesChanged,
      max_diff_loc_per_pr: maxDiffLoc,
      max_deleted_loc_per_pr: maxDeletedLoc,
      branch_age_hours: branchAgeHours,
      max_branch_age_hours: maxBranchAgeHours,
      current_open_prs: currentOpenPrs,
      max_open_prs: maxOpenPrs,
      batch_count: batchCount,
      max_batches: maxBatches,
    },
  };
}

function formatTextReport(report) {
  const headerDetail =
    report.mode === "diagnostic_noop" && report.batch_id === null
      ? `mode: diagnostic_noop | release_status: ${report.release_status}`
      : `batch: ${report.batch_id} | release_status: ${report.release_status} | stage: ${report.expand_contract_stage}`;
  const lines = [
    `untangle-transition-gate: ${report.ok ? "PASS" : "FAIL"} (exit ${report.exit_code})`,
    headerDetail,
  ];
  if (report.pr_batch_caps) {
    const c = report.pr_batch_caps;
    lines.push(
      `caps: diff_loc=${c.effective_diff_loc}/${c.max_diff_loc_per_pr} (raw=${c.diff_loc}) | files=${c.files_changed}/${c.max_files_changed} | age=${c.branch_age_hours}h/${c.max_branch_age_hours}h | open_prs=${c.current_open_prs}/${c.max_open_prs}`,
    );
  }
  if (report.legacy_scan && report.legacy_scan.executed) {
    lines.push(
      `legacy_scan: ${report.legacy_scan.total_matches} match(es) across ${report.legacy_scan.files_scanned} file(s)`,
    );
  }
  if (report.violations.length > 0) {
    lines.push("violations:");
    for (const v of report.violations) {
      lines.push(`  - [${v.code}] (${v.check}) ${v.message}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function emitReport(report, format) {
  if (format === "text") {
    process.stdout.write(formatTextReport(report));
  } else {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  }
}

function runLedgerDiagnosticNoop(opts, ledger) {
  validateLedgerHeader(ledger, opts.objectFormat.maxHexLen);
  if (ledger.pr_batches.length > 0) {
    throw new GateError(
      2,
      "Missing required --batch <BATCH-ID> (pr_batches[] is non-empty)",
    );
  }
  const violations = [];
  let baseOid = null;
  let diagStartOid = null;
  const hasBaseBranch = isNonEmptyString(ledger.base_branch);
  const hasDiagStart =
    ledger.diagnostic_start_sha !== undefined && ledger.diagnostic_start_sha !== null;

  if (hasBaseBranch) {
    baseOid = resolveCommitOid(opts.repoDir, ledger.base_branch);
    if (!baseOid) {
      violations.push({
        code: 3,
        check: "git_base_branch",
        message: `base_branch (${JSON.stringify(ledger.base_branch)}) could not be resolved to a commit`,
      });
    }
  }
  if (hasDiagStart) {
    diagStartOid = resolveCommitOid(opts.repoDir, ledger.diagnostic_start_sha, {
      requireCommitObject: true,
    });
    if (!diagStartOid) {
      violations.push({
        code: 3,
        check: "git_commit_diagnostic_start",
        message: `diagnostic_start_sha (${JSON.stringify(ledger.diagnostic_start_sha)}) is not a valid git commit`,
      });
    }
  }

  const liveHeadOid = resolveCommitOid(opts.repoDir, "HEAD");
  let candidateOid = null;
  if (opts.candidateSha) {
    candidateOid = resolveCommitOid(opts.repoDir, opts.candidateSha, {
      requireCommitObject: true,
    });
    if (!candidateOid) {
      violations.push({
        code: 3,
        check: "git_commit_candidate",
        message: `--candidate-sha (${JSON.stringify(opts.candidateSha)}) is not a valid git commit`,
      });
    } else if (!opts.allowHistoricalSha && liveHeadOid && liveHeadOid !== candidateOid) {
      violations.push({
        code: 13,
        check: "diagnostic_noop_has_edits",
        message: `Ledger declares mode "diagnostic_noop" with --candidate-sha (${candidateOid.slice(0, 12)}) but live HEAD (${liveHeadOid.slice(0, 12)}) has moved`,
      });
    }
  } else {
    candidateOid = liveHeadOid;
    if (!candidateOid) {
      violations.push({
        code: 3,
        check: "git_commit_candidate",
        message: "Unable to resolve live repository HEAD commit",
      });
    }
  }

  if (!hasBaseBranch && !hasDiagStart) {
    violations.push({
      code: 13,
      check: "diagnostic_noop_missing_base",
      message:
        'Ledger in mode "diagnostic_noop" requires base_branch or diagnostic_start_sha to verify zero edits',
    });
  } else {
    const expectedStartOid = diagStartOid ?? baseOid;
    if (expectedStartOid && candidateOid) {
      const diffFiles = getChangedFiles(opts.repoDir, expectedStartOid, candidateOid);
      if (candidateOid !== expectedStartOid || diffFiles.length > 0) {
        violations.push({
          code: 13,
          check: "diagnostic_noop_has_edits",
          message: `Ledger declares mode "diagnostic_noop" but HEAD/candidate (${candidateOid.slice(0, 12)}) differs from start/base commit (${expectedStartOid.slice(0, 12)}) (${diffFiles.length} changed file(s))`,
        });
      }
    }
  }

  if (!opts.allowHistoricalSha) {
    const dirtyPaths = getWorkingTreeDirtyPaths(opts.repoDir);
    if (dirtyPaths.length > 0) {
      violations.push({
        code: 13,
        check: "diagnostic_noop_has_edits",
        message: `Ledger declares mode "diagnostic_noop" but working tree has ${dirtyPaths.length} dirty path(s) outside .scratch/: ${dirtyPaths.slice(0, 5).join(", ")}`,
      });
    }
  }

  if (!hasDiagnosticEvidence(ledger, null)) {
    violations.push({
      code: 13,
      check: "diagnostic_noop_missing_reason",
      message:
        'Ledger in mode "diagnostic_noop" requires diagnostic_reason, stop_budget.stop_reason, deferred_cold_paths[], or route_queue[]',
    });
  }
  const exitCode = violations.length > 0 ? violations[0].code : 0;
  const report = {
    ok: exitCode === 0,
    exit_code: exitCode,
    mode: "diagnostic_noop",
    object_format: opts.objectFormat.format,
    batch_id: null,
    release_status: ledger.release_status,
    expand_contract_stage: null,
    shas: {
      base_sha: baseOid,
      diagnostic_start_sha: diagStartOid ?? baseOid,
      candidate_sha: candidateOid,
    },
    pass3_receipt: null,
    legacy_scan: null,
    pr_batch_caps: null,
    violations,
  };
  emitReport(report, opts.format);
  process.exitCode = exitCode;
  return;
}

function main() {
  const opts = parseCli(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(HELP_TEXT);
    process.exitCode = 0;
    return;
  }

  const ledger = readJsonFile(opts.ledgerPath, "untangle-ledger");
  const allowlist = loadQuarantineAllowlist(opts.quarantineAllowlistPath);
  const cliPass3Receipt = opts.pass3ReceiptPath
    ? readJsonFile(opts.pass3ReceiptPath, "pass3-receipt")
    : null;

  if (!opts.batchId) {
    if (isPlainObject(ledger) && ledger.mode === "diagnostic_noop") {
      runLedgerDiagnosticNoop(opts, ledger);
      return;
    }
    throw new GateError(2, "Missing required --batch <BATCH-ID>");
  }

  const { batch, effectiveMode, maxAllowedCoverageDropPp, lockedBaselineTestPaths, createdMs } =
    validateLedgerAndPickBatch(
      ledger,
      opts.batchId,
      opts.nowMs,
      opts.nowIso,
      opts.objectFormat.maxHexLen,
    );
  const pass3Receipts = collectPass3Receipts(batch, cliPass3Receipt, opts.objectFormat.maxHexLen);

  const ancestry = checkGitAncestryAndParity(
    opts.repoDir,
    ledger,
    batch,
    opts,
    effectiveMode,
    pass3Receipts,
  );
  if (ancestry.violations.length > 0) {
    const report = {
      ok: false,
      exit_code: 3,
      mode: effectiveMode,
      object_format: opts.objectFormat.format,
      batch_id: batch.batch_id,
      release_status: ledger.release_status,
      expand_contract_stage: batch.expand_contract_stage,
      shas: ancestry.shas,
      pass3_receipt: null,
      legacy_scan: null,
      pr_batch_caps: null,
      violations: ancestry.violations,
    };
    emitReport(report, opts.format);
    process.exitCode = 3;
    return;
  }

  const loopCheck = checkLoopExpandContractAndChesterton(
    opts.repoDir,
    ledger,
    batch,
    ancestry.shas,
    maxAllowedCoverageDropPp,
    lockedBaselineTestPaths,
    effectiveMode,
    pass3Receipts,
    allowlist,
    opts.allowHistoricalSha,
    opts.nowMs,
    opts.ledgerPath,
  );
  const skipRelPaths = computeSkipRelPaths(opts.repoDir, [
    opts.ledgerPath,
    opts.quarantineAllowlistPath,
    opts.pass3ReceiptPath,
  ]);
  const legacyScan = scanLegacyPatterns(
    opts.repoDir,
    ancestry.shas.candidate_sha ?? ancestry.shas.step3_delete_sha,
    opts.patterns,
    allowlist,
    skipRelPaths,
    opts.includeDocs,
    opts.failOnTruncated,
    batch,
  );
  const prCaps = checkPrBatchCaps(opts.repoDir, ledger, batch, ancestry.shas, opts.nowMs, createdMs);

  const violations = [
    ...loopCheck.violations,
    ...legacyScan.violations,
    ...prCaps.violations,
  ];
  const exitCode = violations.length > 0 ? violations[0].code : 0;

  const report = {
    ok: exitCode === 0,
    exit_code: exitCode,
    mode: effectiveMode,
    object_format: opts.objectFormat.format,
    batch_id: batch.batch_id,
    release_status: ledger.release_status,
    canonical_release_status: loopCheck.canonicalPolicy.status,
    policy_source: loopCheck.canonicalPolicy,
    expand_contract_stage: batch.expand_contract_stage,
    shas: ancestry.shas,
    pass3_receipt: loopCheck.pass3Summary,
    legacy_scan: legacyScan.summary,
    pr_batch_caps: prCaps.summary,
    violations,
  };
  emitReport(report, opts.format);
  process.exitCode = exitCode;
}

try {
  main();
} catch (err) {
  if (err instanceof GateError) {
    process.stderr.write(`ERROR: ${err.message}\n`);
    process.exitCode = err.exitCode;
  } else {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`ERROR: Unexpected runtime failure: ${msg}\n`);
    process.exitCode = 1;
  }
}

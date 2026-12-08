#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  flushAndExit,
  inspectGitCleanTree,
  isMainModule,
  isPathInsideDir,
  isPidAlive,
  normalizeRepoPath,
  parseStrictNumber,
  runGit,
  sanitizedEnv,
  sleep,
} from "./gate-probe.mjs";

const HELP_TEXT = `Usage:
  Plan & 2-Stage Post-Fix Resume mode:
    node <skill-dir>/scripts/gate-resume.mjs --plan [--base <ref>] [--config <path>] [--config-ref <ref>] [options]
    node <skill-dir>/scripts/gate-resume.mjs --resume-plan [--state-file <path>] [options]

  LPT Sharding & Duration EWMA mode:
    node <skill-dir>/scripts/gate-resume.mjs --lpt-plan --tests-file <path> --shards <K> [options]
    node <skill-dir>/scripts/gate-resume.mjs --shard-plan --tests-file <path> --shards <K> [options]
    node <skill-dir>/scripts/gate-resume.mjs --tests-file <path> --shard-junits <csv> [options]
    node <skill-dir>/scripts/gate-resume.mjs --update-durations --durations-file <path> --shard-junits <csv> [options]

  3-Regime Fail-Fast evaluation mode:
    node <skill-dir>/scripts/gate-resume.mjs --regime <preflight|local|ci> [options]

2-stage post-fix resume planner, working-tree inputDigest & Stage 2 reuse,
3-regime fail-fast evaluator, Graham LPT duration sharding, clamped EWMA updates
with stale-key pruning, and JUnit shard completeness verification.

Options:
  --plan                          Compute fail-open diff scope, tier routing, and HEAD^{tree} / Stage 2 resume status
  --base <ref>                    Base git ref for changed-file diff
  --config <path>                 Optional .gate-plan.json config path
  --config-ref <ref>              Load .gate-plan.json strictly from a trusted git ref (<ref>:<path>)
  --resume                        Check --stamp-dir and/or --state-file for reuse status
  --no-resume                     Disable --resume stamp reuse and Stage 2 step reuse checks
  --resume-plan                   Emit Stage 1 failed-first runner commands from .gate-state.json
  --lpt-plan, --shard-plan        Build balanced Graham LPT shards with break-even & straggler gates
  --update-durations              Update durations file via clamped EWMA with stale-key pruning
  --repo <dir>                    Repository / working directory (default: cwd)
  --state-file <path>             Atomic .gate-state.json path for 2-stage resume persistence
  --step-id <id>                  Logical step identifier for Stage 2 reuse check
  --step-inputs <csv>             Comma-separated working-tree input paths (empty/unmapped fails open)
  --declared-env <csv>            Comma-separated env var names folded into inputDigest and proofKey
  --stamp-ttl-sec <n>             Freshness TTL in seconds for Stage 2 reuse and proof stamps
  --cmd <command>                 Command whose canonical argv is folded into Stage 2 inputDigest
  --shell                         Fold bash -euo pipefail -c <cmd> into Stage 2 inputDigest
  --runner <name>                 auto|vitest|playwright|jest|nextest|pytest|go|xcodebuild|ctest
  --parser <kind>                 auto|node|vitest|jest|playwright|pytest|nextest|go|swift|ctest|none (default: auto)
  --min-tests <n>                 Minimum executed tests required for Stage 2 reuse (default: 1)
  --baseline-coverage <pct>       Baseline coverage percentage (0-100) folded into Stage 2 reuse policy
  --coverage-metric <kind>        Coverage metric: line | branch (default: line)
  --max-drop-pp <n>               Max allowed coverage drop in pp (default: 0.5, --freshbrew: 2.5, max: 5.0)
  --freshbrew                     Use FreshBrew coverage tolerance preset (default --max-drop-pp 2.5)
  --vitest-version <semver>       Installed Vitest version (enables --last-failed on >= 5.1 with --vitest-cache)
  --vitest-cache                  Indicate Vitest failure cache is present
  --last-failed-file <path>       Playwright last-run JSON file (verified non-empty before --last-failed)
  --playwright-project <name>     Optional Playwright project name to verify against .last-run.json metadata
  --pytest-last-failed-file <p>   pytest lastfailed JSON file (default: <repo>/.pytest_cache/v/cache/lastfailed)
  --regime <kind>                 Fail-fast regime: preflight | local | ci
  --max-failures <n>              CI regime circuit-breaker failure threshold (default: 15)
  --max-failed-pkgs <n>           CI regime circuit-breaker package threshold (default: 3)
  --failed-count <n>              Observed failed test count for standalone --regime evaluation (default: 0)
  --failed-packages <n>           Observed failed package count for standalone --regime evaluation (default: 0)
  --shards <K>                    Requested shard count (positive integer, default: 1)
  --durations-file <path>         JSON file storing per-test duration history and miss counts
  --tests-file <path>             Newline-delimited or JSON array file of planned/active test IDs
  --boot-sec <n>                  Per-shard boot overhead in seconds for 2*K*boot break-even check (default: 0)
  --shard-junits <csv>            Comma-separated JUnit XML files for completeness check and/or duration update
  --shard-exit-codes <csv>        Comma-separated integer shard exit codes matching --shard-junits
  --allow-missing-shard-exits     Opt in to --shard-junits verification without --shard-exit-codes
  --junit-file <path>             Single JUnit XML file for --update-durations
  --full-run                      Mark duration update as a full suite run (prunes missing keys immediately)
  --stalled                       Mark run as stalled (skips EWMA update to prevent outlier poisoning)
  --critical-pressure             Mark run as under critical pressure (skips EWMA update)
  --run-exit-code <n>             Suite exit code for --update-durations / --regime guard (default: 0)
  --log-dir <dir>                 Log directory excluded from working-tree inputDigest
  --stamp-dir <dir>               Stamp directory excluded from working-tree inputDigest
  --format <fmt>                  json | text (default: json)
  -h, --help                      Show this help and exit 0

Exit codes:
  0    Pass / plan emitted
  1    Shard mismatch, unreadable JUnit report, or runtime error
  2    Usage or parse error
`;

export const VALID_STAGE1_RUNNERS = new Set([
  "auto",
  "vitest",
  "playwright",
  "jest",
  "nextest",
  "pytest",
  "go",
  "xcodebuild",
  "ctest",
]);

export const VALID_PARSERS = new Set([
  "auto",
  "node",
  "vitest",
  "jest",
  "playwright",
  "pytest",
  "nextest",
  "go",
  "swift",
  "ctest",
  "none",
]);

export const VALID_REGIMES = new Set(["preflight", "local", "ci"]);
export const DEFAULT_STAMP_TTL_SEC = 86400;

export const DEFAULT_DOCS_PATTERNS = [
  /^(?:README|LICENSE|CHANGELOG|CONTRIBUTING|SECURITY|CODE_OF_CONDUCT)(?:\.(?:md|rst|adoc))?$/i,
  /\.(?:md|rst|adoc)$/i,
];

const DOCS_DENY_BASENAMES = new Set([
  "testing.md",
  "agents.md",
  "claude.md",
  "skill.md",
  "cmakelists.txt",
  "dockerfile",
  "makefile",
  "justfile",
]);

const DOCS_DENY_EXT_RE =
  /\.(?:[cm]?[jt]sx?|py|rs|go|swift|sh|bash|zsh|ps1|bat|cmd|mk|tf|hcl|nix|json|ya?ml|toml|sql|lock|mdx|xml|c|cc|cpp|h|hpp|java|kt|rb|php|gradle|dockerfile)$/i;

const DOCS_DENY_BASENAME_PATTERNS = [
  /^requirements[^/]*\.txt$/i,
  /^constraints[^/]*\.txt$/i,
  /^dockerfile\./i,
  /^\.env/i,
  /^makefile\./i,
];

const DOCS_DENY_PATH_PATTERNS = [/(?:^|\/)skills\/[^/]+\/references\//i];

const DOCS_DENY_DIR_SEGMENTS = new Set([
  "test",
  "tests",
  "fixture",
  "fixtures",
  "__fixtures__",
  "testdata",
]);

export function writeFileAtomic(targetPath, content) {
  const dir = resolve(targetPath, "..");
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
  const fd = openSync(tmpPath, "w");
  try {
    writeSync(fd, content, undefined, "utf8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmpPath, targetPath);
}

export function splitCommandArgs(command) {
  const tokens = [];
  let current = "";
  let inToken = false;
  let quote = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote !== null) {
      if (ch === "\\" && quote === '"' && i + 1 < command.length) {
        const next = command[i + 1];
        if (next === '"' || next === "\\" || next === "$" || next === "`") {
          current += next;
          i += 1;
          continue;
        }
      }
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }
    if (ch === "\\" && i + 1 < command.length) {
      current += command[i + 1];
      inToken = true;
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = "";
        inToken = false;
      }
      continue;
    }
    current += ch;
    inToken = true;
  }
  if (quote !== null) {
    throw new Error("Unterminated quote in --cmd");
  }
  if (inToken) {
    tokens.push(current);
  }
  if (tokens.length === 0) {
    throw new Error("--cmd must not be empty");
  }
  return tokens;
}

export function resolveCommandArgv(cmd, useShell) {
  if (typeof cmd !== "string" || !cmd.trim()) return [];
  return useShell ? ["bash", "-euo", "pipefail", "-c", cmd] : splitCommandArgs(cmd);
}

// ============================================================================
// Linear Zero-ReDoS JUnit XML Parser & 2-Stage Post-Fix Resume
// ============================================================================

function decodeXmlEntities(value) {
  return String(value).replace(/&(?:quot|apos|lt|gt|amp|#x[0-9a-fA-F]+|#[0-9]+);/g, (entity) => {
    if (entity === "&quot;") return '"';
    if (entity === "&apos;") return "'";
    if (entity === "&lt;") return "<";
    if (entity === "&gt;") return ">";
    if (entity === "&amp;") return "&";
    const cp = entity.startsWith("&#x")
      ? parseInt(entity.slice(3, -1), 16)
      : parseInt(entity.slice(2, -1), 10);
    return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : entity;
  });
}

function parseXmlAttributesLinear(attrText) {
  const attrs = {};
  const len = attrText.length;
  let i = 0;
  while (i < len) {
    while (i < len && attrText.charCodeAt(i) <= 32) i += 1;
    if (i >= len) break;
    const nameStart = i;
    while (i < len) {
      const c = attrText.charCodeAt(i);
      if (c <= 32 || c === 61 || c === 47 || c === 62) break;
      i += 1;
    }
    const name = attrText.slice(nameStart, i);
    while (i < len && attrText.charCodeAt(i) <= 32) i += 1;
    if (!name || i >= len || attrText.charCodeAt(i) !== 61) {
      while (i < len && attrText.charCodeAt(i) > 32) i += 1;
      continue;
    }
    i += 1; // skip '='
    while (i < len && attrText.charCodeAt(i) <= 32) i += 1;
    if (i >= len) break;
    const quote = attrText[i];
    if (quote === '"' || quote === "'") {
      i += 1;
      const valStart = i;
      const endQuote = attrText.indexOf(quote, i);
      if (endQuote === -1) {
        attrs[name] = decodeXmlEntities(attrText.slice(valStart));
        break;
      }
      attrs[name] = decodeXmlEntities(attrText.slice(valStart, endQuote));
      i = endQuote + 1;
    } else {
      const valStart = i;
      while (i < len && attrText.charCodeAt(i) > 32) i += 1;
      attrs[name] = decodeXmlEntities(attrText.slice(valStart, i));
    }
  }
  return attrs;
}

function finalizeParsedTestcase(attrs, status, failureParts, suiteName = "") {
  const name = (attrs.name ?? "").trim();
  if (!name) return null;
  const classname = (attrs.classname ?? "").trim();
  const qualifier = classname || (typeof suiteName === "string" ? suiteName.trim() : "");
  const id = qualifier ? `${qualifier}::${name}` : name;
  const rawTime = attrs.time !== undefined && String(attrs.time).trim() !== "" ? Number(attrs.time) : NaN;
  const timeSec = Number.isFinite(rawTime) && rawTime >= 0 ? rawTime : null;
  const failurePayload = failureParts.join("\n").trim();
  const errorHash =
    status === "fail" || status === "error"
      ? createHash("sha256").update(failurePayload).digest("hex").slice(0, 8)
      : null;
  return {
    id,
    name,
    classname,
    file: (attrs.file ?? "").trim() || null,
    timeSec,
    status,
    errorHash,
  };
}

function getInnermostSuiteName(openContainers) {
  for (let i = openContainers.length - 1; i >= 0; i -= 1) {
    const entry = openContainers[i];
    if (entry.tag === "testsuite" && entry.name) {
      return entry.name;
    }
  }
  return "";
}

export function parseJunitXml(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) {
    throw new Error("JUnit XML is empty");
  }

  const cases = [];
  const len = rawText.length;
  let pos = 0;
  let hasRootMarker = false;
  const openContainers = [];
  let skipElement = null;
  let currentCase = null;
  let activeChildTag = null;

  while (pos < len) {
    const lt = rawText.indexOf("<", pos);
    if (lt === -1) {
      if (
        currentCase !== null &&
        (activeChildTag === "failure" || activeChildTag === "error")
      ) {
        currentCase.failureParts.push(rawText.slice(pos));
      }
      break;
    }

    if (
      skipElement === null &&
      currentCase !== null &&
      (activeChildTag === "failure" || activeChildTag === "error") &&
      lt > pos
    ) {
      currentCase.failureParts.push(rawText.slice(pos, lt));
    }

    // 1. XML comment <!-- ... -->
    if (rawText.startsWith("<!--", lt)) {
      const endComment = rawText.indexOf("-->", lt + 4);
      if (endComment === -1) {
        throw new Error("Malformed JUnit XML: unterminated comment");
      }
      pos = endComment + 3;
      continue;
    }

    // 2. CDATA section <![CDATA[ ... ]]>
    if (rawText.startsWith("<![CDATA[", lt)) {
      const endCdata = rawText.indexOf("]]>", lt + 9);
      if (endCdata === -1) {
        throw new Error("Malformed JUnit XML: unterminated CDATA section");
      }
      if (
        skipElement === null &&
        currentCase !== null &&
        (activeChildTag === "failure" || activeChildTag === "error")
      ) {
        currentCase.failureParts.push(rawText.slice(lt + 9, endCdata));
      }
      pos = endCdata + 3;
      continue;
    }

    // 3. While inside <system-out> or <system-err>, ignore everything until its matching closing tag
    if (skipElement !== null) {
      if (rawText[lt + 1] === "/") {
        let nameEnd = lt + 2;
        while (nameEnd < len) {
          const c = rawText.charCodeAt(nameEnd);
          if (c <= 32 || c === 62) break;
          nameEnd += 1;
        }
        const closeName = rawText.slice(lt + 2, nameEnd).toLowerCase();
        if (closeName === skipElement) {
          const closeGt = rawText.indexOf(">", nameEnd);
          if (closeGt === -1) {
            throw new Error(`Malformed JUnit XML: unterminated </${skipElement}> tag`);
          }
          skipElement = null;
          pos = closeGt + 1;
          continue;
        }
      }
      pos = lt + 1;
      continue;
    }

    // 4. Processing instruction <? ... ?>
    if (rawText.startsWith("<?", lt)) {
      const endPi = rawText.indexOf("?>", lt + 2);
      if (endPi === -1) {
        throw new Error("Malformed JUnit XML: unterminated processing instruction");
      }
      pos = endPi + 2;
      continue;
    }

    // 5. DOCTYPE / declaration <! ... >
    if (rawText.startsWith("<!", lt)) {
      let i = lt + 2;
      let bracketDepth = 0;
      let inQuote = null;
      let declEnd = -1;
      while (i < len) {
        const ch = rawText[i];
        if (inQuote !== null) {
          if (ch === inQuote) inQuote = null;
        } else if (ch === '"' || ch === "'") {
          inQuote = ch;
        } else if (ch === "[") {
          bracketDepth += 1;
        } else if (ch === "]" && bracketDepth > 0) {
          bracketDepth -= 1;
        } else if (ch === ">" && bracketDepth === 0) {
          declEnd = i;
          break;
        }
        i += 1;
      }
      if (declEnd === -1) {
        throw new Error("Malformed JUnit XML: unterminated declaration");
      }
      pos = declEnd + 1;
      continue;
    }

    // 6. Closing tag </name>
    if (rawText[lt + 1] === "/") {
      let nameEnd = lt + 2;
      while (nameEnd < len) {
        const c = rawText.charCodeAt(nameEnd);
        if (c <= 32 || c === 62) break;
        nameEnd += 1;
      }
      const closeName = rawText.slice(lt + 2, nameEnd).toLowerCase();
      const closeGt = rawText.indexOf(">", nameEnd);
      if (closeGt === -1) {
        throw new Error(`Malformed JUnit XML: unterminated </${closeName}> tag`);
      }
      if (activeChildTag !== null && closeName === activeChildTag) {
        activeChildTag = null;
      } else if (closeName === "testcase" && currentCase !== null) {
        if (activeChildTag !== null) {
          throw new Error(`Truncated JUnit XML: unclosed <${activeChildTag}> element`);
        }
        const tc = finalizeParsedTestcase(
          currentCase.attrs,
          currentCase.status,
          currentCase.failureParts,
          currentCase.suiteName,
        );
        if (tc) cases.push(tc);
        currentCase = null;
        activeChildTag = null;
      } else if (closeName === "testsuite" || closeName === "testsuites") {
        if (currentCase !== null) {
          throw new Error("Truncated JUnit XML: unclosed <testcase> element");
        }
        if (openContainers.length === 0 || openContainers.at(-1).tag !== closeName) {
          throw new Error(
            openContainers.length > 0
              ? `Truncated JUnit XML: unclosed <${openContainers.at(-1).tag}> before </${closeName}>`
              : `Malformed JUnit XML: unexpected closing </${closeName}> tag`,
          );
        }
        openContainers.pop();
      }
      pos = closeGt + 1;
      continue;
    }

    // 7. Opening or self-closing tag <name ... [/]>
    let nameEnd = lt + 1;
    while (nameEnd < len) {
      const c = rawText.charCodeAt(nameEnd);
      if (c <= 32 || c === 47 || c === 62) break;
      nameEnd += 1;
    }
    const tagName = rawText.slice(lt + 1, nameEnd);
    if (!tagName) {
      pos = lt + 1;
      continue;
    }
    const lowerName = tagName.toLowerCase();

    // Linear scan to closing '>' while respecting quoted attribute values
    let tagEnd = -1;
    let inQuote = null;
    let lastNonSpaceOutsideQuote = "";
    let lastNonSpaceIdx = -1;
    for (let i = nameEnd; i < len; i += 1) {
      const ch = rawText[i];
      if (inQuote !== null) {
        if (ch === inQuote) {
          inQuote = null;
          lastNonSpaceOutsideQuote = ch;
          lastNonSpaceIdx = i;
        }
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
      } else if (ch === ">") {
        tagEnd = i;
        break;
      } else if (rawText.charCodeAt(i) > 32) {
        lastNonSpaceOutsideQuote = ch;
        lastNonSpaceIdx = i;
      }
    }
    if (tagEnd === -1) {
      throw new Error(`Malformed JUnit XML: unterminated <${tagName}> tag`);
    }

    const selfClosing = lastNonSpaceOutsideQuote === "/";
    const attrsEnd = selfClosing && lastNonSpaceIdx >= nameEnd ? lastNonSpaceIdx : tagEnd;
    const attrsRaw = rawText.slice(nameEnd, attrsEnd);

    if (lowerName === "testsuites" || lowerName === "testsuite" || lowerName === "testcase") {
      hasRootMarker = true;
    }
    if ((lowerName === "testsuites" || lowerName === "testsuite") && !selfClosing) {
      const containerAttrs = lowerName === "testsuite" ? parseXmlAttributesLinear(attrsRaw) : {};
      openContainers.push({
        tag: lowerName,
        name: typeof containerAttrs.name === "string" ? containerAttrs.name.trim() : "",
      });
    }

    if (lowerName === "system-out" || lowerName === "system-err") {
      if (!selfClosing) {
        skipElement = lowerName;
      }
    } else if (lowerName === "testcase") {
      if (currentCase !== null) {
        throw new Error("Malformed JUnit XML: unclosed <testcase> element");
      }
      const attrs = parseXmlAttributesLinear(attrsRaw);
      const suiteName = getInnermostSuiteName(openContainers);
      if (selfClosing) {
        const tc = finalizeParsedTestcase(attrs, "pass", [], suiteName);
        if (tc) cases.push(tc);
      } else {
        currentCase = { attrs, status: "pass", failureParts: [], suiteName };
      }
    } else if (currentCase !== null && activeChildTag === null) {
      if (lowerName === "failure") {
        currentCase.status = "fail";
        if (attrsRaw.trim()) currentCase.failureParts.push(attrsRaw.trim());
        if (!selfClosing) activeChildTag = "failure";
      } else if (lowerName === "error") {
        if (currentCase.status !== "fail") currentCase.status = "error";
        if (attrsRaw.trim()) currentCase.failureParts.push(attrsRaw.trim());
        if (!selfClosing) activeChildTag = "error";
      } else if (lowerName === "skipped") {
        if (currentCase.status === "pass") currentCase.status = "skipped";
        if (!selfClosing) activeChildTag = "skipped";
      }
    }

    pos = tagEnd + 1;
  }

  if (skipElement !== null) {
    throw new Error(`Truncated JUnit XML: unclosed <${skipElement}> element`);
  }
  if (activeChildTag !== null) {
    throw new Error(`Truncated JUnit XML: unclosed <${activeChildTag}> element`);
  }
  if (currentCase !== null) {
    throw new Error("Truncated JUnit XML: unclosed <testcase> element");
  }
  if (openContainers.length > 0) {
    throw new Error(`Truncated JUnit XML: unclosed <${openContainers.at(-1).tag}> element`);
  }
  if (!hasRootMarker) {
    throw new Error("Invalid JUnit XML: missing <testsuites>, <testsuite>, or <testcase> element");
  }

  return cases;
}

function escapeRegexLiteral(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function escapeGoRunSegment(seg) {
  return escapeRegexLiteral(String(seg).replace(/\s/g, "_"));
}

export function isPytestLastFailedCacheNonEmpty(filePath) {
  if (typeof filePath !== "string" || !filePath.trim()) return false;
  if (!existsSync(filePath)) return false;
  try {
    const raw = readFileSync(filePath, "utf8").trim();
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return false;
    }
    return Object.values(parsed).some(Boolean);
  } catch {
    return false;
  }
}

export function evaluateStage1Exit(params) {
  const { runner = null, exitCode = 0, executedTests = null, minExpectedTests = 1 } = params ?? {};
  const normalizedRunner = typeof runner === "string" ? runner.trim().toLowerCase() : "";
  if (normalizedRunner === "pytest" && exitCode === 5) {
    return {
      ok: false,
      action: "widen",
      widenToFullSuite: true,
      exitCode: 5,
      reason: "pytest_no_tests_collected_exit_5",
    };
  }
  if (normalizedRunner === "nextest" && exitCode === 5) {
    return {
      ok: false,
      action: "widen",
      widenToFullSuite: true,
      exitCode: 5,
      reason: "nextest_rerun_tests_outstanding_exit_5",
    };
  }
  if (
    exitCode === 0 &&
    typeof executedTests === "number" &&
    minExpectedTests > 0 &&
    executedTests < minExpectedTests
  ) {
    return {
      ok: false,
      action: "fail_floor",
      widenToFullSuite: false,
      exitCode: 7,
      reason: "executed_tests_below_min",
    };
  }
  if (exitCode === 0) {
    return {
      ok: true,
      action: "proceed_stage2",
      widenToFullSuite: false,
      exitCode: 0,
      reason: null,
    };
  }
  return {
    ok: false,
    action: "fail",
    widenToFullSuite: false,
    exitCode: 1,
    reason: `stage1_exit_${exitCode}`,
  };
}

function isVitest51OrNewer(versionStr) {
  if (typeof versionStr !== "string") return false;
  const m = /(\d+)\.(\d+)/.exec(versionStr.trim());
  if (!m) return false;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  return major > 5 || (major === 5 && minor >= 1);
}

export function isPlaywrightLastFailedFileNonEmpty(filePath, options = {}) {
  if (typeof filePath !== "string" || !filePath.trim()) return false;
  if (!existsSync(filePath)) return false;
  try {
    const raw = readFileSync(filePath, "utf8").trim();
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return false;
    }
    if (parsed.status === "passed") {
      return false;
    }
    if (!Array.isArray(parsed.failedTests) || parsed.failedTests.length === 0) {
      return false;
    }
    const expectedProject =
      typeof options === "string"
        ? options.trim()
        : typeof options?.project === "string"
          ? options.project.trim()
          : "";
    if (expectedProject) {
      const recordedProjects = [];
      if (typeof parsed.project === "string" && parsed.project.trim()) {
        recordedProjects.push(parsed.project.trim());
      }
      if (Array.isArray(parsed.projects)) {
        for (const p of parsed.projects) {
          if (typeof p === "string" && p.trim()) recordedProjects.push(p.trim());
          else if (p && typeof p === "object" && typeof p.name === "string" && p.name.trim()) {
            recordedProjects.push(p.name.trim());
          }
        }
      }
      if (parsed.metadata && typeof parsed.metadata === "object") {
        if (typeof parsed.metadata.project === "string" && parsed.metadata.project.trim()) {
          recordedProjects.push(parsed.metadata.project.trim());
        }
        if (Array.isArray(parsed.metadata.projects)) {
          for (const p of parsed.metadata.projects) {
            if (typeof p === "string" && p.trim()) recordedProjects.push(p.trim());
          }
        }
      }
      if (recordedProjects.length === 0 || !recordedProjects.includes(expectedProject)) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function looksLikeJsTestFilePath(candidate) {
  if (typeof candidate !== "string") return false;
  const trimmed = candidate.trim();
  if (!trimmed) return false;
  if (trimmed.includes("/") || trimmed.includes("\\")) return true;
  return /\.(?:[cm]?[jt]sx?)$/i.test(trimmed);
}

export function looksLikeTestFilePath(candidate) {
  if (typeof candidate !== "string") return false;
  const trimmed = candidate.trim();
  if (!trimmed) return false;
  if (trimmed.includes("/") || trimmed.includes("\\")) return true;
  return /\.(?:[cm]?[jt]sx?|py|rs|go|swift)$/i.test(trimmed);
}

function splitXcodebuildTargetSuite(prefix) {
  const trimmed = String(prefix ?? "").trim();
  if (!trimmed) return [];
  if (trimmed.includes("/")) {
    const parts = trimmed.split("/").filter(Boolean);
    if (parts.length === 1 && parts[0].includes(".")) {
      return parts[0].split(".").filter(Boolean);
    }
    return parts;
  }
  if (trimmed.includes(".")) {
    return trimmed.split(".").filter(Boolean);
  }
  return [trimmed];
}

function parseXcodebuildSegments(entry) {
  const rawId = typeof entry.testId === "string" ? entry.testId.trim() : "";
  if (rawId) {
    const colonIdx = rawId.indexOf("::");
    if (colonIdx >= 0) {
      const left = rawId.slice(0, colonIdx).trim();
      const right = rawId.slice(colonIdx + 2).trim();
      const leftSegs = splitXcodebuildTargetSuite(left);
      return right ? [...leftSegs, right] : leftSegs;
    }
    if (rawId.includes("/")) {
      const slashSegs = rawId.split("/").filter(Boolean);
      if (slashSegs.length === 2 && slashSegs[0].includes(".")) {
        return [...slashSegs[0].split(".").filter(Boolean), slashSegs[1]];
      }
      return slashSegs;
    }
    if (rawId.includes(".")) {
      const parenIdx = rawId.indexOf("(");
      if (parenIdx >= 0) {
        const beforeParen = rawId.slice(0, parenIdx);
        const dotSegs = beforeParen.split(".").filter(Boolean);
        if (dotSegs.length > 0) {
          dotSegs[dotSegs.length - 1] += rawId.slice(parenIdx);
          return dotSegs;
        }
      }
      return rawId.split(".").filter(Boolean);
    }
    return [rawId];
  }
  const classname = typeof entry.classname === "string" ? entry.classname.trim() : "";
  const name = typeof entry.name === "string" ? entry.name.trim() : "";
  const segs = splitXcodebuildTargetSuite(classname);
  if (name) segs.push(name);
  return segs;
}

function extractFileAndName(entry) {
  const testId = typeof entry.testId === "string" ? entry.testId.trim() : "";
  const sepIdx = testId.indexOf("::");
  const file =
    (typeof entry.file === "string" && entry.file.trim()) ||
    (typeof entry.classname === "string" && entry.classname.trim()) ||
    (sepIdx > 0 ? testId.slice(0, sepIdx).trim() : "");
  const name =
    (typeof entry.name === "string" && entry.name.trim()) ||
    (sepIdx >= 0 ? testId.slice(sepIdx + 2).trim() : testId);
  return { file, name, testId };
}

function escapeNextestLiteral(val) {
  return String(val).replaceAll("\\", "\\\\").replaceAll(")", "\\)").replaceAll(",", "\\,");
}

const PYTEST_K_RESERVED = new Set(["and", "or", "not"]);

function resolveDottedPytestNodeId(repoDir, dottedName, testName) {
  if (typeof repoDir !== "string" || !repoDir.trim()) return "";
  if (typeof dottedName !== "string" || !dottedName.trim()) return "";
  const trimmed = dottedName.trim();
  if (trimmed.includes("/") || trimmed.includes("\\")) return "";
  const segments = trimmed.split(".");
  if (segments.length === 0 || segments.some((s) => !s || s === "." || s === "..")) {
    return "";
  }
  const absRepo = resolve(repoDir);
  for (let prefixLen = segments.length; prefixLen >= 1; prefixLen -= 1) {
    const relPy = `${segments.slice(0, prefixLen).join("/")}.py`;
    const absPy = resolve(absRepo, relPy);
    if (isPathInsideDir(absPy, absRepo) && existsSync(absPy)) {
      const classParts = segments.slice(prefixLen);
      const parts = [relPy, ...classParts];
      if (testName) parts.push(testName);
      return parts.join("::");
    }
  }
  return "";
}

function sanitizePytestKeywordToken(rawName) {
  if (typeof rawName !== "string") return "";
  const stripped = rawName.replace(/\[[\s\S]*$/, "").trim();
  if (!stripped) return "";
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(stripped)) {
    return PYTEST_K_RESERVED.has(stripped.toLowerCase()) ? "" : stripped;
  }
  const tokens = stripped.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
  const safeTokens = tokens.filter((tok) => !PYTEST_K_RESERVED.has(tok.toLowerCase()));
  return safeTokens.length > 0 ? safeTokens[safeTokens.length - 1] : "";
}

function normalizeGoPackageCandidate(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const normalized = trimmed.replaceAll("\\", "/");
  if (/\.go$/i.test(normalized)) {
    const dir = posix.dirname(normalized);
    if (!dir || dir === ".") return ".";
    if (dir.startsWith("./") || dir.startsWith("../") || dir.startsWith("/")) {
      return dir;
    }
    return `./${dir}`;
  }
  return trimmed;
}

function resolveGoPackageTarget(entry) {
  const testId = typeof entry.testId === "string" ? entry.testId.trim() : "";
  const sepIdx = testId.indexOf("::");
  const testIdPrefix = sepIdx > 0 ? testId.slice(0, sepIdx).trim() : "";
  const candidates = [entry.packageName, entry.classname, entry.file, testIdPrefix];
  for (const candidate of candidates) {
    const resolved = normalizeGoPackageCandidate(candidate);
    if (resolved) return resolved;
  }
  return "./...";
}

export function buildStage1Plan(params) {
  const {
    failedTests = [],
    runner: runnerOverride = null,
    vitestVersion = null,
    vitestCachePresent = false,
    playwrightLastFailedFile = null,
    playwrightLastFailedNonEmpty = false,
    playwrightProject = null,
    pytestCachePresent = false,
    pytestLastFailedFile = null,
    repoDir = null,
    maxArgBytes = 32_768,
  } = params ?? {};

  const hasValidPytestCache =
    typeof pytestLastFailedFile === "string" && pytestLastFailedFile.trim().length > 0
      ? isPytestLastFailedCacheNonEmpty(pytestLastFailedFile)
      : Boolean(pytestCachePresent) ||
        (typeof repoDir === "string" &&
          repoDir.trim().length > 0 &&
          isPytestLastFailedCacheNonEmpty(join(repoDir, ".pytest_cache", "v", "cache", "lastfailed")));

  const items = Array.isArray(failedTests) ? failedTests.filter((t) => t && typeof t === "object") : [];
  if (items.length === 0) {
    const normalizedOverride = String(runnerOverride || "").trim().toLowerCase();
    if (normalizedOverride === "pytest" && hasValidPytestCache) {
      return {
        hasFailedTests: true,
        widenToFullSuite: false,
        totalFailedTests: 0,
        minExpectedTests: 0,
        plans: [
          {
            runner: "pytest",
            mode: "native-last-failed",
            commands: [["pytest", "--lf", "--lfnf=none", "-x"]],
            widenOnExitCodes: [5],
            failedTestCount: 0,
            minExpectedTests: 0,
            warnings: [],
          },
        ],
      };
    }
    return {
      hasFailedTests: false,
      widenToFullSuite: normalizedOverride === "pytest",
      totalFailedTests: 0,
      minExpectedTests: 0,
      plans: [],
    };
  }

  const byRunner = new Map();
  for (const item of items) {
    const r = String(runnerOverride || item.runner || "vitest").toLowerCase();
    if (!byRunner.has(r)) byRunner.set(r, []);
    byRunner.get(r).push(item);
  }

  const plans = [];
  let totalMinExpected = 0;

  for (const [runner, group] of byRunner.entries()) {
    const warnings = [];
    let mode = "exact-id";
    let commands = [];
    let minExpectedTests = group.length;

    if (runner === "vitest") {
      if (isVitest51OrNewer(vitestVersion) && vitestCachePresent) {
        mode = "native-last-failed";
        commands = [["vitest", "run", "--last-failed", "--bail=1"]];
      } else {
        const files = [];
        const fileSet = new Set();
        const names = [];
        const nameSet = new Set();
        for (const t of group) {
          const { file, name } = extractFileAndName(t);
          if (looksLikeJsTestFilePath(file) && !fileSet.has(file)) {
            fileSet.add(file);
            files.push(file);
          }
          if (name && !nameSet.has(name)) {
            nameSet.add(name);
            names.push(escapeRegexLiteral(name));
          }
        }
        const argv = ["vitest", "run", ...files];
        if (names.length > 0) {
          argv.push("-t", names.join("|"));
        }
        argv.push("--bail=1");
        commands = [argv];
      }
    } else if (runner === "playwright") {
      const hasLastFailedPath =
        typeof playwrightLastFailedFile === "string" && playwrightLastFailedFile.trim().length > 0;
      const projectOpt =
        typeof playwrightProject === "string" && playwrightProject.trim().length > 0
          ? playwrightProject.trim()
          : null;
      const verifiedNonEmpty =
        hasLastFailedPath &&
        ((playwrightLastFailedNonEmpty && !projectOpt) ||
          isPlaywrightLastFailedFileNonEmpty(playwrightLastFailedFile, { project: projectOpt }));
      if (hasLastFailedPath && projectOpt && !verifiedNonEmpty && isPlaywrightLastFailedFileNonEmpty(playwrightLastFailedFile)) {
        warnings.push("playwright_last_failed_project_mismatch");
      }
      if (verifiedNonEmpty) {
        mode = "native-last-failed";
        const argv = [
          "playwright",
          "test",
          "--last-failed",
          "--last-failed-file",
          playwrightLastFailedFile,
        ];
        if (projectOpt) {
          argv.push("--project", projectOpt);
        }
        argv.push("--max-failures=1");
        commands = [argv];
      } else {
        const files = [];
        const fileSet = new Set();
        const names = [];
        const nameSet = new Set();
        for (const t of group) {
          const { file, name } = extractFileAndName(t);
          if (looksLikeJsTestFilePath(file) && !fileSet.has(file)) {
            fileSet.add(file);
            files.push(file);
          }
          if (name && !nameSet.has(name)) {
            nameSet.add(name);
            names.push(escapeRegexLiteral(name));
          }
        }
        const argv = ["playwright", "test", ...files];
        if (projectOpt) {
          argv.push("--project", projectOpt);
        }
        if (names.length > 0) {
          argv.push("--grep", names.join("|"));
        }
        argv.push("-x");
        commands = [argv];
      }
    } else if (runner === "jest") {
      // Never use --onlyFailures (in Jest 30 non-watch CLI selects 0 tests without prior failure history, unlike watch mode)
      const files = [];
      const fileSet = new Set();
      const names = [];
      const nameSet = new Set();
      for (const t of group) {
        const { file, name } = extractFileAndName(t);
        if (looksLikeJsTestFilePath(file) && !fileSet.has(file)) {
          fileSet.add(file);
          files.push(file);
        }
        if (name && !nameSet.has(name)) {
          nameSet.add(name);
          names.push(escapeRegexLiteral(name));
        }
      }
      const argv = ["jest", ...files];
      if (names.length > 0) {
        argv.push("-t", names.join("|"));
      }
      argv.push("--bail=1");
      commands = [argv];
    } else if (runner === "nextest") {
      // Default Stage 1 to JUnit -E filtersets (never -R latest in Stage 1)
      mode = "junit-filterset";
      const clauses = [];
      for (const t of group) {
        const { file, name } = extractFileAndName(t);
        const binaryId = (typeof t.binaryId === "string" && t.binaryId.trim()) || file;
        if (!name) continue;
        const clause = binaryId
          ? `(binary_id(=${escapeNextestLiteral(binaryId)}) & test(=${escapeNextestLiteral(name)}))`
          : `test(=${escapeNextestLiteral(name)})`;
        clauses.push(clause);
      }
      const limit = Math.max(64, Number(maxArgBytes) || 32_768);
      let currentBatch = [];
      let currentLen = 0;
      const flushBatch = () => {
        if (currentBatch.length === 0) return;
        commands.push(["cargo", "nextest", "run", "-E", currentBatch.join(" | "), "--fail-fast"]);
        currentBatch = [];
        currentLen = 0;
      };
      for (const clause of clauses) {
        const addedLen = currentBatch.length === 0 ? clause.length : clause.length + 3;
        if (currentBatch.length > 0 && currentLen + addedLen > limit) {
          flushBatch();
        }
        currentBatch.push(clause);
        currentLen += currentBatch.length === 1 ? clause.length : clause.length + 3;
      }
      flushBatch();
    } else if (runner === "pytest") {
      if (hasValidPytestCache) {
        mode = "native-last-failed";
        commands = [["pytest", "--lf", "--lfnf=none", "-x"]];
      } else {
        const nodeIds = [];
        const seenNodes = new Set();
        const kNames = [];
        const seenK = new Set();
        for (const t of group) {
          const tid = typeof t.testId === "string" ? t.testId.trim() : "";
          const rawFile = typeof t.file === "string" ? t.file.trim() : "";
          const rawClassname = typeof t.classname === "string" ? t.classname.trim() : "";
          const { name } = extractFileAndName(t);
          const tidFilePart = tid.includes("::") ? tid.slice(0, tid.indexOf("::")).trim() : tid;

          let validNodeId = "";
          if (rawFile && /\.py$/i.test(rawFile)) {
            validNodeId = tid.startsWith(`${rawFile}::`)
              ? tid
              : name
                ? `${rawFile}::${name}`
                : rawFile;
          } else if (tidFilePart && /\.py$/i.test(tidFilePart)) {
            validNodeId = tid;
          } else if (repoDir) {
            const dottedCandidate = rawClassname || (tid.includes("::") ? tidFilePart : "");
            if (dottedCandidate) {
              validNodeId = resolveDottedPytestNodeId(repoDir, dottedCandidate, name);
            }
          }

          if (validNodeId) {
            if (!seenNodes.has(validNodeId)) {
              seenNodes.add(validNodeId);
              nodeIds.push(validNodeId);
            }
          } else {
            const safeK = sanitizePytestKeywordToken(name);
            if (safeK && !seenK.has(safeK)) {
              seenK.add(safeK);
              kNames.push(safeK);
            }
          }
        }
        if (nodeIds.length > 0 && kNames.length === 0) {
          commands = [["pytest", ...nodeIds, "-x"]];
        } else if (nodeIds.length > 0 && kNames.length > 0) {
          commands = [
            ["pytest", ...nodeIds, "-x"],
            ["pytest", "-k", kNames.join(" or "), "-x"],
          ];
        } else if (kNames.length > 0) {
          mode = "keyword-filter";
          commands = [["pytest", "-k", kNames.join(" or "), "-x"]];
        } else {
          minExpectedTests = 0;
          commands = [];
          warnings.push("no_valid_pytest_targets_or_cache");
        }
      }
    } else if (runner === "go") {
      // Group slash-free top-level tests with | per package; emit per-subtest ^A$/^B$ commands
      const byPkg = new Map();
      for (const t of group) {
        const { name } = extractFileAndName(t);
        const pkg = resolveGoPackageTarget(t);
        if (!name) continue;
        if (!byPkg.has(pkg)) byPkg.set(pkg, { topLevel: [], subtests: [] });
        const bucket = byPkg.get(pkg);
        if (name.includes("/")) {
          if (!bucket.subtests.includes(name)) bucket.subtests.push(name);
        } else if (!bucket.topLevel.includes(name)) {
          bucket.topLevel.push(name);
        }
      }
      for (const [pkg, bucket] of byPkg.entries()) {
        if (bucket.topLevel.length === 1) {
          commands.push([
            "go",
            "test",
            "-json",
            "-count=1",
            "-failfast",
            pkg,
            "-run",
            `^${escapeGoRunSegment(bucket.topLevel[0])}$`,
          ]);
        } else if (bucket.topLevel.length > 1) {
          commands.push([
            "go",
            "test",
            "-json",
            "-count=1",
            "-failfast",
            pkg,
            "-run",
            `^(${bucket.topLevel.map(escapeGoRunSegment).join("|")})$`,
          ]);
        }
        for (const sub of bucket.subtests) {
          const segments = sub.split("/").filter((seg) => seg.length > 0);
          if (segments.length === 0) continue;
          const subPattern = segments.map((seg) => `^${escapeGoRunSegment(seg)}$`).join("/");
          commands.push(["go", "test", "-json", "-count=1", "-failfast", pkg, "-run", subPattern]);
        }
      }
    } else if (runner === "xcodebuild") {
      const specs = [];
      const seen = new Set();
      let usedSuiteFallback = false;
      for (const t of group) {
        const segments = parseXcodebuildSegments(t);
        if (segments.length === 0) continue;
        let spec;
        if (segments.length >= 3) {
          const methodPart = segments.slice(2).join("/");
          if (methodPart.includes("(") || methodPart.includes(")")) {
            spec = `${segments[0]}/${segments[1]}`;
            usedSuiteFallback = true;
          } else {
            spec = `${segments[0]}/${segments[1]}/${methodPart}`;
          }
        } else if (segments.length === 2) {
          if (segments[1].includes("(") || segments[1].includes(")")) {
            spec = segments[0];
            usedSuiteFallback = true;
          } else {
            spec = `${segments[0]}/${segments[1]}`;
          }
        } else {
          spec = segments[0];
        }
        if (spec && !seen.has(spec)) {
          seen.add(spec);
          specs.push(spec);
        }
      }
      if (usedSuiteFallback) {
        mode = "suite-fallback";
        warnings.push("parameterized_swift_test_suite_fallback");
      }
      if (specs.length === 0) {
        minExpectedTests = 0;
        commands = [];
        warnings.push("no_valid_xcodebuild_test_ids");
      } else {
        commands = [
          ["xcodebuild", "test-without-building", ...specs.map((s) => `-only-testing:${s}`)],
        ];
      }
    } else if (runner === "ctest") {
      mode = "native-rerun-failed";
      commands = [["ctest", "--rerun-failed", "--output-on-failure", "--stop-on-failure"]];
    } else {
      warnings.push(`unsupported_stage1_runner: ${runner}`);
    }

    totalMinExpected += minExpectedTests;
    plans.push({
      runner,
      mode,
      commands,
      ...(runner === "pytest" && mode === "native-last-failed" ? { widenOnExitCodes: [5] } : {}),
      failedTestCount: group.length,
      minExpectedTests,
      warnings,
    });
  }

  const hasCommands = plans.some((p) => p.commands.length > 0);
  return {
    hasFailedTests: hasCommands,
    widenToFullSuite: !hasCommands && plans.some((p) => p.runner === "pytest"),
    totalFailedTests: items.length,
    minExpectedTests: totalMinExpected,
    plans,
  };
}

// ============================================================================
// Working-Tree Input Digest, Stage 2 Reuse & 3-Regime Fail-Fast
// ============================================================================

const GLOBAL_INVALIDATION_BASENAMES = new Set([
  "package.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "turbo.json",
  "pyproject.toml",
  "poetry.lock",
  "uv.lock",
  "pipfile.lock",
  "cargo.toml",
  "cargo.lock",
  "gemfile",
  "gemfile.lock",
  "composer.json",
  "composer.lock",
  "go.mod",
  "go.sum",
  "package.resolved",
  "project.yml",
  "quarantine.toml",
  "docker-compose.yml",
  "docker-compose.yaml",
  "compose.yml",
  "compose.yaml",
  "dockerfile",
  "pytest.ini",
  "conftest.py",
  "nextest.toml",
]);

const DIGEST_SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".scratch",
  "dist",
  "target",
  ".next",
  ".venv",
  "venv",
  "DerivedData",
  "build",
  "coverage",
  ".turbo",
  ".cache",
]);

const GIT_ALWAYS_SKIP_DIRS = new Set([".git", "node_modules", ".scratch"]);
const HASH_CHUNK_SIZE = 64 * 1024;

function isGlobalInvalidationPath(relPosix) {
  const norm = normalizeRepoPath(relPosix);
  if (norm === ".config/nextest.toml") return true;
  const base = basename(norm).toLowerCase();
  if (GLOBAL_INVALIDATION_BASENAMES.has(base)) return true;
  if (/^tsconfig(?:\.[^/]+)?\.json$/i.test(base)) return true;
  if (/^dockerfile(?:\.[^/]+)?$/i.test(base)) return true;
  if (/^docker-compose(?:\.[^/]+)?\.ya?ml$/i.test(base)) return true;
  if (/^\.env(?:\.[^/]+)?$/i.test(base)) return true;
  if (/^(?:vitest|jest|playwright|next)\.config\.[^/]+$/i.test(base)) return true;
  return false;
}

function canonicalizeMaybeNonexistent(absPath) {
  const resolved = resolve(absPath);
  try {
    return realpathSync(resolved);
  } catch {
    const parent = dirname(resolved);
    if (parent !== resolved) {
      try {
        return join(realpathSync(parent), basename(resolved));
      } catch {
        return resolved;
      }
    }
    return resolved;
  }
}

function isExcludedAbs(absPath, excludedAbsList) {
  for (const ex of excludedAbsList) {
    if (isPathInsideDir(absPath, ex)) return true;
  }
  return false;
}

export function shouldSkipDigestFilename(name) {
  return (
    name === ".gate-state.json" ||
    name.endsWith(".tmp") ||
    name.startsWith(".gate-state.json.lock") ||
    /^harness-gate-slot-.*\.lock(?:\.reclaim(?:-guard)?-.*)?$/.test(name) ||
    /\.lock\.reclaim(?:-guard)?-/.test(name)
  );
}

function hasSkippedDirSegment(relPosix, skipSet) {
  const parts = relPosix.split("/");
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (skipSet.has(parts[i])) return true;
  }
  return false;
}

function hashLengthPrefixedString(hash, str) {
  const buf = Buffer.from(String(str), "utf8");
  hash.update(`${buf.length}:`);
  hash.update(buf);
  hash.update("\0");
}

function hashFileLengthPrefixed(hash, rel, absPath, chunkBuf) {
  const relBuf = Buffer.from(rel, "utf8");
  const fd = openSync(absPath, "r");
  try {
    const st = fstatSync(fd);
    const fileSize = Number(st.size) || 0;
    hash.update(`${relBuf.length}:`);
    hash.update(relBuf);
    hash.update(`\0${fileSize}:`);
    let remaining = fileSize;
    while (remaining > 0) {
      const toRead = Math.min(chunkBuf.length, remaining);
      const bytesRead = readSync(fd, chunkBuf, 0, toRead, null);
      if (bytesRead <= 0) break;
      hash.update(bytesRead === chunkBuf.length ? chunkBuf : chunkBuf.subarray(0, bytesRead));
      remaining -= bytesRead;
    }
    hash.update("\0");
  } finally {
    closeSync(fd);
  }
}

export function parseDeclaredEnvNames(raw) {
  if (Array.isArray(raw)) {
    return [...new Set(raw.map((s) => String(s ?? "").trim()).filter(Boolean))].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
  }
  if (typeof raw === "string") {
    return [...new Set(raw.split(",").map((s) => s.trim()).filter(Boolean))].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
  }
  return [];
}

export function extractDeclaredEnvMap(envNames, envObj = process.env) {
  const names = parseDeclaredEnvNames(envNames);
  const map = {};
  for (const key of names) {
    const val = envObj && typeof envObj === "object" ? envObj[key] : undefined;
    map[key] = typeof val === "string" ? val : null;
  }
  return map;
}

export function computeDeclaredEnvDigest(envNames, envObj = process.env) {
  const names = parseDeclaredEnvNames(envNames);
  if (names.length === 0) return null;
  const hash = createHash("sha256");
  hash.update("declared-env-v1\0");
  for (const key of names) {
    const hasVal = envObj && typeof envObj === "object" && typeof envObj[key] === "string";
    const keyBuf = Buffer.from(key, "utf8");
    hash.update(`${keyBuf.length}:`);
    hash.update(keyBuf);
    if (hasVal) {
      const valBuf = Buffer.from(envObj[key], "utf8");
      hash.update(`=1:${valBuf.length}:`);
      hash.update(valBuf);
      hash.update("\0");
    } else {
      hash.update("=0:\0");
    }
  }
  return hash.digest("hex");
}

function collectDirImmediateGlobals(repoDir, dirAbs, collector, excludedAbsList) {
  if (isExcludedAbs(dirAbs, excludedAbsList)) return;
  let entries;
  try {
    entries = readdirSync(dirAbs, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (shouldSkipDigestFilename(entry.name)) continue;
    const abs = join(dirAbs, entry.name);
    if (isExcludedAbs(abs, excludedAbsList)) continue;
    const rel = normalizeRepoPath(relative(repoDir, abs));
    if (!rel || rel.startsWith("../")) continue;
    if (!isGlobalInvalidationPath(rel)) continue;
    if (entry.isFile()) {
      collector.add(rel);
    } else if (entry.isSymbolicLink()) {
      try {
        if (statSync(abs).isFile()) {
          collector.add(rel);
        }
      } catch {
        // Broken symlink; ignore safely
      }
    }
  }
}

function runGitLarge(repoDir, args, maxBuffer = 64 * 1024 * 1024) {
  return spawnSync("git", ["-c", "core.fsmonitor=false", ...args], {
    cwd: repoDir,
    encoding: "utf8",
    env: sanitizedEnv(),
    maxBuffer,
  });
}

function listGitIgnoredGlobalFiles(repoDir, excludedAbsList) {
  const skipPathspecs = [...DIGEST_SKIP_DIRS].flatMap((d) => [
    `:(exclude)${d}`,
    `:(exclude,glob)**/${d}/**`,
  ]);
  const res = runGitLarge(
    repoDir,
    ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", ".", ...skipPathspecs],
    64 * 1024 * 1024,
  );
  if (res.status !== 0) {
    return [];
  }
  const found = [];
  for (const raw of res.stdout.split("\0")) {
    if (!raw) continue;
    const rel = normalizeRepoPath(raw);
    if (!rel || rel.startsWith("../")) continue;
    if (shouldSkipDigestFilename(basename(rel))) continue;
    if (hasSkippedDirSegment(rel, DIGEST_SKIP_DIRS)) continue;
    if (!isGlobalInvalidationPath(rel)) continue;
    const abs = resolve(repoDir, rel);
    if (isExcludedAbs(abs, excludedAbsList)) continue;
    try {
      if (statSync(abs).isFile()) {
        found.push(rel);
      }
    } catch {
      // Dangling symlink or disappeared file
    }
  }
  return found;
}

function collectGitSubmoduleEntries(repoDir, excludedAbsList) {
  const stageRes = runGitLarge(repoDir, ["ls-files", "-z", "--stage"], 64 * 1024 * 1024);
  if (stageRes.status !== 0 || !stageRes.stdout) {
    return null;
  }
  const gitlinks = [];
  for (const record of stageRes.stdout.split("\0")) {
    if (!record || !record.startsWith("160000 ")) continue;
    const tabIdx = record.indexOf("\t");
    if (tabIdx < 0) continue;
    const meta = record.slice(0, tabIdx).split(" ");
    const indexSha = meta[1] ?? "";
    const rel = normalizeRepoPath(record.slice(tabIdx + 1));
    if (!rel || rel.startsWith("../")) continue;
    if (hasSkippedDirSegment(rel, GIT_ALWAYS_SKIP_DIRS)) continue;
    const abs = resolve(repoDir, rel);
    if (isExcludedAbs(abs, excludedAbsList)) continue;
    gitlinks.push({ path: rel, indexSha, abs });
  }
  if (gitlinks.length === 0) {
    return null;
  }
  gitlinks.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const subStatusRes = runGit(repoDir, ["submodule", "status", "--recursive"]);
  const recursiveStatus = subStatusRes.status === 0 ? subStatusRes.stdout : "";
  return { gitlinks, recursiveStatus };
}

function hashGitSubmoduleState(hash, submoduleInfo, chunkBuf) {
  if (!submoduleInfo || submoduleInfo.gitlinks.length === 0) return;
  hash.update(`submodules:${submoduleInfo.gitlinks.length}\0`);
  hashLengthPrefixedString(hash, submoduleInfo.recursiveStatus);
  for (const link of submoduleInfo.gitlinks) {
    hashLengthPrefixedString(hash, link.path);
    hashLengthPrefixedString(hash, link.indexSha);
    if (!existsSync(link.abs)) {
      hashLengthPrefixedString(hash, "missing");
      continue;
    }
    const headRes = runGit(link.abs, ["rev-parse", "HEAD"]);
    hashLengthPrefixedString(hash, headRes.status === 0 ? headRes.stdout.trim() : "uninitialized");
    const statusRes = runGit(link.abs, [
      "-c",
      "core.quotepath=false",
      "status",
      "--porcelain=v1",
      "-z",
    ]);
    const statusOut = statusRes.status === 0 ? statusRes.stdout : "";
    hashLengthPrefixedString(hash, statusOut);
    if (statusOut.length > 0) {
      const diffRes = runGitLarge(
        link.abs,
        [
          "-c",
          "core.quotepath=false",
          "-c",
          "diff.external=",
          "diff",
          "--no-ext-diff",
          "--no-textconv",
          "--no-color",
          "HEAD",
          "--",
        ],
        32 * 1024 * 1024,
      );
      hashLengthPrefixedString(hash, diffRes.status === 0 ? diffRes.stdout : "");
      const untrackedRes = runGit(link.abs, ["ls-files", "-z", "--others", "--exclude-standard"]);
      if (untrackedRes.status === 0 && untrackedRes.stdout) {
        const untracked = untrackedRes.stdout
          .split("\0")
          .map((p) => normalizeRepoPath(p))
          .filter(Boolean)
          .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        hash.update(`sub-untracked:${untracked.length}\0`);
        for (const rel of untracked) {
          const fileAbs = resolve(link.abs, rel);
          try {
            if (statSync(fileAbs).isFile()) {
              hashFileLengthPrefixed(hash, `${link.path}/${rel}`, fileAbs, chunkBuf);
            }
          } catch {
            // Skip vanished file
          }
        }
      }
    }
  }
}

function listGitWorkingTreeFiles(repoDir, excludedAbsList) {
  const inside = runGit(repoDir, ["rev-parse", "--is-inside-work-tree"]);
  if (inside.status !== 0 || inside.stdout.trim() !== "true") {
    return null;
  }
  const res = runGitLarge(
    repoDir,
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    64 * 1024 * 1024,
  );
  if (res.status !== 0) {
    return null;
  }
  const files = new Set();
  for (const raw of res.stdout.split("\0")) {
    if (!raw) continue;
    const rel = normalizeRepoPath(raw);
    if (!rel || rel.startsWith("../")) continue;
    if (shouldSkipDigestFilename(basename(rel))) continue;
    if (hasSkippedDirSegment(rel, GIT_ALWAYS_SKIP_DIRS)) continue;
    const abs = resolve(repoDir, rel);
    if (isExcludedAbs(abs, excludedAbsList)) continue;
    try {
      if (statSync(abs).isFile()) {
        files.add(rel);
      }
    } catch {
      // Deleted tracked file or dangling symlink
    }
  }
  return files;
}

function walkWorkingTreeFiles(repoDir, currentDir, collector, options = {}) {
  const {
    excludedAbsList = [],
    filterRel = null,
    visitedRealDirs = new Set([repoDir]),
  } = options;
  let entries;
  try {
    entries = readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const abs = join(currentDir, entry.name);
    if (isExcludedAbs(abs, excludedAbsList)) continue;
    const rel = normalizeRepoPath(relative(repoDir, abs));
    if (!rel || rel.startsWith("../")) continue;
    if (entry.isDirectory()) {
      if (DIGEST_SKIP_DIRS.has(entry.name)) continue;
      let realDir = abs;
      try {
        realDir = realpathSync(abs);
      } catch {
        continue;
      }
      if (visitedRealDirs.has(realDir)) continue;
      visitedRealDirs.add(realDir);
      walkWorkingTreeFiles(repoDir, abs, collector, {
        excludedAbsList,
        filterRel,
        visitedRealDirs,
      });
    } else if (entry.isFile()) {
      if (shouldSkipDigestFilename(entry.name)) continue;
      if (!filterRel || filterRel(rel)) {
        collector.add(rel);
      }
    } else if (entry.isSymbolicLink()) {
      if (shouldSkipDigestFilename(entry.name)) continue;
      let targetStat;
      try {
        targetStat = statSync(abs);
      } catch {
        continue;
      }
      if (targetStat.isFile()) {
        if (!filterRel || filterRel(rel)) {
          collector.add(rel);
        }
      } else if (targetStat.isDirectory() && !DIGEST_SKIP_DIRS.has(entry.name)) {
        let realTarget;
        try {
          realTarget = realpathSync(abs);
        } catch {
          continue;
        }
        if (isPathInsideDir(realTarget, repoDir) && !visitedRealDirs.has(realTarget)) {
          visitedRealDirs.add(realTarget);
          walkWorkingTreeFiles(repoDir, abs, collector, {
            excludedAbsList,
            filterRel,
            visitedRealDirs,
          });
        }
      }
    }
  }
}

export function resolveDigestExcludePaths(repoDir, opts, stateFile, extraExclude = null) {
  const excludes = [];
  if (stateFile) {
    excludes.push(stateFile);
    excludes.push(`${stateFile}.lock`);
  }
  if (typeof opts["log-dir"] === "string" && opts["log-dir"].trim()) {
    excludes.push(
      isAbsolute(opts["log-dir"]) ? opts["log-dir"] : resolve(repoDir, opts["log-dir"]),
    );
  }
  if (typeof opts["stamp-dir"] === "string" && opts["stamp-dir"].trim()) {
    excludes.push(
      isAbsolute(opts["stamp-dir"]) ? opts["stamp-dir"] : resolve(repoDir, opts["stamp-dir"]),
    );
  } else {
    excludes.push(resolve(repoDir, ".scratch", "harness-gate-stamps"));
  }
  if (extraExclude) excludes.push(extraExclude);
  return excludes;
}

export function computeWorkingTreeDigest(params) {
  const {
    repoDir: rawRepoDir,
    stepId = "",
    argv = [],
    hostFingerprint = "",
    inputPaths = [],
    declaredEnv = {},
    excludePaths = [],
  } = params ?? {};

  let repoDir = resolve(rawRepoDir ?? process.cwd());
  try {
    repoDir = realpathSync(repoDir);
  } catch {
    // Keep resolved path
  }
  const excludedAbsList = [];
  const excludedSeen = new Set();
  for (const p of Array.isArray(excludePaths) ? excludePaths : []) {
    if (!p) continue;
    const rawAbs = isAbsolute(p) ? resolve(p) : resolve(repoDir, p);
    const canonAbs = canonicalizeMaybeNonexistent(rawAbs);
    if (canonAbs === repoDir) continue;
    if (!excludedSeen.has(canonAbs)) {
      excludedSeen.add(canonAbs);
      excludedAbsList.push(canonAbs);
    }
  }

  const gitFiles = listGitWorkingTreeFiles(repoDir, excludedAbsList);
  const submoduleInfo =
    gitFiles !== null ? collectGitSubmoduleEntries(repoDir, excludedAbsList) : null;

  // Always fold global invalidation files across repo working tree (incl. gitignored & symlinked .env*)
  const globalSet = new Set();
  if (gitFiles !== null) {
    const manifestDirs = new Set([repoDir]);
    const dotConfigDir = join(repoDir, ".config");
    if (existsSync(dotConfigDir)) {
      manifestDirs.add(dotConfigDir);
    }
    for (const rel of gitFiles) {
      if (isGlobalInvalidationPath(rel)) {
        globalSet.add(rel);
        const parent = dirname(resolve(repoDir, rel));
        if (isPathInsideDir(parent, repoDir)) {
          manifestDirs.add(parent);
        }
      }
    }
    for (const rel of listGitIgnoredGlobalFiles(repoDir, excludedAbsList)) {
      globalSet.add(rel);
    }
    for (const dirAbs of manifestDirs) {
      collectDirImmediateGlobals(repoDir, dirAbs, globalSet, excludedAbsList);
    }
  } else {
    walkWorkingTreeFiles(repoDir, repoDir, globalSet, {
      excludedAbsList,
      filterRel: isGlobalInvalidationPath,
      visitedRealDirs: new Set([repoDir]),
    });
  }

  const normalizedInputs = Array.isArray(inputPaths)
    ? inputPaths.map((p) => String(p).trim()).filter(Boolean)
    : [];

  let failOpen = normalizedInputs.length === 0;
  const scopedSet = new Set();

  if (!failOpen) {
    for (const rawInput of normalizedInputs) {
      const lexInput = isAbsolute(rawInput)
        ? canonicalizeMaybeNonexistent(rawInput)
        : resolve(repoDir, rawInput);
      if (!isPathInsideDir(lexInput, repoDir) || !existsSync(lexInput)) {
        failOpen = true;
        break;
      }
      let lst;
      try {
        lst = lstatSync(lexInput);
      } catch {
        failOpen = true;
        break;
      }
      let targetStat = lst;
      if (lst.isSymbolicLink()) {
        try {
          targetStat = statSync(lexInput);
        } catch {
          failOpen = true;
          break;
        }
      }
      const relInput = normalizeRepoPath(relative(repoDir, lexInput));
      if (targetStat.isFile()) {
        if (!isExcludedAbs(lexInput, excludedAbsList) && relInput) {
          scopedSet.add(relInput);
        }
      } else if (targetStat.isDirectory()) {
        if (lst.isSymbolicLink()) {
          let realDir;
          try {
            realDir = realpathSync(lexInput);
          } catch {
            failOpen = true;
            break;
          }
          if (!isPathInsideDir(realDir, repoDir)) {
            failOpen = true;
            break;
          }
        }
        collectDirImmediateGlobals(repoDir, lexInput, globalSet, excludedAbsList);
        if (gitFiles !== null) {
          const isIgnoredDir =
            relInput !== "" &&
            runGit(repoDir, ["check-ignore", "-q", "--", relInput]).status === 0;
          if (isIgnoredDir) {
            walkWorkingTreeFiles(repoDir, lexInput, scopedSet, {
              excludedAbsList,
              visitedRealDirs: new Set([repoDir]),
            });
          } else {
            const prefix = relInput ? `${relInput}/` : "";
            for (const rel of gitFiles) {
              if (!prefix || rel.startsWith(prefix)) {
                scopedSet.add(rel);
              }
            }
          }
        } else {
          walkWorkingTreeFiles(repoDir, lexInput, scopedSet, {
            excludedAbsList,
            visitedRealDirs: new Set([repoDir]),
          });
        }
      } else {
        failOpen = true;
        break;
      }
    }
  }

  const finalSet = new Set(globalSet);
  if (failOpen) {
    if (gitFiles !== null) {
      for (const rel of gitFiles) {
        finalSet.add(rel);
      }
    } else {
      walkWorkingTreeFiles(repoDir, repoDir, finalSet, {
        excludedAbsList,
        visitedRealDirs: new Set([repoDir]),
      });
    }
  } else {
    for (const rel of scopedSet) {
      finalSet.add(rel);
    }
  }

  const filesHashed = [...finalSet].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const globalFilesIncluded = [...globalSet].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const hash = createHash("sha256");
  hash.update("gate-step-v2\0");
  hashLengthPrefixedString(hash, stepId);
  hashLengthPrefixedString(hash, JSON.stringify(Array.isArray(argv) ? argv : [String(argv)]));
  hashLengthPrefixedString(hash, hostFingerprint);

  const envKeys =
    declaredEnv && typeof declaredEnv === "object"
      ? Object.keys(declaredEnv).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      : [];
  hash.update(`env:${envKeys.length}\0`);
  for (const k of envKeys) {
    const keyBuf = Buffer.from(k, "utf8");
    hash.update(`${keyBuf.length}:`);
    hash.update(keyBuf);
    const val = declaredEnv[k];
    if (typeof val === "string") {
      const valBuf = Buffer.from(val, "utf8");
      hash.update(`=1:${valBuf.length}:`);
      hash.update(valBuf);
      hash.update("\0");
    } else {
      hash.update("=0:\0");
    }
  }
  hash.update(`files:${filesHashed.length}\0`);

  const chunkBuf = Buffer.allocUnsafe(HASH_CHUNK_SIZE);
  for (const rel of filesHashed) {
    const abs = resolve(repoDir, rel);
    hashFileLengthPrefixed(hash, rel, abs, chunkBuf);
  }
  hashGitSubmoduleState(hash, submoduleInfo, chunkBuf);

  return {
    digest: hash.digest("hex"),
    failOpen,
    fileCount: filesHashed.length,
    globalFilesIncluded,
    filesHashed,
  };
}

export function normalizeCoveragePolicy(opts) {
  if (!opts || typeof opts !== "object") return null;
  const rawBaseline =
    opts.baselineCoverage !== undefined
      ? opts.baselineCoverage
      : opts.baseline !== undefined
        ? opts.baseline
        : opts["baseline-coverage"];
  if (rawBaseline === undefined || rawBaseline === null) return null;
  if (typeof rawBaseline === "string" && rawBaseline.trim() === "") return null;
  const baselineCoverage = Number(rawBaseline);
  if (!Number.isFinite(baselineCoverage)) return null;
  const rawMetric = opts.coverageMetric ?? opts.metric ?? opts["coverage-metric"] ?? "line";
  const coverageMetric = String(rawMetric).trim().toLowerCase() || "line";
  const freshbrew = Boolean(opts.freshbrew);
  const rawMaxDrop = opts.maxDropPp !== undefined ? opts.maxDropPp : opts["max-drop-pp"];
  const maxDropPp =
    rawMaxDrop === undefined ||
    rawMaxDrop === null ||
    (typeof rawMaxDrop === "string" && rawMaxDrop.trim() === "")
      ? freshbrew
        ? 2.5
        : 0.5
      : Number(rawMaxDrop);
  if (!Number.isFinite(maxDropPp)) return null;
  return {
    baselineCoverage,
    coverageMetric,
    maxDropPp,
    freshbrew,
  };
}

function coveragePoliciesEqual(a, b) {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return (
    a.baselineCoverage === b.baselineCoverage &&
    a.coverageMetric === b.coverageMetric &&
    a.maxDropPp === b.maxDropPp &&
    a.freshbrew === b.freshbrew
  );
}

function validateCliCoverageOptions(opts) {
  const rawMetric = opts["coverage-metric"] ?? "line";
  const coverageMetric = typeof rawMetric === "string" ? rawMetric.trim().toLowerCase() : "";
  if (coverageMetric !== "line" && coverageMetric !== "branch") {
    return {
      ok: false,
      error: `Usage error: --coverage-metric must be "line" or "branch" (got "${rawMetric}")`,
    };
  }
  const rawMaxDrop =
    typeof opts["max-drop-pp"] === "string"
      ? opts["max-drop-pp"]
      : opts.freshbrew
        ? "2.5"
        : "0.5";
  const maxDropPp = parseStrictNumber(rawMaxDrop, { min: 0, max: 5.0 });
  if (maxDropPp === null) {
    return { ok: false, error: "Usage error: --max-drop-pp must be between 0 and 5.0" };
  }
  if (typeof opts["baseline-coverage"] === "string") {
    const baselineCoverage = parseStrictNumber(opts["baseline-coverage"], { min: 0, max: 100 });
    if (baselineCoverage === null) {
      return { ok: false, error: "Usage error: --baseline-coverage must be a number in [0, 100]" };
    }
    return {
      ok: true,
      coveragePolicy: {
        baselineCoverage,
        coverageMetric,
        maxDropPp,
        freshbrew: Boolean(opts.freshbrew),
      },
    };
  }
  return { ok: true, coveragePolicy: null };
}

export function evaluateStepReuse(record, options) {
  if (!record || typeof record !== "object") {
    return { reusable: false, reason: "missing_record" };
  }
  const {
    inputDigest,
    hostFingerprint,
    requestedParser = null,
    minTests = null,
    nowMs = Date.now(),
    ttlSeconds = null,
    coveragePolicy = null,
  } = options ?? {};
  if (record.status !== "pass") return { reusable: false, reason: "status_not_pass" };
  if (record.exitCode !== 0) return { reusable: false, reason: "non_zero_exit" };
  if (typeof record.inputDigest !== "string" || !record.inputDigest || record.inputDigest !== inputDigest) {
    return { reusable: false, reason: "input_digest_mismatch" };
  }
  if (record.retried !== false) return { reusable: false, reason: "step_retried" };
  if (record.stochastic !== false) return { reusable: false, reason: "step_stochastic" };
  if (typeof record.hostFingerprint !== "string" || record.hostFingerprint !== hostFingerprint) {
    return { reusable: false, reason: "host_fingerprint_mismatch" };
  }
  if (
    requestedParser === "none" ||
    record.requestedParser === "none" ||
    record.parser === "none" ||
    typeof record.parser !== "string" ||
    !record.parser.trim()
  ) {
    return { reusable: false, reason: "unstructured_parser_none" };
  }
  if (typeof requestedParser === "string" && requestedParser.trim()) {
    if (record.requestedParser !== requestedParser) {
      return { reusable: false, reason: "parser_mismatch" };
    }
  }
  const hasRequestedMinTests = minTests !== null && minTests !== undefined;
  if (hasRequestedMinTests) {
    if (typeof minTests !== "number" || !Number.isInteger(minTests) || minTests < 0) {
      return { reusable: false, reason: "invalid_min_tests" };
    }
    if (typeof record.minTests !== "number" || record.minTests < minTests) {
      return { reusable: false, reason: "min_tests_mismatch" };
    }
  }
  const effectiveMinTests = hasRequestedMinTests
    ? minTests
    : typeof record.minTests === "number" && Number.isInteger(record.minTests) && record.minTests >= 0
      ? record.minTests
      : 1;
  const requiredExecuted = Math.max(1, effectiveMinTests);
  if (
    typeof record.executedTests !== "number" ||
    !Number.isInteger(record.executedTests) ||
    record.executedTests < requiredExecuted
  ) {
    return { reusable: false, reason: "executed_tests_below_floor" };
  }
  const cachedAtMs = Date.parse(record.cachedAt);
  if (!Number.isFinite(cachedAtMs)) return { reusable: false, reason: "invalid_cached_at" };

  const hasCallerTtl = ttlSeconds !== null && ttlSeconds !== undefined;
  const hasRecordTtl = record.ttlSeconds !== null && record.ttlSeconds !== undefined;
  let effectiveTtl;
  if (hasCallerTtl && hasRecordTtl) {
    const cTtl = typeof ttlSeconds === "number" ? ttlSeconds : NaN;
    const rTtl = typeof record.ttlSeconds === "number" ? record.ttlSeconds : NaN;
    effectiveTtl = Number.isFinite(cTtl) && Number.isFinite(rTtl) ? Math.min(cTtl, rTtl) : NaN;
  } else if (hasCallerTtl) {
    effectiveTtl = typeof ttlSeconds === "number" ? ttlSeconds : NaN;
  } else if (hasRecordTtl) {
    effectiveTtl = typeof record.ttlSeconds === "number" ? record.ttlSeconds : NaN;
  } else {
    effectiveTtl = 86400;
  }
  if (!Number.isFinite(effectiveTtl) || effectiveTtl <= 0) {
    return { reusable: false, reason: "invalid_ttl" };
  }
  const ageMs = nowMs - cachedAtMs;
  if (!Number.isFinite(ageMs) || ageMs < -60_000 || ageMs > effectiveTtl * 1000) {
    return { reusable: false, reason: "step_expired" };
  }
  const expectedCoveragePolicy = normalizeCoveragePolicy(coveragePolicy ?? null);
  if (expectedCoveragePolicy !== null && !Object.hasOwn(record, "coveragePolicy")) {
    return { reusable: false, reason: "coverage_policy_mismatch" };
  }
  const rawRecordedCoveragePolicy = Object.hasOwn(record, "coveragePolicy")
    ? record.coveragePolicy
    : null;
  const recordedCoveragePolicy = normalizeCoveragePolicy(rawRecordedCoveragePolicy ?? null);
  if (
    rawRecordedCoveragePolicy !== null &&
    rawRecordedCoveragePolicy !== undefined &&
    recordedCoveragePolicy === null
  ) {
    return { reusable: false, reason: "coverage_policy_mismatch" };
  }
  if (!coveragePoliciesEqual(recordedCoveragePolicy, expectedCoveragePolicy)) {
    return { reusable: false, reason: "coverage_policy_mismatch" };
  }
  return { reusable: true, reason: null };
}

export function canReuseStep(record, options) {
  return evaluateStepReuse(record, options).reusable;
}

export function computeDefaultHostFingerprint() {
  const nodeMajor = process.versions.node.split(".")[0] ?? "22";
  return `${process.platform}-${process.arch}|node${nodeMajor}`;
}

export function resolveStateFilePath(repoDir, explicitStateFile) {
  if (typeof explicitStateFile === "string" && explicitStateFile.trim()) {
    return isAbsolute(explicitStateFile) ? explicitStateFile : resolve(repoDir, explicitStateFile);
  }
  let canonicalRepo = repoDir;
  try {
    canonicalRepo = realpathSync(repoDir);
  } catch {
    // Keep resolved path
  }
  const repoHash = createHash("sha256").update(canonicalRepo).digest("hex").slice(0, 16);
  const commonRes = runGit(repoDir, ["rev-parse", "--git-common-dir"]);
  if (commonRes.status === 0 && commonRes.stdout.trim()) {
    const rawCommon = commonRes.stdout.trim();
    const commonDir = isAbsolute(rawCommon) ? rawCommon : resolve(repoDir, rawCommon);
    return join(commonDir, "gate-state", `${repoHash}.json`);
  }
  return join(tmpdir(), "harness-gate-state", `${repoHash}.json`);
}

export function loadGateState(stateFile, hostFingerprint) {
  const empty = {
    schemaVersion: 1,
    hostFingerprint,
    lastTreeOid: null,
    updatedAt: new Date().toISOString(),
    ttlSeconds: 86400,
    failedTests: [],
    steps: {},
  };
  if (!existsSync(stateFile)) return empty;
  try {
    const parsed = JSON.parse(readFileSync(stateFile, "utf8"));
    if (!parsed || typeof parsed !== "object" || parsed.schemaVersion !== 1) {
      return empty;
    }
    return {
      schemaVersion: 1,
      hostFingerprint: typeof parsed.hostFingerprint === "string" ? parsed.hostFingerprint : hostFingerprint,
      lastTreeOid: typeof parsed.lastTreeOid === "string" ? parsed.lastTreeOid : null,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : empty.updatedAt,
      ttlSeconds: Number.isFinite(parsed.ttlSeconds) ? parsed.ttlSeconds : 86400,
      failedTests: Array.isArray(parsed.failedTests) ? parsed.failedTests : [],
      steps: parsed.steps && typeof parsed.steps === "object" && !Array.isArray(parsed.steps) ? parsed.steps : {},
    };
  } catch {
    return empty;
  }
}

function readStateLockOwner(lockDir) {
  const ownerPath = join(lockDir, "owner.json");
  if (!existsSync(ownerPath)) return null;
  try {
    return JSON.parse(readFileSync(ownerPath, "utf8"));
  } catch {
    return null;
  }
}

function releaseStateLock(lockDir, expectedPid, expectedToken, expectedIno = null) {
  try {
    let curStat;
    try {
      curStat = statSync(lockDir, { bigint: true });
    } catch {
      return;
    }
    if (
      typeof expectedIno === "bigint" &&
      expectedIno !== 0n &&
      curStat.ino !== expectedIno
    ) {
      return;
    }
    const owner = readStateLockOwner(lockDir);
    if (
      !owner ||
      owner.hostname !== hostname() ||
      !Number.isInteger(owner.pid) ||
      owner.pid !== expectedPid ||
      typeof owner.token !== "string" ||
      !owner.token ||
      owner.token !== expectedToken
    ) {
      return;
    }
    rmSync(lockDir, { recursive: true, force: true });
  } catch {
    // Best effort lock cleanup
  }
}

export async function withGateStateLock(stateFile, fn, options = {}) {
  const { timeoutMs = 15_000, staleMs = 30_000, allowForeignHostReclaim = false } = options ?? {};
  const parentDir = dirname(resolve(stateFile));
  mkdirSync(parentDir, { recursive: true });
  const lockDir = `${resolve(stateFile)}.lock`;
  const ownerPath = join(lockDir, "owner.json");
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  const deadline = Date.now() + Math.max(100, Number(timeoutMs) || 15_000);
  const effectiveStaleMs = Math.max(100, Number(staleMs) || 30_000);
  let reclaimSeq = 0;

  while (true) {
    let acquired = false;
    let acquiredIno = null;
    try {
      mkdirSync(lockDir);
      acquired = true;
      acquiredIno = statSync(lockDir, { bigint: true }).ino;
    } catch (err) {
      if (acquired) {
        releaseStateLock(lockDir, process.pid, token, acquiredIno);
      }
      if (!err || err.code !== "EEXIST") {
        throw err;
      }
    }

    if (acquired) {
      const verifyLockInode = () => {
        if (typeof acquiredIno !== "bigint" || acquiredIno === 0n) return;
        let curIno;
        try {
          curIno = statSync(lockDir, { bigint: true }).ino;
        } catch {
          throw new Error(`Lost gate state lock directory before operation: ${lockDir}`);
        }
        if (curIno !== acquiredIno) {
          throw new Error(`Lost gate state lock ownership (inode changed): ${lockDir}`);
        }
      };
      const assertLockOwned = () => {
        verifyLockInode();
        const currentOwner = readStateLockOwner(lockDir);
        if (
          !currentOwner ||
          currentOwner.hostname !== hostname() ||
          currentOwner.pid !== process.pid ||
          currentOwner.token !== token
        ) {
          throw new Error(`Lost gate state lock ownership before write: ${lockDir}`);
        }
      };
      const writeAtomicFenced = (targetPath, content) => {
        const dir = resolve(targetPath, "..");
        mkdirSync(dir, { recursive: true });
        const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
        const fd = openSync(tmpPath, "w");
        try {
          writeSync(fd, content, undefined, "utf8");
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        try {
          assertLockOwned();
          renameSync(tmpPath, targetPath);
        } catch (err) {
          try {
            rmSync(tmpPath, { force: true });
          } catch {
            // Best effort cleanup of orphaned temp file
          }
          throw err;
        }
      };
      try {
        verifyLockInode();
        writeFileAtomic(
          ownerPath,
          `${JSON.stringify(
            {
              pid: process.pid,
              hostname: hostname(),
              token,
              acquiredAtMs: Date.now(),
            },
            null,
            2,
          )}\n`,
        );
        return await fn({ lockDir, token, assertLockOwned, writeAtomicFenced });
      } finally {
        releaseStateLock(lockDir, process.pid, token, acquiredIno);
      }
    }

    let stat = null;
    try {
      stat = statSync(lockDir, { bigint: true });
    } catch (statErr) {
      if (statErr && statErr.code === "ENOENT" && Date.now() < deadline) {
        continue;
      }
    }

    const owner = readStateLockOwner(lockDir);
    const now = Date.now();
    const lockAgeMs = stat ? now - Number(stat.mtimeMs) : 0;
    const ownerAgeMs =
      owner && Number.isFinite(owner.acquiredAtMs) ? now - owner.acquiredAtMs : lockAgeMs;
    const isForeignHostOwner =
      owner !== null && typeof owner.hostname === "string" && owner.hostname !== hostname();
    const isAliveLocalPid =
      owner &&
      owner.hostname === hostname() &&
      Number.isInteger(owner.pid) &&
      isPidAlive(owner.pid);
    const isDeadLocalPid =
      owner &&
      owner.hostname === hostname() &&
      Number.isInteger(owner.pid) &&
      !isPidAlive(owner.pid);

    if (isForeignHostOwner && !allowForeignHostReclaim && ownerAgeMs > effectiveStaleMs) {
      throw new Error(
        `Refusing to reclaim foreign-host gate state lock owned by "${owner.hostname}" (gate state locks are host-local): ${lockDir}`,
      );
    }

    const isOrphanEmptyExpired =
      owner === null && lockAgeMs > Math.min(5_000, effectiveStaleMs);
    const isForeignReclaimAllowed =
      isForeignHostOwner && allowForeignHostReclaim && ownerAgeMs > effectiveStaleMs;
    const isMalformedLocalOwnerExpired =
      owner !== null &&
      !isForeignHostOwner &&
      !isAliveLocalPid &&
      !isDeadLocalPid &&
      ownerAgeMs > effectiveStaleMs;

    if (
      stat &&
      (isDeadLocalPid ||
        isOrphanEmptyExpired ||
        isForeignReclaimAllowed ||
        isMalformedLocalOwnerExpired)
    ) {
      const guardDir = `${lockDir}.reclaim-guard-${stat.ino ?? 0n}`;
      let guardHeld = false;
      try {
        mkdirSync(guardDir);
        guardHeld = true;
      } catch (guardErr) {
        if (guardErr && guardErr.code === "EEXIST") {
          try {
            if (Date.now() - statSync(guardDir).mtimeMs > 5_000) {
              rmSync(guardDir, { recursive: true, force: true });
            }
          } catch {
            // Already cleaned up
          }
        }
      }
      if (guardHeld) {
        try {
          let curIno = null;
          try {
            curIno = statSync(lockDir, { bigint: true }).ino;
          } catch {
            curIno = null;
          }
          const curOwner = curIno !== null ? readStateLockOwner(lockDir) : null;
          const curAliveLocal =
            curOwner &&
            curOwner.hostname === hostname() &&
            Number.isInteger(curOwner.pid) &&
            isPidAlive(curOwner.pid);
          const curForeignBlocked =
            curOwner !== null &&
            typeof curOwner.hostname === "string" &&
            curOwner.hostname !== hostname() &&
            !allowForeignHostReclaim;
          if (
            curIno !== null &&
            !curAliveLocal &&
            !curForeignBlocked &&
            (stat.ino === 0n || curIno === stat.ino)
          ) {
            reclaimSeq += 1;
            const reclaimDir = `${lockDir}.reclaim-${process.pid}-${Date.now()}-${reclaimSeq}`;
            try {
              renameSync(lockDir, reclaimDir);
              rmSync(reclaimDir, { recursive: true, force: true });
            } catch {
              // Lost race to another reclaimer or holder released it
            }
          }
        } finally {
          try {
            rmSync(guardDir, { recursive: true, force: true });
          } catch {
            // Best effort
          }
        }
        continue;
      }
    }

    if (Date.now() >= deadline) {
      if (isForeignHostOwner) {
        throw new Error(
          `Timed out waiting for foreign-host gate state lock owned by "${owner.hostname}" (gate state locks are host-local): ${lockDir}`,
        );
      }
      throw new Error(`Timed out waiting for gate state lock: ${lockDir}`);
    }
    await sleep(10 + Math.floor(Math.random() * 20));
  }
}

export function evaluateFailFast(params) {
  const {
    regime,
    failedCount = 0,
    failedPackages = 0,
    exitCode = 0,
    maxFailures = 15,
    maxFailedPkgs = 3,
  } = params ?? {};

  if (!VALID_REGIMES.has(regime)) {
    throw new Error(`Invalid regime "${regime}" (expected preflight, local, or ci)`);
  }

  const isInfraExit = exitCode === 75 || exitCode === 137;

  if (regime === "preflight") {
    if (isInfraExit) {
      return { halt: true, reason: "preflight_infra_fault", preserveGreenRecords: true };
    }
    if (exitCode !== 0 || failedCount > 0) {
      return { halt: true, reason: "preflight_failed", preserveGreenRecords: true };
    }
    return { halt: false, reason: null, preserveGreenRecords: true };
  }

  if (regime === "local") {
    if (isInfraExit) {
      return { halt: true, reason: "infra_fault", preserveGreenRecords: true };
    }
    if (failedCount >= 1 || exitCode !== 0) {
      return { halt: true, reason: "first_failure", preserveGreenRecords: true };
    }
    return { halt: false, reason: null, preserveGreenRecords: true };
  }

  // regime === "ci"
  if (isInfraExit) {
    return { halt: true, reason: "ci_infra_fault", preserveGreenRecords: true };
  }
  if (failedCount > maxFailures) {
    return { halt: true, reason: "max_failures_exceeded", preserveGreenRecords: true };
  }
  if (failedPackages >= maxFailedPkgs) {
    return { halt: true, reason: "max_failed_packages_reached", preserveGreenRecords: true };
  }
  return { halt: false, reason: null, preserveGreenRecords: true };
}

// ============================================================================
// LPT Sharding, Stale-Key Pruning, Clamped EWMA & Shard Completeness
// ============================================================================

function normalizeDurationsStore(raw) {
  const durations = {};
  const missedFullRuns = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { durations, missedFullRuns };
  }
  const sourceDurations =
    raw.durations && typeof raw.durations === "object" && !Array.isArray(raw.durations)
      ? raw.durations
      : raw;
  const sourceMissed =
    raw.missedFullRuns && typeof raw.missedFullRuns === "object" && !Array.isArray(raw.missedFullRuns)
      ? raw.missedFullRuns
      : {};

  for (const [key, val] of Object.entries(sourceDurations)) {
    if (key === "missedFullRuns" || key === "schemaVersion" || key === "updatedAt") continue;
    if (typeof val === "number" && Number.isFinite(val) && val >= 0) {
      durations[key] = val;
    } else if (
      val &&
      typeof val === "object" &&
      typeof val.durationSec === "number" &&
      Number.isFinite(val.durationSec) &&
      val.durationSec >= 0
    ) {
      durations[key] = val.durationSec;
      if (Number.isInteger(val.missedFullRuns) && val.missedFullRuns > 0) {
        missedFullRuns[key] = val.missedFullRuns;
      }
    }
  }
  for (const [key, count] of Object.entries(sourceMissed)) {
    if (Number.isInteger(count) && count > 0 && Object.prototype.hasOwnProperty.call(durations, key)) {
      missedFullRuns[key] = count;
    }
  }
  return { durations, missedFullRuns };
}

function computeP75(values) {
  if (!Array.isArray(values) || values.length === 0) return 1.0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(0.75 * sorted.length) - 1));
  return sorted[idx];
}

export function computeLptShards(params) {
  const { tests = [], durations: rawDurations = {}, shards = 1, bootSec = 0 } = params ?? {};
  const requestedShards = Math.max(1, Math.floor(Number(shards) || 1));
  const safeBootSec = Number.isFinite(bootSec) && bootSec >= 0 ? bootSec : 0;

  const uniqueTests = [];
  const seen = new Set();
  for (const rawId of Array.isArray(tests) ? tests : []) {
    const id = String(rawId ?? "").trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      uniqueTests.push(id);
    }
  }

  const { durations } = normalizeDurationsStore(rawDurations);
  const knownPositiveValues = Object.values(durations).filter(
    (v) => typeof v === "number" && Number.isFinite(v) && v > 0,
  );
  const defaultDuration = knownPositiveValues.length > 0 ? computeP75(knownPositiveValues) : 1.0;

  const weighted = uniqueTests.map((id) => ({
    id,
    duration:
      Object.hasOwn(durations, id) &&
      typeof durations[id] === "number" &&
      Number.isFinite(durations[id]) &&
      durations[id] >= 0
        ? durations[id]
        : defaultDuration,
  }));

  // Graham LPT: sort descending by estimated duration (deterministic tie-break by ID)
  weighted.sort((a, b) => {
    if (b.duration !== a.duration) return b.duration - a.duration;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const totalDuration = weighted.reduce((acc, item) => acc + item.duration, 0);
  const maxItemDuration = weighted.reduce((max, item) => Math.max(max, item.duration), 0);

  const bootCap =
    safeBootSec > 0 ? Math.floor(totalDuration / (2 * safeBootSec)) : requestedShards;
  const maxCandidateK = Math.max(
    1,
    Math.min(requestedShards, Math.max(1, bootCap), Math.max(1, weighted.length)),
  );

  const runLpt = (k) => {
    const candidateBuckets = Array.from({ length: k }, (_, index) => ({
      index,
      totalDuration: 0,
      tests: [],
    }));
    for (const item of weighted) {
      let best = candidateBuckets[0];
      for (let i = 1; i < candidateBuckets.length; i += 1) {
        if (candidateBuckets[i].totalDuration < best.totalDuration) {
          best = candidateBuckets[i];
        }
      }
      best.tests.push(item.id);
      best.totalDuration += item.duration;
    }
    const candidateMakespan = candidateBuckets.reduce((max, b) => Math.max(max, b.totalDuration), 0);
    return { buckets: candidateBuckets, makespan: candidateMakespan };
  };

  let bestK = 1;
  let bestResult = runLpt(1);
  for (let k = 2; k <= maxCandidateK; k += 1) {
    const res = runLpt(k);
    const reduction = bestResult.makespan - res.makespan;
    const addedShards = k - bestK;
    const meetsMarginalGain =
      safeBootSec > 0
        ? reduction > 1e-9 && reduction + 1e-9 >= addedShards * safeBootSec
        : reduction > 1e-9;
    if (meetsMarginalGain) {
      bestK = k;
      bestResult = res;
    }
  }

  const effectiveShards = bestK;
  const buckets = bestResult.buckets;
  const makespan = bestResult.makespan;
  const minBreakEvenDuration =
    effectiveShards > 1
      ? 2 * effectiveShards * safeBootSec
      : 2 * requestedShards * safeBootSec;
  const breakEvenMet =
    requestedShards <= 1 ||
    safeBootSec <= 0 ||
    (effectiveShards > 1 && totalDuration + 1e-9 >= minBreakEvenDuration);
  const stragglerCap = bestK;
  const stragglerCapped = breakEvenMet && bestK < maxCandidateK;

  return {
    requestedShards,
    effectiveShards,
    bootSec: safeBootSec,
    bootCap,
    totalDuration: Number(totalDuration.toFixed(4)),
    maxItemDuration: Number(maxItemDuration.toFixed(4)),
    stragglerCap,
    stragglerCapped,
    minBreakEvenDuration: Number(minBreakEvenDuration.toFixed(4)),
    breakEvenMet,
    defaultDuration: Number(defaultDuration.toFixed(4)),
    makespan: Number(makespan.toFixed(4)),
    shards: buckets.map((b) => ({
      index: b.index,
      totalDuration: Number(b.totalDuration.toFixed(4)),
      testCount: b.tests.length,
      tests: b.tests,
    })),
  };
}

export function updateDurationEwma(params) {
  const {
    existing = {},
    observed = {},
    activeTests = null,
    exitCode = 0,
    failedTestCount = 0,
    stalled = false,
    criticalPressure = false,
    fullRun = false,
    partialRun = false,
    pruneAfterMissedFullRuns = 1,
  } = params ?? {};

  const store = normalizeDurationsStore(existing);
  const durations = { ...store.durations };
  const missedFullRuns = { ...store.missedFullRuns };

  if (exitCode !== 0 || failedTestCount > 0 || stalled || criticalPressure) {
    const skippedReason =
      exitCode !== 0
        ? `non_zero_exit_${exitCode}`
        : failedTestCount > 0
          ? "failed_testcases_in_junit"
          : stalled
            ? "run_stalled"
            : "critical_pressure";
    return {
      updated: false,
      skippedReason,
      durations,
      missedFullRuns,
      prunedKeys: [],
    };
  }

  const observedKeys = new Set();
  if (observed && typeof observed === "object" && !Array.isArray(observed)) {
    for (const [id, rawVal] of Object.entries(observed)) {
      const obs = Number(rawVal);
      if (!Number.isFinite(obs) || obs < 0) continue;
      observedKeys.add(id);
      const old = durations[id];
      if (typeof old === "number" && Number.isFinite(old) && old > 0) {
        const clamped = Math.min(Math.max(obs, 0.25 * old), 3.0 * old);
        durations[id] = Number((0.3 * clamped + 0.7 * old).toFixed(4));
      } else {
        durations[id] = Number(obs.toFixed(4));
      }
      delete missedFullRuns[id];
    }
  }

  const prunedKeys = [];
  if (fullRun) {
    const activeSet = new Set(
      Array.isArray(activeTests)
        ? activeTests.map((t) => String(t).trim()).filter(Boolean)
        : observedKeys,
    );
    const pruneThreshold =
      Number.isInteger(pruneAfterMissedFullRuns) && pruneAfterMissedFullRuns > 1
        ? pruneAfterMissedFullRuns
        : 1;
    for (const key of Object.keys(durations)) {
      if (!activeSet.has(key)) {
        if (pruneThreshold <= 1) {
          delete durations[key];
          delete missedFullRuns[key];
          prunedKeys.push(key);
        } else {
          const nextMiss = (missedFullRuns[key] ?? 0) + 1;
          if (nextMiss >= pruneThreshold) {
            delete durations[key];
            delete missedFullRuns[key];
            prunedKeys.push(key);
          } else {
            missedFullRuns[key] = nextMiss;
          }
        }
      } else {
        delete missedFullRuns[key];
      }
    }
  } else if (!partialRun && Array.isArray(activeTests)) {
    const activeSet = new Set(activeTests.map((t) => String(t).trim()).filter(Boolean));
    for (const key of Object.keys(durations)) {
      const presentNow = observedKeys.has(key) || activeSet.has(key);
      if (presentNow) {
        delete missedFullRuns[key];
      } else {
        const nextMiss = (missedFullRuns[key] ?? 0) + 1;
        if (nextMiss >= 3) {
          delete durations[key];
          delete missedFullRuns[key];
          prunedKeys.push(key);
        } else {
          missedFullRuns[key] = nextMiss;
        }
      }
    }
  }

  prunedKeys.sort();
  return {
    updated: true,
    skippedReason: null,
    durations,
    missedFullRuns,
    prunedKeys,
  };
}

export function verifyShardCompleteness(params) {
  const {
    plannedTests = [],
    junitFiles = [],
    shardExitCodes = null,
    requireShardExitCodes = false,
    allowEmptyPlan = false,
  } = params ?? {};
  const plannedSet = new Set(
    (Array.isArray(plannedTests) ? plannedTests : [])
      .map((t) => String(t ?? "").trim())
      .filter(Boolean),
  );
  const normalizedJunitFiles = (Array.isArray(junitFiles) ? junitFiles : [])
    .filter((f) => typeof f === "string" && f.trim().length > 0);

  const seenCounts = new Map();
  const failedSet = new Set();
  const observedDurations = {};
  const unreadableFiles = [];
  const truncatedFiles = [];

  for (const filePath of normalizedJunitFiles) {
    if (!existsSync(filePath)) {
      unreadableFiles.push(filePath);
      continue;
    }
    try {
      const raw = readFileSync(filePath, "utf8");
      const cases = parseJunitXml(raw);
      for (const tc of cases) {
        if (tc.status === "skipped") continue;
        seenCounts.set(tc.id, (seenCounts.get(tc.id) ?? 0) + 1);
        if (tc.status === "fail" || tc.status === "error") {
          failedSet.add(tc.id);
        }
        if (tc.timeSec !== null) {
          observedDurations[tc.id] = tc.timeSec;
        }
      }
    } catch (err) {
      unreadableFiles.push(filePath);
      if (/truncated|unclosed|unterminated/i.test(String(err?.message ?? ""))) {
        truncatedFiles.push(filePath);
      }
    }
  }

  let shardExitCodesVerified = false;
  let failedShardIndices = [];
  let missingShardExits = false;
  let invalidShardExitCodes = false;

  if (shardExitCodes !== null && shardExitCodes !== undefined) {
    if (
      !Array.isArray(shardExitCodes) ||
      shardExitCodes.length !== normalizedJunitFiles.length ||
      !shardExitCodes.every((c) => typeof c === "number" && Number.isInteger(c))
    ) {
      invalidShardExitCodes = true;
    } else {
      shardExitCodesVerified = true;
      failedShardIndices = shardExitCodes
        .map((c, idx) => (c !== 0 ? idx : -1))
        .filter((idx) => idx >= 0);
    }
  } else if (requireShardExitCodes) {
    missingShardExits = true;
  }

  const failedIds = [...failedSet].sort();
  const notRun = [...plannedSet].filter((id) => !seenCounts.has(id)).sort();
  const runTwice = [...seenCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([id]) => id)
    .sort();
  const notSelected = [...seenCounts.keys()].filter((id) => !plannedSet.has(id)).sort();

  let reason = null;
  if (missingShardExits) {
    reason = "missing_shard_exit_codes";
  } else if (invalidShardExitCodes) {
    reason = "invalid_shard_exit_codes";
  } else if (failedShardIndices.length > 0) {
    reason = "nonzero_shard_exit_code";
  } else if (truncatedFiles.length > 0) {
    reason = "truncated_junit_xml";
  } else if (unreadableFiles.length > 0) {
    reason = "unreadable_junit_xml";
  } else if (plannedSet.size === 0 && !allowEmptyPlan) {
    reason = "empty_planned_tests";
  } else if (failedIds.length > 0) {
    reason = "failed_testcases";
  } else if (notRun.length > 0 || runTwice.length > 0 || notSelected.length > 0) {
    reason = "shard_completeness_mismatch";
  }

  const ok = reason === null;

  return {
    ok,
    reason,
    plannedCount: plannedSet.size,
    observedCount: seenCounts.size,
    failedIds,
    notRun,
    runTwice,
    notSelected,
    unreadableFiles,
    truncatedFiles,
    shardExitCodesVerified,
    failedShardIndices,
    observedDurations,
  };
}

export function readTestsListFile(filePath) {
  if (!existsSync(filePath)) {
    throw new Error(`Tests file not found: ${filePath}`);
  }
  const raw = readFileSync(filePath, "utf8").trim();
  if (!raw) return [];
  if (raw.startsWith("[")) {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      throw new Error(`Tests JSON file must be an array of strings: ${filePath}`);
    }
    return parsed.map((v) => String(v).trim()).filter(Boolean);
  }
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

export function computeProofStampKey(params) {
  const {
    treeHash = "",
    gateId = "default",
    canonicalArgv = [],
    parser = "auto",
    minTests = 1,
    hostFingerprint = computeDefaultHostFingerprint(),
    inputDigest = null,
    declaredEnvDigest = null,
    coveragePolicy = null,
  } = params ?? {};
  const normCov = normalizeCoveragePolicy(coveragePolicy);
  const normalizedCoveragePolicy = normCov
    ? {
        metric: normCov.coverageMetric,
        baseline: normCov.baselineCoverage,
        maxDropPp: normCov.maxDropPp,
        freshbrew: normCov.freshbrew,
      }
    : null;
  const payload = JSON.stringify({
    schemaVersion: 2,
    treeHash: String(treeHash),
    gateId: String(gateId || "default"),
    canonicalArgv: Array.isArray(canonicalArgv) ? canonicalArgv.map(String) : [],
    parser: String(parser || "auto"),
    minTests: Number(minTests),
    hostFingerprint: String(hostFingerprint),
    inputDigest: typeof inputDigest === "string" && inputDigest.length > 0 ? inputDigest : null,
    declaredEnvDigest:
      typeof declaredEnvDigest === "string" && declaredEnvDigest.length > 0
        ? declaredEnvDigest
        : null,
    coveragePolicy: normalizedCoveragePolicy,
  });
  return createHash("sha256").update(payload).digest("hex");
}

export function supersedeProofStamp(stampPath, meta = {}) {
  if (typeof stampPath !== "string" || !stampPath.trim()) return null;
  const record = {
    schemaVersion: 2,
    outcome: "fail",
    ok: false,
    failedAt: meta.failedAt ?? new Date().toISOString(),
    proofKey: meta.proofKey ?? null,
    treeHash: meta.treeHash ?? null,
    headSha: meta.headSha ?? null,
    gateId: meta.gateId ?? "default",
    exitCode: typeof meta.exitCode === "number" ? meta.exitCode : 1,
    ...(meta.cmd ? { cmd: meta.cmd } : {}),
    ...(meta.reason ? { reason: meta.reason } : {}),
  };
  writeFileAtomic(stampPath, `${JSON.stringify(record, null, 2)}\n`);
  return stampPath;
}

export function validateProofStamp(stamp, expected) {
  if (!stamp || typeof stamp !== "object" || Array.isArray(stamp)) {
    return { valid: false, reason: "invalid_stamp_format" };
  }
  const {
    treeHash,
    proofKey,
    gateId = "default",
    canonicalArgv = [],
    requestedParser = "auto",
    minTests = 1,
    hostFingerprint = computeDefaultHostFingerprint(),
    nowMs = Date.now(),
    ttlSeconds = null,
  } = expected ?? {};

  if (stamp.schemaVersion !== 2) {
    return { valid: false, reason: "unsupported_stamp_schema" };
  }
  if (stamp.outcome === "fail") {
    return { valid: false, reason: "superseded_by_failure" };
  }
  if (typeof stamp.proofKey !== "string" || stamp.proofKey !== proofKey) {
    return { valid: false, reason: "proof_key_mismatch" };
  }
  if (stamp.treeHash !== treeHash) {
    return { valid: false, reason: "tree_hash_mismatch" };
  }
  if (stamp.gateId !== gateId) {
    return { valid: false, reason: "gate_id_mismatch" };
  }
  if (
    !Array.isArray(stamp.canonicalArgv) ||
    stamp.canonicalArgv.length === 0 ||
    JSON.stringify(stamp.canonicalArgv) !== JSON.stringify(canonicalArgv)
  ) {
    return { valid: false, reason: "argv_mismatch" };
  }
  if (typeof stamp.hostFingerprint !== "string" || stamp.hostFingerprint !== hostFingerprint) {
    return { valid: false, reason: "host_fingerprint_mismatch" };
  }
  if (stamp.ok !== true) {
    return { valid: false, reason: "stamp_not_ok" };
  }
  if (stamp.retried !== false) {
    return { valid: false, reason: "stamp_retried" };
  }
  if (stamp.stochastic !== false) {
    return { valid: false, reason: "stamp_stochastic" };
  }
  if (
    requestedParser === "none" ||
    stamp.requestedParser === "none" ||
    stamp.parser === "none" ||
    typeof stamp.parser !== "string" ||
    !stamp.parser.trim()
  ) {
    return { valid: false, reason: "unstructured_parser_none" };
  }
  if (stamp.requestedParser !== requestedParser) {
    return { valid: false, reason: "parser_mismatch" };
  }
  if (typeof stamp.minTests !== "number" || stamp.minTests !== minTests) {
    return { valid: false, reason: "min_tests_mismatch" };
  }
  const requiredExecuted = Math.max(1, minTests);
  if (
    typeof stamp.executedTests !== "number" ||
    !Number.isInteger(stamp.executedTests) ||
    stamp.executedTests < requiredExecuted
  ) {
    return { valid: false, reason: "executed_tests_below_floor" };
  }
  const passedAtMs = Date.parse(stamp.passedAt);
  if (!Number.isFinite(passedAtMs)) {
    return { valid: false, reason: "invalid_passed_at" };
  }
  const hasCallerTtl = ttlSeconds !== null && ttlSeconds !== undefined;
  const hasStampTtl = stamp.ttlSeconds !== null && stamp.ttlSeconds !== undefined;
  let effectiveTtl;
  if (hasCallerTtl && hasStampTtl) {
    const callerTtl = typeof ttlSeconds === "number" ? ttlSeconds : NaN;
    const recordedTtl = typeof stamp.ttlSeconds === "number" ? stamp.ttlSeconds : NaN;
    effectiveTtl =
      Number.isFinite(callerTtl) && Number.isFinite(recordedTtl)
        ? Math.min(callerTtl, recordedTtl)
        : NaN;
  } else if (hasCallerTtl) {
    effectiveTtl = typeof ttlSeconds === "number" ? ttlSeconds : NaN;
  } else if (hasStampTtl) {
    effectiveTtl = typeof stamp.ttlSeconds === "number" ? stamp.ttlSeconds : NaN;
  } else {
    effectiveTtl = DEFAULT_STAMP_TTL_SEC;
  }
  if (!Number.isFinite(effectiveTtl) || effectiveTtl <= 0) {
    return { valid: false, reason: "invalid_ttl" };
  }
  const ageMs = nowMs - passedAtMs;
  if (!Number.isFinite(ageMs) || ageMs < -60_000 || ageMs > effectiveTtl * 1000) {
    return { valid: false, reason: "stamp_expired" };
  }
  return { valid: true, reason: null };
}

function compileRegexPatternArray(value, fieldLabel, sourceLabel) {
  if (!Array.isArray(value)) {
    throw new Error(
      `Invalid "${fieldLabel}" in ${sourceLabel}: must be an array of non-empty regex strings`,
    );
  }
  const compiled = [];
  for (let i = 0; i < value.length; i += 1) {
    const pattern = value[i];
    if (typeof pattern !== "string" || pattern.trim().length === 0) {
      throw new Error(
        `Invalid "${fieldLabel}[${i}]" in ${sourceLabel}: must be a non-empty string`,
      );
    }
    try {
      compiled.push(new RegExp(pattern));
    } catch (err) {
      throw new Error(
        `Invalid regex in "${fieldLabel}[${i}]" (${JSON.stringify(pattern)}) in ${sourceLabel}: ${err.message}`,
      );
    }
  }
  return compiled;
}

const ALLOWED_GATE_PLAN_KEYS = new Set([
  "baseRef",
  "docsPatterns",
  "globalEscalation",
  "tiers",
]);

export function validateGatePlanConfig(parsed, sourceLabel = ".gate-plan.json") {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Gate plan config must be a JSON object: ${sourceLabel}`);
  }
  for (const key of Object.keys(parsed)) {
    if (!ALLOWED_GATE_PLAN_KEYS.has(key)) {
      throw new Error(
        `Unknown key "${key}" in ${sourceLabel}: allowed top-level keys are baseRef, docsPatterns, globalEscalation, tiers`,
      );
    }
  }
  if (parsed.baseRef !== undefined) {
    if (typeof parsed.baseRef !== "string" || parsed.baseRef.trim().length === 0) {
      throw new Error(`Invalid "baseRef" in ${sourceLabel}: must be a non-empty string`);
    }
    const trimmedBaseRef = parsed.baseRef.trim();
    if (trimmedBaseRef.startsWith("-") || /[\s\0]/.test(trimmedBaseRef)) {
      throw new Error(
        `Invalid "baseRef" in ${sourceLabel} (${JSON.stringify(parsed.baseRef)}): unsafe git ref`,
      );
    }
  }
  const docsPatterns =
    parsed.docsPatterns !== undefined
      ? compileRegexPatternArray(parsed.docsPatterns, "docsPatterns", sourceLabel)
      : null;
  const globalEscalation =
    parsed.globalEscalation !== undefined
      ? compileRegexPatternArray(parsed.globalEscalation, "globalEscalation", sourceLabel)
      : [];
  let tiers = null;
  if (parsed.tiers !== undefined) {
    if (!parsed.tiers || typeof parsed.tiers !== "object" || Array.isArray(parsed.tiers)) {
      throw new Error(
        `Invalid "tiers" in ${sourceLabel}: must be a plain object mapping tier names to regex arrays`,
      );
    }
    const tierEntries = Object.entries(parsed.tiers);
    if (tierEntries.length === 0) {
      throw new Error(
        `Invalid "tiers" in ${sourceLabel}: must define at least one tier`,
      );
    }
    tiers = [];
    for (const [tierName, patterns] of tierEntries) {
      if (tierName.trim().length === 0) {
        throw new Error(
          `Invalid tier name ${JSON.stringify(tierName)} in "tiers" (${sourceLabel}): must be non-empty`,
        );
      }
      tiers.push({
        tierName,
        regexes: compileRegexPatternArray(patterns, `tiers.${tierName}`, sourceLabel),
      });
    }
  }
  return {
    baseRef: parsed.baseRef !== undefined ? parsed.baseRef.trim() : null,
    docsPatterns,
    globalEscalation,
    tiers,
  };
}

function resolvePinnedConfigRelPath(explicitPath) {
  if (explicitPath === null || explicitPath === undefined) {
    return ".gate-plan.json";
  }
  if (typeof explicitPath !== "string" || explicitPath.trim().length === 0) {
    throw new Error("Invalid --config: must be a non-empty path");
  }
  const trimmed = explicitPath.trim();
  if (
    isAbsolute(trimmed) ||
    /^[a-zA-Z]:[\\/]/.test(trimmed) ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\")
  ) {
    throw new Error(
      `--config must be a repo-relative path when combined with --config-ref (got "${explicitPath}")`,
    );
  }
  const posixRelPath = posix.normalize(trimmed.replaceAll("\\", "/")).replace(/^\.\//, "");
  if (
    !posixRelPath ||
    posixRelPath === "." ||
    posixRelPath === ".." ||
    posixRelPath.startsWith("../") ||
    posixRelPath.startsWith("/")
  ) {
    throw new Error(
      `--config must stay within repository root when combined with --config-ref (got "${explicitPath}")`,
    );
  }
  return posixRelPath;
}

function loadGatePlanConfig(repoDir, explicitPath, configRef = null) {
  if (configRef !== null && configRef !== undefined) {
    if (typeof configRef !== "string" || configRef.trim().length === 0) {
      throw new Error("Invalid --config-ref: must be a non-empty git ref");
    }
    const ref = configRef.trim();
    if (ref.startsWith("-") || /[\s:\0]/.test(ref)) {
      throw new Error(`Invalid --config-ref "${configRef}": unsafe git ref`);
    }
    const posixRelPath = resolvePinnedConfigRelPath(explicitPath);
    const refProbe = runGit(repoDir, [
      "rev-parse",
      "--verify",
      "--quiet",
      "--end-of-options",
      `${ref}^{tree}`,
    ]);
    if (refProbe.status !== 0) {
      throw new Error(`Unable to resolve --config-ref "${ref}"`);
    }
    const spec = `${ref}:${posixRelPath}`;
    const showRes = runGit(repoDir, ["show", "--end-of-options", spec]);
    if (showRes.status !== 0) {
      const detail = (showRes.stderr || "").trim();
      throw new Error(
        `Unable to load gate plan config "${spec}" via git show${detail ? `: ${detail}` : ""}`,
      );
    }
    let parsed;
    try {
      parsed = JSON.parse(showRes.stdout);
    } catch (err) {
      throw new Error(`Invalid JSON in ${spec}: ${err.message}`);
    }
    const compiled = validateGatePlanConfig(parsed, spec);
    return { config: parsed, compiled, configUsed: spec };
  }

  if (typeof explicitPath === "string" && explicitPath.trim().length === 0) {
    throw new Error("Invalid --config: must be a non-empty path");
  }
  const target = explicitPath
    ? isAbsolute(explicitPath)
      ? explicitPath
      : resolve(repoDir, explicitPath)
    : resolve(repoDir, ".gate-plan.json");

  if (!existsSync(target)) {
    if (explicitPath) {
      throw new Error(`Config file not found: ${explicitPath}`);
    }
    return { config: null, compiled: null, configUsed: null };
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(target, "utf8"));
  } catch (err) {
    throw new Error(`Invalid JSON in ${target}: ${err.message}`);
  }
  const compiled = validateGatePlanConfig(parsed, target);
  return { config: parsed, compiled, configUsed: target };
}

function assertSafeBaseRef(rawRef, label) {
  if (typeof rawRef !== "string" || rawRef.trim().length === 0) {
    throw new Error(`Invalid ${label}: must be a non-empty git ref`);
  }
  const trimmed = rawRef.trim();
  if (trimmed.startsWith("-") || /[\s\0]/.test(trimmed)) {
    throw new Error(`Invalid ${label} "${rawRef}": unsafe git ref`);
  }
  return trimmed;
}

function detectBaseRef(repoDir, explicitBase, configBase) {
  const candidates = [];
  if (explicitBase !== null && explicitBase !== undefined) {
    candidates.push(assertSafeBaseRef(explicitBase, "--base ref"));
  } else if (configBase !== null && configBase !== undefined) {
    candidates.push(assertSafeBaseRef(configBase, "baseRef"));
  } else {
    candidates.push("origin/main", "main", "origin/master", "master", "HEAD~1");
  }
  for (const ref of candidates) {
    const probe = runGit(repoDir, ["rev-parse", "--verify", "--quiet", "--end-of-options", ref]);
    if (probe.status === 0) {
      return ref;
    }
  }
  if (explicitBase !== null && explicitBase !== undefined) {
    throw new Error(`Unable to resolve --base ref "${explicitBase}"`);
  }
  return null;
}

export function isDocsPath(filePath, docsPatterns = DEFAULT_DOCS_PATTERNS) {
  const norm = normalizeRepoPath(filePath);
  if (!norm) return false;
  const parts = norm.split("/");
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (DOCS_DENY_DIR_SEGMENTS.has(parts[i].toLowerCase())) {
      return false;
    }
  }
  const baseLower = basename(norm).toLowerCase();
  if (DOCS_DENY_BASENAMES.has(baseLower)) {
    return false;
  }
  if (DOCS_DENY_BASENAME_PATTERNS.some((re) => re.test(baseLower))) {
    return false;
  }
  if (DOCS_DENY_PATH_PATTERNS.some((re) => re.test(norm))) {
    return false;
  }
  if (DOCS_DENY_EXT_RE.test(norm)) {
    return false;
  }
  return docsPatterns.some((re) => re.test(norm));
}

export function runPlanMode(opts, runnerOpt = null, planCtx = {}) {
  const repoDir = resolve(opts.repo ?? process.cwd());
  const format = opts.format;
  const requestedParser = planCtx.parser ?? opts.parser ?? "auto";
  const minTests = planCtx.minTests ?? 1;
  const stampTtlSec = planCtx.stampTtlSec ?? null;
  const coveragePolicy =
    planCtx.coveragePolicy !== undefined
      ? normalizeCoveragePolicy(
          planCtx.coveragePolicy
            ? { freshbrew: Boolean(opts.freshbrew), ...planCtx.coveragePolicy }
            : null,
        )
      : normalizeCoveragePolicy(opts);
  const envObj = planCtx.envObj ?? process.env;
  const { compiled, configUsed } = loadGatePlanConfig(
    repoDir,
    opts.config ?? null,
    opts["config-ref"] ?? null,
  );

  const headRes = runGit(repoDir, ["rev-parse", "HEAD"]);
  const treeRes = runGit(repoDir, ["rev-parse", "HEAD^{tree}"]);
  if (headRes.status !== 0 || treeRes.status !== 0) {
    throw new Error(`Not a valid git repository with commits: ${repoDir}`);
  }
  const headSha = headRes.stdout.trim();
  const treeHash = treeRes.stdout.trim();

  const stampDir = opts["stamp-dir"]
    ? isAbsolute(opts["stamp-dir"])
      ? opts["stamp-dir"]
      : resolve(repoDir, opts["stamp-dir"])
    : resolve(repoDir, ".scratch", "harness-gate-stamps");

  const baseRef = detectBaseRef(repoDir, opts.base ?? null, compiled?.baseRef ?? null);
  const changedSet = new Set();
  let diffFailed = false;
  let indeterminateScope = false;

  if (baseRef) {
    const baseCommitProbe = runGit(repoDir, [
      "rev-parse",
      "--verify",
      "--quiet",
      "--end-of-options",
      `${baseRef}^{commit}`,
    ]);
    if (baseCommitProbe.status !== 0) {
      diffFailed = true;
    } else {
      const mbRes = runGit(repoDir, ["merge-base", "--end-of-options", baseRef, "HEAD"]);
      const mergeBaseSha = mbRes.status === 0 ? mbRes.stdout.trim() : "";
      if (!mergeBaseSha) {
        indeterminateScope = true;
      } else {
        const diffRes = runGit(repoDir, [
          "-c",
          "core.quotepath=false",
          "diff",
          "--no-ext-diff",
          "--no-textconv",
          "--name-only",
          "--no-renames",
          "--end-of-options",
          mergeBaseSha,
          "HEAD",
          "--",
        ]);
        if (diffRes.status === 0) {
          for (const line of diffRes.stdout.split(/\r?\n/)) {
            const norm = normalizeRepoPath(line);
            if (norm) changedSet.add(norm);
          }
        } else {
          diffFailed = true;
        }
      }
    }
  }

  const excludedForClean = [stampDir];
  if (typeof opts["log-dir"] === "string" && opts["log-dir"].trim()) {
    excludedForClean.push(
      isAbsolute(opts["log-dir"]) ? opts["log-dir"] : resolve(repoDir, opts["log-dir"]),
    );
  }
  const stateFileForExcludes =
    typeof opts["state-file"] === "string" && opts["state-file"].trim()
      ? resolveStateFilePath(repoDir, opts["state-file"])
      : null;
  if (stateFileForExcludes) {
    excludedForClean.push(stateFileForExcludes, `${stateFileForExcludes}.lock`);
  }
  const cleanTree = inspectGitCleanTree(repoDir, excludedForClean);
  const cleanTreeVerified = cleanTree.ok === true;
  if (!cleanTreeVerified && cleanTree.reason !== "dirty_working_tree") {
    diffFailed = true;
  }
  const dirtyPaths = cleanTree.dirtyPaths;
  const dirty = !cleanTreeVerified;
  for (const norm of dirtyPaths) {
    changedSet.add(norm);
  }

  const changedFiles = [...changedSet].sort();

  const docsPatterns =
    compiled?.docsPatterns && compiled.docsPatterns.length > 0
      ? [...DEFAULT_DOCS_PATTERNS, ...compiled.docsPatterns]
      : DEFAULT_DOCS_PATTERNS;
  const globalEscalationRegexes = compiled?.globalEscalation ?? [];
  const escalationMatches =
    globalEscalationRegexes.length > 0
      ? changedFiles.filter((filePath) => globalEscalationRegexes.some((re) => re.test(filePath)))
      : [];

  const docsOnly =
    !diffFailed &&
    !indeterminateScope &&
    changedFiles.length > 0 &&
    escalationMatches.length === 0 &&
    changedFiles.every((filePath) => isDocsPath(filePath, docsPatterns));

  let selectedTiers = [];
  let escalated = false;
  let escalationReason = null;
  if (compiled?.tiers) {
    const compiledTiers = compiled.tiers;
    const allTierNames = compiledTiers.map((t) => t.tierName);
    if (indeterminateScope) {
      selectedTiers = allTierNames;
      escalated = true;
      escalationReason = "indeterminate_merge_base";
    } else if (diffFailed) {
      selectedTiers = allTierNames;
      escalated = true;
      escalationReason = "git_diff_failed";
    } else if (escalationMatches.length > 0) {
      selectedTiers = allTierNames;
      escalated = true;
      escalationReason = "global_escalation_match";
    } else if (baseRef === null || changedFiles.length === 0) {
      selectedTiers = allTierNames;
      escalated = true;
      escalationReason = "no_base_or_empty_diff";
    } else {
      const matchedTiers = new Set();
      let hasUnmatched = false;
      for (const filePath of changedFiles) {
        let fileMatched = false;
        for (const { tierName, regexes } of compiledTiers) {
          if (regexes.some((re) => re.test(filePath))) {
            matchedTiers.add(tierName);
            fileMatched = true;
          }
        }
        if (!fileMatched && !isDocsPath(filePath, docsPatterns)) {
          hasUnmatched = true;
        }
      }
      if (hasUnmatched) {
        selectedTiers = allTierNames;
        escalated = true;
        escalationReason = "unmatched_changed_file";
      } else {
        selectedTiers = allTierNames.filter((t) => matchedTiers.has(t));
      }
    }
  } else if (indeterminateScope) {
    escalated = true;
    escalationReason = "indeterminate_merge_base";
  } else if (diffFailed) {
    escalated = true;
    escalationReason = "git_diff_failed";
  } else if (escalationMatches.length > 0) {
    escalated = true;
    escalationReason = "global_escalation_match";
  }

  const hostFingerprint = computeDefaultHostFingerprint();
  const gateId =
    typeof opts["step-id"] === "string" && opts["step-id"].trim()
      ? opts["step-id"].trim()
      : "default";
  const hasGateCmd = typeof opts.cmd === "string" && opts.cmd.trim().length > 0;
  const canonicalArgv = hasGateCmd ? resolveCommandArgv(opts.cmd, Boolean(opts.shell)) : [];
  const stepInputs =
    typeof opts["step-inputs"] === "string"
      ? opts["step-inputs"]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  const declaredEnvMap = extractDeclaredEnvMap(opts["declared-env"], envObj);
  const declaredEnvDigest = computeDeclaredEnvDigest(opts["declared-env"], envObj);
  const stateFileIfActive =
    typeof opts["state-file"] === "string" || typeof opts["step-id"] === "string"
      ? resolveStateFilePath(repoDir, opts["state-file"])
      : null;

  let computedDigestInfo = null;
  if (hasGateCmd) {
    computedDigestInfo = computeWorkingTreeDigest({
      repoDir,
      stepId: gateId,
      argv: canonicalArgv,
      hostFingerprint,
      inputPaths: stepInputs,
      declaredEnv: declaredEnvMap,
      excludePaths: resolveDigestExcludePaths(repoDir, opts, stateFileIfActive, stampDir),
    });
  }

  const proofKey = hasGateCmd
    ? computeProofStampKey({
        treeHash,
        gateId,
        canonicalArgv,
        parser: requestedParser,
        minTests,
        hostFingerprint,
        inputDigest: computedDigestInfo?.digest ?? null,
        declaredEnvDigest,
        coveragePolicy,
      })
    : null;
  const stampPath = proofKey
    ? join(stampDir, `${treeHash}-${proofKey.slice(0, 16)}.json`)
    : null;

  const resumeDisabled = Boolean(opts["no-resume"]);
  let resumeHit = false;
  let resumeReason = null;
  if (opts.resume) {
    if (resumeDisabled) {
      resumeReason = "resume_disabled";
    } else if (!cleanTreeVerified) {
      resumeReason = cleanTree.reason || "dirty_working_tree";
    } else if (!hasGateCmd || !proofKey) {
      resumeReason = "missing_gate_cmd";
    } else if (requestedParser === "none") {
      resumeReason = "unstructured_parser_none";
    } else if (!existsSync(stampPath)) {
      resumeReason = "stamp_not_found";
    } else {
      try {
        const parsedStamp = JSON.parse(readFileSync(stampPath, "utf8"));
        const check = validateProofStamp(parsedStamp, {
          treeHash,
          proofKey,
          gateId,
          canonicalArgv,
          requestedParser,
          minTests,
          hostFingerprint,
          ttlSeconds: stampTtlSec,
        });
        resumeHit = check.valid;
        resumeReason = check.reason;
      } catch {
        resumeHit = false;
        resumeReason = "corrupt_stamp_json";
      }
    }
  }

  const payload = {
    ok: true,
    exitCode: 0,
    baseRef,
    headSha,
    treeHash,
    dirty,
    ...(diffFailed ? { diffFailed: true } : {}),
    ...(indeterminateScope ? { indeterminateScope: true } : {}),
    changedFiles,
    docsOnly,
    resumeHit,
    resumeReason,
    proofKey,
    stampPath,
    selectedTiers,
    escalated,
    escalationReason,
    escalationMatches,
    configUsed,
  };

  if (resumeDisabled) {
    payload.resumeDisabled = true;
  }

  if (opts.resume && (typeof opts["state-file"] === "string" || typeof opts["step-id"] === "string")) {
    if (resumeDisabled) {
      payload.stateFile = null;
      payload.stage1Plan = {
        hasFailedTests: false,
        widenToFullSuite: false,
        totalFailedTests: 0,
        minExpectedTests: 0,
        plans: [],
      };
      if (typeof opts["step-id"] === "string" && opts["step-id"].trim()) {
        payload.stepReuse = {
          stepId: opts["step-id"].trim(),
          reusable: false,
          reason: "resume_disabled",
          inputDigest: null,
          failOpen: true,
          cachedRecord: null,
        };
      }
    } else {
      const stateFile = stateFileIfActive ?? resolveStateFilePath(repoDir, opts["state-file"]);
      const state = loadGateState(stateFile, hostFingerprint);
      payload.stateFile = stateFile;
      payload.stage1Plan = buildStage1Plan({
        failedTests: state.failedTests,
        runner: runnerOpt,
        vitestVersion: opts["vitest-version"] ?? null,
        vitestCachePresent: Boolean(opts["vitest-cache"]),
        playwrightLastFailedFile: opts["last-failed-file"] ?? null,
        playwrightProject: opts["playwright-project"] ?? null,
        pytestLastFailedFile: opts["pytest-last-failed-file"] ?? null,
        repoDir,
      });
      if (typeof opts["step-id"] === "string" && opts["step-id"].trim()) {
        const stepId = opts["step-id"].trim();
        const existingRecord = state.steps[stepId] ?? null;
        if (!hasGateCmd) {
          payload.stepReuse = {
            stepId,
            reusable: false,
            reason: "missing_gate_cmd",
            inputDigest: null,
            failOpen: true,
            cachedRecord: existingRecord,
          };
        } else {
          const digestInfo =
            computedDigestInfo ??
            computeWorkingTreeDigest({
              repoDir,
              stepId,
              argv: canonicalArgv,
              hostFingerprint,
              inputPaths: stepInputs,
              declaredEnv: declaredEnvMap,
              excludePaths: resolveDigestExcludePaths(repoDir, opts, stateFile, stampDir),
            });
          const reuseCheck = evaluateStepReuse(existingRecord, {
            inputDigest: digestInfo.digest,
            hostFingerprint,
            requestedParser,
            minTests,
            ttlSeconds: stampTtlSec,
            coveragePolicy,
          });
          payload.stepReuse = {
            stepId,
            reusable: reuseCheck.reusable,
            reason: reuseCheck.reason,
            inputDigest: digestInfo.digest,
            failOpen: digestInfo.failOpen,
            cachedRecord: existingRecord,
          };
        }
      }
    }
  }

  if (format === "json") {
    return flushAndExit(`${JSON.stringify(payload, null, 2)}\n`, 0);
  }
  const cliName = planCtx.cliName ?? "harness-gate";
  const tiersSummary = `selectedTiers=[${selectedTiers.join(",")}] escalated=${escalated}${
    escalated && escalationReason ? ` escalationReason=${escalationReason}` : ""
  }`;
  return flushAndExit(
    [
      `${cliName} --plan: base=${baseRef ?? "none"} tree=${treeHash} dirty=${dirty}`,
      `  changedFiles=${changedFiles.length} docsOnly=${docsOnly} resumeHit=${resumeHit}`,
      `  ${tiersSummary}`,
      `  stampPath=${stampPath ?? "none"}`,
    ].join("\n") + "\n",
    0,
  );
}

export async function persistGateStepState(params) {
  const {
    repoDir,
    opts,
    logFile,
    runnerOpt,
    baseResult,
    runStartedAt,
    stampTtlSec: explicitTtlParam = null,
    envObj = process.env,
    junitFresh = true,
    precomputedDigestInfo = null,
  } = params;
  const hostFingerprint = computeDefaultHostFingerprint();
  const stateFile = resolveStateFilePath(repoDir, opts["state-file"]);
  const stepId =
    typeof opts["step-id"] === "string" && opts["step-id"].trim()
      ? opts["step-id"].trim()
      : "default";
  const inputPaths =
    typeof opts["step-inputs"] === "string"
      ? opts["step-inputs"]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  const argv = resolveCommandArgv(opts.cmd, Boolean(opts.shell));
  const declaredEnvMap = extractDeclaredEnvMap(opts["declared-env"], envObj);
  const digestInfo =
    precomputedDigestInfo ??
    computeWorkingTreeDigest({
      repoDir,
      stepId,
      argv,
      hostFingerprint,
      inputPaths,
      declaredEnv: declaredEnvMap,
      excludePaths: resolveDigestExcludePaths(repoDir, opts, stateFile, logFile),
    });

  let effectiveStampTtl = explicitTtlParam;
  if (effectiveStampTtl === null && typeof opts["stamp-ttl-sec"] === "string") {
    const parsedTtl = parseStrictNumber(opts["stamp-ttl-sec"], { integer: true, min: 1 });
    if (parsedTtl !== null) {
      effectiveStampTtl = parsedTtl;
    }
  }

  const treeRes = runGit(repoDir, ["rev-parse", "HEAD^{tree}"]);
  const treeOid = treeRes.status === 0 ? treeRes.stdout.trim() : null;
  const stepFailedEntries = [];
  let parsedFreshJunit = false;
  if (!baseResult.ok && junitFresh !== false && typeof opts["junit-file"] === "string") {
    const junitPath = isAbsolute(opts["junit-file"])
      ? opts["junit-file"]
      : resolve(repoDir, opts["junit-file"]);
    if (existsSync(junitPath)) {
      try {
        const cases = parseJunitXml(readFileSync(junitPath, "utf8"));
        parsedFreshJunit = true;
        const runnerName =
          runnerOpt ||
          (baseResult.parser && baseResult.parser !== "auto" && baseResult.parser !== "none"
            ? baseResult.parser
            : "vitest");
        for (const tc of cases) {
          if (tc.status === "fail" || tc.status === "error") {
            stepFailedEntries.push({
              stepId,
              runner: runnerName,
              testId: tc.id,
              file: tc.file ?? (looksLikeTestFilePath(tc.classname) ? tc.classname : null),
              classname: tc.classname || null,
              name: tc.name,
              errorHash: tc.errorHash,
            });
          }
        }
      } catch {
        // Unreadable JUnit does not crash state persistence; keep parsedFreshJunit = false
      }
    }
  }

  const effectiveCoveragePolicy =
    params.coveragePolicy !== undefined
      ? normalizeCoveragePolicy(params.coveragePolicy)
      : normalizeCoveragePolicy(opts);

  await withGateStateLock(stateFile, (lockCtx) => {
    const state = loadGateState(stateFile, hostFingerprint);
    const nowIso = new Date().toISOString();
    state.hostFingerprint = hostFingerprint;
    state.lastTreeOid = treeOid;
    state.updatedAt = nowIso;
    state.steps[stepId] = {
      inputDigest: digestInfo.digest,
      status: baseResult.ok ? "pass" : "fail",
      exitCode: baseResult.exitCode,
      durationMs: Math.max(0, Date.now() - runStartedAt),
      retried: Boolean(opts.retried) || Boolean(baseResult.retried),
      stochastic: Boolean(opts.stochastic),
      requestedParser: typeof opts.parser === "string" ? opts.parser : "auto",
      parser: baseResult.parser ?? null,
      minTests: Number.isInteger(baseResult.minTests) ? baseResult.minTests : 1,
      executedTests:
        typeof baseResult.executedTests === "number" && Number.isInteger(baseResult.executedTests)
          ? baseResult.executedTests
          : null,
      cachedAt: nowIso,
      ttlSeconds: effectiveStampTtl ?? state.ttlSeconds ?? DEFAULT_STAMP_TTL_SEC,
      hostFingerprint,
      coveragePolicy: effectiveCoveragePolicy,
    };
    if (baseResult.ok) {
      state.failedTests = state.failedTests.filter((t) => t && t.stepId !== stepId);
    } else if (parsedFreshJunit) {
      const remainingFailed = state.failedTests.filter((t) => t && t.stepId !== stepId);
      state.failedTests = [...remainingFailed, ...stepFailedEntries];
    }
    lockCtx.writeAtomicFenced(stateFile, `${JSON.stringify(state, null, 2)}\n`);
  });

  return { stateFile, stepInputDigest: digestInfo.digest };
}

// ============================================================================
// CLI Mode Handlers (shared between gate-resume.mjs and harness-gate.mjs)
// ============================================================================

export function handleShardPlanMode(opts, ctx) {
  const { repoDir, format, cliName = "gate-resume" } = ctx;
  const shardsCount = parseStrictNumber(opts.shards, { integer: true, min: 1 });
  if (shardsCount === null) {
    process.stderr.write("Usage error: --shards must be a positive integer\n");
    process.exit(2);
  }
  const bootSec = parseStrictNumber(opts["boot-sec"], { min: 0 });
  if (bootSec === null) {
    process.stderr.write("Usage error: --boot-sec must be a finite number >= 0\n");
    process.exit(2);
  }
  if (typeof opts["tests-file"] !== "string" || !opts["tests-file"].trim()) {
    process.stderr.write("Usage error: --shard-plan / --lpt-plan requires --tests-file <path>\n");
    process.exit(2);
  }
  const testsFile = isAbsolute(opts["tests-file"])
    ? opts["tests-file"]
    : resolve(repoDir, opts["tests-file"]);
  let tests;
  let durations = {};
  try {
    tests = readTestsListFile(testsFile);
    if (typeof opts["durations-file"] === "string" && opts["durations-file"].trim()) {
      const durFile = isAbsolute(opts["durations-file"])
        ? opts["durations-file"]
        : resolve(repoDir, opts["durations-file"]);
      if (existsSync(durFile)) {
        durations = JSON.parse(readFileSync(durFile, "utf8"));
      }
    }
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exit(2);
  }
  const plan = computeLptShards({ tests, durations, shards: shardsCount, bootSec });
  const payload = { ok: true, exitCode: 0, ...plan };
  if (format === "json") {
    return flushAndExit(`${JSON.stringify(payload, null, 2)}\n`, 0);
  }
  return flushAndExit(
    `${cliName} --shard-plan: requested=${plan.requestedShards} effective=${plan.effectiveShards} breakEvenMet=${plan.breakEvenMet} makespan=${plan.makespan}s\n`,
    0,
  );
}

export function handleUpdateDurationsMode(opts, ctx) {
  const { repoDir, format, cliName = "gate-resume" } = ctx;
  if (typeof opts["durations-file"] !== "string" || !opts["durations-file"].trim()) {
    process.stderr.write("Usage error: --update-durations requires --durations-file <path>\n");
    process.exit(2);
  }
  const durFile = isAbsolute(opts["durations-file"])
    ? opts["durations-file"]
    : resolve(repoDir, opts["durations-file"]);
  const runExitCode = parseStrictNumber(opts["run-exit-code"], { integer: true });
  if (runExitCode === null) {
    process.stderr.write("Usage error: --run-exit-code must be an integer\n");
    process.exit(2);
  }
  const junitFiles = [];
  if (typeof opts["shard-junits"] === "string") {
    for (const rawP of opts["shard-junits"].split(",")) {
      const p = rawP.trim();
      if (p) junitFiles.push(isAbsolute(p) ? p : resolve(repoDir, p));
    }
  }
  if (typeof opts["junit-file"] === "string" && opts["junit-file"].trim()) {
    const p = opts["junit-file"].trim();
    junitFiles.push(isAbsolute(p) ? p : resolve(repoDir, p));
  }
  if (junitFiles.length === 0) {
    process.stderr.write(
      "Usage error: --update-durations requires --shard-junits <csv> or --junit-file <path>\n",
    );
    process.exit(2);
  }

  let existing = {};
  if (existsSync(durFile)) {
    try {
      existing = JSON.parse(readFileSync(durFile, "utf8"));
    } catch (err) {
      process.stderr.write(`Error: invalid durations JSON in ${durFile}: ${err.message}\n`);
      process.exit(2);
    }
  }

  let activeTests = null;
  if (typeof opts["tests-file"] === "string" && opts["tests-file"].trim()) {
    const testsFile = isAbsolute(opts["tests-file"])
      ? opts["tests-file"]
      : resolve(repoDir, opts["tests-file"]);
    try {
      activeTests = readTestsListFile(testsFile);
    } catch (err) {
      process.stderr.write(`Error: ${err.message}\n`);
      process.exit(2);
    }
  }

  const observed = {};
  const failedIdsSet = new Set();
  const unreadableFiles = [];
  for (const jf of junitFiles) {
    if (!existsSync(jf)) {
      unreadableFiles.push(jf);
      continue;
    }
    try {
      const cases = parseJunitXml(readFileSync(jf, "utf8"));
      for (const tc of cases) {
        if (tc.status === "skipped") continue;
        if (tc.status === "fail" || tc.status === "error") {
          failedIdsSet.add(tc.id);
        }
        if (tc.timeSec !== null) {
          observed[tc.id] = tc.timeSec;
        }
      }
    } catch {
      unreadableFiles.push(jf);
    }
  }
  if (unreadableFiles.length > 0) {
    const payload = { ok: false, exitCode: 1, unreadableFiles };
    if (format === "json") {
      return flushAndExit(`${JSON.stringify(payload, null, 2)}\n`, 1);
    }
    return flushAndExit(
      `${cliName} --update-durations: FAIL unreadable JUnit files: ${unreadableFiles.join(", ")}\n`,
      1,
    );
  }

  const failedIds = [...failedIdsSet].sort();
  const isFullRun = Boolean(opts["full-run"]);
  const updated = updateDurationEwma({
    existing,
    observed,
    activeTests: isFullRun ? activeTests : null,
    exitCode: runExitCode,
    failedTestCount: failedIds.length,
    stalled: Boolean(opts.stalled),
    criticalPressure: Boolean(opts["critical-pressure"]),
    fullRun: isFullRun,
    partialRun: !isFullRun,
  });
  if (updated.updated) {
    writeFileAtomic(
      durFile,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          updatedAt: new Date().toISOString(),
          durations: updated.durations,
          missedFullRuns: updated.missedFullRuns,
        },
        null,
        2,
      )}\n`,
    );
  }
  const payload = {
    ok: true,
    exitCode: 0,
    durationsFile: durFile,
    ...(failedIds.length > 0 ? { failedIds } : {}),
    ...updated,
  };
  if (format === "json") {
    return flushAndExit(`${JSON.stringify(payload, null, 2)}\n`, 0);
  }
  return flushAndExit(
    `${cliName} --update-durations: updated=${updated.updated} pruned=${updated.prunedKeys.length} file=${durFile}\n`,
    0,
  );
}

export function handleShardJunitsMode(opts, ctx) {
  const { repoDir, format, cliName = "gate-resume" } = ctx;
  if (typeof opts["tests-file"] !== "string" || !opts["tests-file"].trim()) {
    process.stderr.write("Usage error: --shard-junits verification requires --tests-file <path>\n");
    process.exit(2);
  }
  const testsFile = isAbsolute(opts["tests-file"])
    ? opts["tests-file"]
    : resolve(repoDir, opts["tests-file"]);
  let plannedTests;
  try {
    plannedTests = readTestsListFile(testsFile);
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exit(2);
  }
  const junitFiles = opts["shard-junits"]
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => (isAbsolute(p) ? p : resolve(repoDir, p)));

  let shardExitCodes = null;
  if (typeof opts["shard-exit-codes"] === "string") {
    const rawParts = opts["shard-exit-codes"]
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (rawParts.length !== junitFiles.length) {
      process.stderr.write(
        `Usage error: --shard-exit-codes count (${rawParts.length}) must match --shard-junits count (${junitFiles.length})\n`,
      );
      process.exit(2);
    }
    shardExitCodes = [];
    for (const part of rawParts) {
      const code = parseStrictNumber(part, { integer: true });
      if (code === null) {
        process.stderr.write(`Usage error: invalid integer in --shard-exit-codes: "${part}"\n`);
        process.exit(2);
      }
      shardExitCodes.push(code);
    }
  }

  const check = verifyShardCompleteness({
    plannedTests,
    junitFiles,
    shardExitCodes,
    requireShardExitCodes: !opts["allow-missing-shard-exits"],
  });
  const exitCode = check.ok ? 0 : 1;
  const payload = { ...check, exitCode };
  if (format === "json") {
    return flushAndExit(`${JSON.stringify(payload, null, 2)}\n`, exitCode);
  }
  return flushAndExit(
    `${cliName} --shard-junits: ${check.ok ? "PASS" : "FAIL"} planned=${check.plannedCount} observed=${check.observedCount} failed=${check.failedIds.length} notRun=${check.notRun.length} runTwice=${check.runTwice.length} notSelected=${check.notSelected.length} unreadable=${check.unreadableFiles.length} truncated=${check.truncatedFiles.length} shardExitsVerified=${check.shardExitCodesVerified}\n`,
    exitCode,
  );
}

export function handleResumePlanMode(opts, ctx) {
  const {
    repoDir,
    runnerOpt,
    regime = null,
    parser: ctxParser = null,
    minTests: ctxMinTests = null,
    stampTtlSec = null,
    coveragePolicy: ctxCoveragePolicy,
    envObj = process.env,
    format,
    cliName = "gate-resume",
  } = ctx;
  const requestedParser = ctxParser ?? opts.parser ?? "auto";
  const minTests =
    ctxMinTests !== null && ctxMinTests !== undefined
      ? ctxMinTests
      : parseStrictNumber(opts["min-tests"] ?? "1", { integer: true, min: 0 });
  if (!VALID_PARSERS.has(requestedParser)) {
    process.stderr.write(`Usage error: invalid --parser "${requestedParser}"\n`);
    process.exit(2);
  }
  if (minTests === null) {
    process.stderr.write("Usage error: --min-tests must be a non-negative integer\n");
    process.exit(2);
  }
  let effectiveTtl = stampTtlSec;
  if (effectiveTtl === null && typeof opts["stamp-ttl-sec"] === "string") {
    effectiveTtl = parseStrictNumber(opts["stamp-ttl-sec"], { integer: true, min: 1 });
    if (effectiveTtl === null) {
      process.stderr.write("Usage error: --stamp-ttl-sec must be a positive integer\n");
      process.exit(2);
    }
  }
  let coveragePolicy = null;
  if (ctxCoveragePolicy !== undefined) {
    coveragePolicy = normalizeCoveragePolicy(ctxCoveragePolicy);
  } else {
    const covCheck = validateCliCoverageOptions(opts);
    if (!covCheck.ok) {
      process.stderr.write(`${covCheck.error}\n`);
      process.exit(2);
    }
    coveragePolicy = covCheck.coveragePolicy;
  }
  const resumeDisabled = Boolean(opts["no-resume"]);
  const hostFingerprint = computeDefaultHostFingerprint();
  if (resumeDisabled) {
    const stepId =
      typeof opts["step-id"] === "string" && opts["step-id"].trim()
        ? opts["step-id"].trim()
        : null;
    const noResumePayload = {
      ok: true,
      exitCode: 0,
      resumeDisabled: true,
      stateFile: null,
      hostFingerprint,
      ...(regime !== null ? { regime } : {}),
      stage1Plan: {
        hasFailedTests: false,
        widenToFullSuite: false,
        totalFailedTests: 0,
        minExpectedTests: 0,
        plans: [],
      },
      stepReuse: stepId
        ? {
            stepId,
            reusable: false,
            reason: "resume_disabled",
            inputDigest: null,
            failOpen: true,
            cachedRecord: null,
          }
        : null,
    };
    if (format === "json") {
      return flushAndExit(`${JSON.stringify(noResumePayload, null, 2)}\n`, 0);
    }
    return flushAndExit(`${cliName} --resume-plan: resume disabled via --no-resume\n`, 0);
  }
  const stateFile = resolveStateFilePath(repoDir, opts["state-file"]);
  const state = loadGateState(stateFile, hostFingerprint);
  const stage1Plan = buildStage1Plan({
    failedTests: state.failedTests,
    runner: runnerOpt,
    vitestVersion: opts["vitest-version"] ?? null,
    vitestCachePresent: Boolean(opts["vitest-cache"]),
    playwrightLastFailedFile: opts["last-failed-file"] ?? null,
    playwrightProject: opts["playwright-project"] ?? null,
    pytestLastFailedFile: opts["pytest-last-failed-file"] ?? null,
    repoDir,
  });
  let stepReuse = null;
  if (typeof opts["step-id"] === "string" && opts["step-id"].trim()) {
    const stepId = opts["step-id"].trim();
    const existingRecord = state.steps[stepId] ?? null;
    const hasGateCmd = typeof opts.cmd === "string" && opts.cmd.trim().length > 0;
    if (!hasGateCmd) {
      stepReuse = {
        stepId,
        reusable: false,
        reason: "missing_gate_cmd",
        inputDigest: null,
        failOpen: true,
        cachedRecord: existingRecord,
      };
    } else {
      const inputPaths =
        typeof opts["step-inputs"] === "string"
          ? opts["step-inputs"]
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
      let argv;
      try {
        argv = resolveCommandArgv(opts.cmd, Boolean(opts.shell));
      } catch (err) {
        process.stderr.write(`Usage error: ${err.message}\n`);
        process.exit(2);
      }
      const declaredEnvMap = extractDeclaredEnvMap(opts["declared-env"], envObj);
      const digestInfo = computeWorkingTreeDigest({
        repoDir,
        stepId,
        argv,
        hostFingerprint,
        inputPaths,
        declaredEnv: declaredEnvMap,
        excludePaths: resolveDigestExcludePaths(repoDir, opts, stateFile),
      });
      const reuseCheck = evaluateStepReuse(existingRecord, {
        inputDigest: digestInfo.digest,
        hostFingerprint,
        requestedParser,
        minTests,
        ttlSeconds: effectiveTtl,
        coveragePolicy,
      });
      stepReuse = {
        stepId,
        reusable: reuseCheck.reusable,
        reason: reuseCheck.reason,
        inputDigest: digestInfo.digest,
        failOpen: digestInfo.failOpen,
        cachedRecord: existingRecord,
      };
    }
  }
  const payload = {
    ok: true,
    exitCode: 0,
    stateFile,
    hostFingerprint,
    ...(regime !== null ? { regime } : {}),
    stage1Plan,
    stepReuse,
  };
  if (format === "json") {
    return flushAndExit(`${JSON.stringify(payload, null, 2)}\n`, 0);
  }
  return flushAndExit(
    `${cliName} --resume-plan: stateFile=${stateFile} failedTests=${stage1Plan.totalFailedTests} plans=${stage1Plan.plans.length}\n`,
    0,
  );
}

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      strict: true,
      allowPositionals: false,
      options: {
        plan: { type: "boolean", default: false },
        base: { type: "string" },
        config: { type: "string" },
        "config-ref": { type: "string" },
        resume: { type: "boolean", default: false },
        "no-resume": { type: "boolean", default: false },
        "resume-plan": { type: "boolean", default: false },
        "lpt-plan": { type: "boolean", default: false },
        "shard-plan": { type: "boolean", default: false },
        "update-durations": { type: "boolean", default: false },
        repo: { type: "string" },
        "state-file": { type: "string" },
        "step-id": { type: "string" },
        "step-inputs": { type: "string" },
        "declared-env": { type: "string" },
        "stamp-ttl-sec": { type: "string" },
        cmd: { type: "string" },
        shell: { type: "boolean", default: false },
        parser: { type: "string", default: "auto" },
        "min-tests": { type: "string", default: "1" },
        "baseline-coverage": { type: "string" },
        "coverage-metric": { type: "string", default: "line" },
        "max-drop-pp": { type: "string" },
        freshbrew: { type: "boolean", default: false },
        runner: { type: "string" },
        "vitest-version": { type: "string" },
        "vitest-cache": { type: "boolean", default: false },
        "last-failed-file": { type: "string" },
        "playwright-project": { type: "string" },
        "pytest-last-failed-file": { type: "string" },
        regime: { type: "string" },
        "max-failures": { type: "string", default: "15" },
        "max-failed-pkgs": { type: "string", default: "3" },
        "failed-count": { type: "string", default: "0" },
        "failed-packages": { type: "string", default: "0" },
        shards: { type: "string", default: "1" },
        "durations-file": { type: "string" },
        "tests-file": { type: "string" },
        "boot-sec": { type: "string", default: "0" },
        "shard-junits": { type: "string" },
        "shard-exit-codes": { type: "string" },
        "allow-missing-shard-exits": { type: "boolean", default: false },
        "junit-file": { type: "string" },
        "full-run": { type: "boolean", default: false },
        stalled: { type: "boolean", default: false },
        "critical-pressure": { type: "boolean", default: false },
        "run-exit-code": { type: "string", default: "0" },
        "log-dir": { type: "string" },
        "stamp-dir": { type: "string" },
        format: { type: "string", default: "json" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    process.stderr.write(`Usage error: ${err.message}\n`);
    process.exit(2);
  }

  const opts = parsed.values;
  if (opts.help) {
    return flushAndExit(HELP_TEXT, 0);
  }

  const format = opts.format;
  if (format !== "json" && format !== "text") {
    process.stderr.write(`Usage error: --format must be "json" or "text" (got "${format}")\n`);
    process.exit(2);
  }

  const repoDir = resolve(opts.repo ?? process.cwd());
  if (typeof opts.repo === "string") {
    if (!opts.repo.trim()) {
      process.stderr.write("Usage error: --repo must not be empty\n");
      process.exit(2);
    }
    let repoStat;
    try {
      repoStat = statSync(repoDir);
    } catch {
      process.stderr.write(`Usage error: --repo directory does not exist: "${opts.repo}"\n`);
      process.exit(2);
    }
    if (!repoStat.isDirectory()) {
      process.stderr.write(`Usage error: --repo is not a directory: "${opts.repo}"\n`);
      process.exit(2);
    }
  }

  let regime = null;
  if (typeof opts.regime === "string") {
    if (!VALID_REGIMES.has(opts.regime)) {
      process.stderr.write(
        `Usage error: invalid --regime "${opts.regime}" (expected preflight, local, or ci)\n`,
      );
      process.exit(2);
    }
    regime = opts.regime;
  }

  let runnerOpt = null;
  if (typeof opts.runner === "string") {
    const normalizedRunner = opts.runner.trim().toLowerCase();
    if (!VALID_STAGE1_RUNNERS.has(normalizedRunner)) {
      process.stderr.write(
        `Usage error: invalid --runner "${opts.runner}" (expected: ${[...VALID_STAGE1_RUNNERS].join(", ")})\n`,
      );
      process.exit(2);
    }
    runnerOpt = normalizedRunner === "auto" ? null : normalizedRunner;
  }

  const maxFailures = parseStrictNumber(opts["max-failures"], { integer: true, min: 0 });
  if (maxFailures === null) {
    process.stderr.write("Usage error: --max-failures must be a non-negative integer\n");
    process.exit(2);
  }

  const maxFailedPkgs = parseStrictNumber(opts["max-failed-pkgs"], { integer: true, min: 1 });
  if (maxFailedPkgs === null) {
    process.stderr.write("Usage error: --max-failed-pkgs must be a positive integer\n");
    process.exit(2);
  }

  if (!VALID_PARSERS.has(opts.parser)) {
    process.stderr.write(`Usage error: invalid --parser "${opts.parser}"\n`);
    process.exit(2);
  }
  const minTests = parseStrictNumber(opts["min-tests"], { integer: true, min: 0 });
  if (minTests === null) {
    process.stderr.write("Usage error: --min-tests must be a non-negative integer\n");
    process.exit(2);
  }

  const covCheck = validateCliCoverageOptions(opts);
  if (!covCheck.ok) {
    process.stderr.write(`${covCheck.error}\n`);
    process.exit(2);
  }
  const coveragePolicy = covCheck.coveragePolicy;

  const ctx = {
    repoDir,
    runnerOpt,
    regime,
    parser: opts.parser,
    minTests,
    coveragePolicy,
    format,
    cliName: "gate-resume",
  };

  if (opts["lpt-plan"] || opts["shard-plan"]) {
    handleShardPlanMode(opts, ctx);
    return;
  }
  if (opts["update-durations"]) {
    handleUpdateDurationsMode(opts, ctx);
    return;
  }
  if (typeof opts["shard-junits"] === "string") {
    handleShardJunitsMode(opts, ctx);
    return;
  }
  if (opts.plan) {
    let planStampTtlSec = null;
    if (typeof opts["stamp-ttl-sec"] === "string") {
      planStampTtlSec = parseStrictNumber(opts["stamp-ttl-sec"], { integer: true, min: 1 });
      if (planStampTtlSec === null) {
        process.stderr.write("Usage error: --stamp-ttl-sec must be a positive integer\n");
        process.exit(2);
      }
    }
    try {
      runPlanMode(opts, runnerOpt, {
        parser: opts.parser,
        minTests,
        stampTtlSec: planStampTtlSec,
        coveragePolicy,
        cliName: "gate-resume",
      });
    } catch (err) {
      process.stderr.write(`Error: ${err.message}\n`);
      process.exit(2);
    }
    return;
  }
  if (opts["resume-plan"]) {
    handleResumePlanMode(opts, ctx);
    return;
  }
  if (regime !== null) {
    const failedCount = parseStrictNumber(opts["failed-count"], { integer: true, min: 0 });
    const failedPackages = parseStrictNumber(opts["failed-packages"], { integer: true, min: 0 });
    const runExitCode = parseStrictNumber(opts["run-exit-code"], { integer: true });
    if (failedCount === null || failedPackages === null || runExitCode === null) {
      process.stderr.write(
        "Usage error: --failed-count, --failed-packages, and --run-exit-code must be valid integers\n",
      );
      process.exit(2);
    }
    const decision = evaluateFailFast({
      regime,
      failedCount,
      failedPackages,
      exitCode: runExitCode,
      maxFailures,
      maxFailedPkgs,
    });
    const payload = { ok: !decision.halt, exitCode: 0, regime, ...decision };
    if (format === "json") {
      return flushAndExit(`${JSON.stringify(payload, null, 2)}\n`, 0);
    }
    return flushAndExit(
      `gate-resume --regime ${regime}: halt=${decision.halt} reason=${decision.reason ?? "none"} preserveGreenRecords=${decision.preserveGreenRecords}\n`,
      0,
    );
  }

  process.stderr.write(
    "Usage error: specify --plan, --resume-plan, --lpt-plan, --shard-plan, --update-durations, --shard-junits, or --regime (or --help)\n",
  );
  process.exit(2);
}

if (isMainModule(import.meta.url, process.argv[1])) {
  main();
}

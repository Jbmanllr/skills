#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

const HELP_TEXT = `Usage: node <skill-dir>/scripts/floor-guard.mjs [options]

Two-tier test floor guard:
  Tier 1 (Structured Test-ID Diff): detects dropped test IDs (BaseIDs \\ HeadIDs)
    across JUnit XML, CTRF JSON, and go test -json reports.
  Tier 2 (Comment/String-Aware Lexer): detects newly added test skips and type
    suppressions without false positives in comments, strings, or SwiftUI modifiers.

Options:
  --repo <dir>                    Repository directory (default: cwd)
  --base <ref>                    Git base ref for diff scanning (git diff -U0 <base>...HEAD)
  --working-tree                  Also scan staged, unstaged, and untracked working-tree additions
  --files <csv>                   Comma-separated file paths to scan directly
  --base-report <path>            Baseline structured test report (Tier 1)
  --head-report <path>            Head structured test report (Tier 1)
  --report-format <fmt>           auto | junit | ctrf | go-json (default: auto)
  --quarantine-file <path>        Structured JSON quarantine allowlist ([{ id, ticket, owner, expires }])
  --allow-new-skips <n>           Maximum allowed new skip findings (default: 0)
  --quality-change-trailer        Allow dropped test IDs when git commit has Quality-change:
  --format <fmt>                  json | text (default: json)
  -h, --help                      Show this help and exit 0

Exit codes:
  0  Pass (no unjustified dropped test IDs and skips within threshold)
  1  Regression (dropped test IDs or new skip/suppression findings over threshold)
  2  Usage error, missing file, git ref error, or report parse failure
`;

const GIT_ENV_KEYS_TO_STRIP = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NO_REPLACE_OBJECTS",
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

const EXTENSION_LANGUAGE = new Map([
  [".js", "js"],
  [".mjs", "js"],
  [".cjs", "js"],
  [".jsx", "js"],
  [".ts", "js"],
  [".mts", "js"],
  [".cts", "js"],
  [".tsx", "js"],
  [".py", "py"],
  [".pyi", "py"],
  [".rs", "rs"],
  [".swift", "swift"],
  [".go", "go"],
  [".c", "cpp"],
  [".cc", "cpp"],
  [".cpp", "cpp"],
  [".cxx", "cpp"],
  [".h", "cpp"],
  [".hpp", "cpp"],
]);

function sanitizedEnv() {
  const env = { ...process.env };
  for (const key of GIT_ENV_KEYS_TO_STRIP) {
    delete env[key];
  }
  for (const key of Object.keys(env)) {
    if (key.startsWith("GIT_CONFIG_KEY_") || key.startsWith("GIT_CONFIG_VALUE_")) {
      delete env[key];
    }
  }
  return env;
}

function validateBaseRefSyntax(baseRef) {
  if (typeof baseRef !== "string" || baseRef.length === 0) {
    throw new Error("Invalid --base ref: must be a non-empty git ref");
  }
  if (baseRef.startsWith("-") || /[\s\0]/.test(baseRef)) {
    throw new Error(`Invalid --base ref "${baseRef}": must not start with "-" or contain whitespace/NUL`);
  }
}

function verifyBaseCommitRef(repoDir, baseRef) {
  validateBaseRefSyntax(baseRef);
  const probe = runGit(repoDir, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${baseRef}^{commit}`,
  ]);
  if (probe.status !== 0) {
    throw new Error(`Unable to resolve --base ref "${baseRef}" as a valid git commit`);
  }
  return probe.stdout.trim();
}

function resolveMergeBaseCommit(repoDir, baseRef) {
  verifyBaseCommitRef(repoDir, baseRef);
  const mbRes = runGit(repoDir, ["merge-base", "--end-of-options", baseRef, "HEAD"]);
  const mergeBaseSha = mbRes.status === 0 ? mbRes.stdout.trim() : "";
  if (!mergeBaseSha) {
    throw new Error(
      `Unable to determine common ancestor (merge-base) between --base "${baseRef}" and HEAD (shallow clone or unrelated histories)`,
    );
  }
  return mergeBaseSha;
}

function runGit(repoDir, args) {
  return spawnSync("git", ["-c", "core.fsmonitor=false", ...args], {
    cwd: repoDir,
    encoding: "utf8",
    env: sanitizedEnv(),
    maxBuffer: 32 * 1024 * 1024,
  });
}

function decodeXmlEntities(text) {
  return String(text).replace(/&(?:quot|apos|lt|gt|amp|#x[0-9a-fA-F]+|#[0-9]+);/g, (entity) => {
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

function detectReportFormat(rawText) {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error("Report file is empty");
  }
  if (trimmed.startsWith("<")) {
    return "junit";
  }
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        if (parsed.results && Array.isArray(parsed.results.tests)) {
          return "ctrf";
        }
        if (typeof parsed.Action === "string") {
          return "go-json";
        }
      }
    } catch {
      // Could be NDJSON (go test -json)
      const firstLine = trimmed.split(/\r?\n/, 1)[0] ?? "";
      try {
        const firstObj = JSON.parse(firstLine);
        if (firstObj && typeof firstObj === "object" && typeof firstObj.Action === "string") {
          return "go-json";
        }
      } catch {
        // Fall through to error
      }
    }
  }
  throw new Error("Unable to auto-detect report format (expected JUnit XML, CTRF JSON, or go test -json)");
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
    i += 1;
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

function addWithMultiplicity(ids, baseCounts, baseId) {
  let occurrence = (baseCounts.get(baseId) ?? 0) + 1;
  baseCounts.set(baseId, occurrence);
  let resolvedId = occurrence === 1 ? baseId : `${baseId}#${occurrence}`;
  while (ids.has(resolvedId)) {
    occurrence += 1;
    baseCounts.set(baseId, occurrence);
    resolvedId = `${baseId}#${occurrence}`;
  }
  ids.add(resolvedId);
}

function getInnermostSuiteName(openSuiteStack) {
  for (let i = openSuiteStack.length - 1; i >= 0; i -= 1) {
    const entry = openSuiteStack[i];
    if (entry.tag === "testsuite" && entry.name) {
      return entry.name;
    }
  }
  return "";
}

function parseJunitIds(rawText) {
  const ids = new Set();
  const baseCounts = new Map();
  const len = rawText.length;
  let pos = 0;
  let hasRootMarker = false;
  let skipElement = null;
  const openSuiteStack = [];
  let currentCase = null;
  let activeChildTag = null;

  const recordExecutedTestcase = (attrs, suiteName = "") => {
    const name = (attrs.name ?? "").trim();
    if (!name) return;
    const classname = (attrs.classname ?? "").trim();
    const qualifier = classname || (typeof suiteName === "string" ? suiteName.trim() : "");
    const baseId = qualifier ? `${qualifier}::${name}` : name;
    addWithMultiplicity(ids, baseCounts, baseId);
  };

  while (pos < len) {
    const lt = rawText.indexOf("<", pos);
    if (lt === -1) break;

    // 1. Strip XML comments <!-- ... -->
    if (rawText.startsWith("<!--", lt)) {
      const endComment = rawText.indexOf("-->", lt + 4);
      if (endComment === -1) {
        throw new Error("Invalid JUnit XML: unterminated XML comment");
      }
      pos = endComment + 3;
      continue;
    }

    // 2. Strip CDATA sections <![CDATA[ ... ]]>
    if (rawText.startsWith("<![CDATA[", lt)) {
      const endCdata = rawText.indexOf("]]>", lt + 9);
      if (endCdata === -1) {
        throw new Error("Invalid JUnit XML: unterminated CDATA section");
      }
      pos = endCdata + 3;
      continue;
    }

    // 3. Skip everything inside <system-out> or <system-err> until its closing tag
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
            throw new Error(`Invalid JUnit XML: unterminated </${skipElement}> tag`);
          }
          skipElement = null;
          pos = closeGt + 1;
          continue;
        }
      }
      pos = lt + 1;
      continue;
    }

    // 4. Processing instructions <? ... ?>
    if (rawText.startsWith("<?", lt)) {
      const endPi = rawText.indexOf("?>", lt + 2);
      if (endPi === -1) {
        throw new Error("Invalid JUnit XML: unterminated processing instruction");
      }
      pos = endPi + 2;
      continue;
    }

    // 5. DOCTYPE / declarations <! ... >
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
        throw new Error("Invalid JUnit XML: unterminated declaration");
      }
      pos = declEnd + 1;
      continue;
    }

    // 6. Closing tags </name>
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
        throw new Error("Invalid JUnit XML: unterminated closing tag");
      }
      if (activeChildTag !== null && closeName === activeChildTag) {
        activeChildTag = null;
      } else if (closeName === "testcase") {
        if (currentCase !== null) {
          if (activeChildTag !== null) {
            throw new Error(`Invalid JUnit XML: unclosed <${activeChildTag}> element`);
          }
          if (!currentCase.skipped) {
            recordExecutedTestcase(currentCase.attrs, currentCase.suiteName);
          }
          currentCase = null;
          activeChildTag = null;
        }
      } else if (closeName === "testsuite" || closeName === "testsuites") {
        if (currentCase !== null) {
          throw new Error("Invalid JUnit XML: unclosed <testcase> element");
        }
        if (
          openSuiteStack.length === 0 ||
          openSuiteStack[openSuiteStack.length - 1].tag !== closeName
        ) {
          const expected = openSuiteStack[openSuiteStack.length - 1]?.tag;
          throw new Error(
            expected
              ? `Invalid JUnit XML: unclosed <${expected}> element`
              : `Invalid JUnit XML: unexpected </${closeName}> closing tag`,
          );
        }
        openSuiteStack.pop();
      }
      pos = closeGt + 1;
      continue;
    }

    // 7. Opening or self-closing tag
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
      throw new Error(`Invalid JUnit XML: unterminated <${tagName}> tag`);
    }

    const selfClosing = lastNonSpaceOutsideQuote === "/";
    const attrsEnd = selfClosing && lastNonSpaceIdx >= nameEnd ? lastNonSpaceIdx : tagEnd;
    const attrsRaw = rawText.slice(nameEnd, attrsEnd);

    if (lowerName === "testsuites" || lowerName === "testsuite" || lowerName === "testcase") {
      hasRootMarker = true;
    }

    if (lowerName === "system-out" || lowerName === "system-err") {
      if (!selfClosing) {
        skipElement = lowerName;
      }
    } else if (lowerName === "testsuites" || lowerName === "testsuite") {
      if (!selfClosing) {
        const suiteAttrs = lowerName === "testsuite" ? parseXmlAttributesLinear(attrsRaw) : {};
        openSuiteStack.push({
          tag: lowerName,
          name: typeof suiteAttrs.name === "string" ? suiteAttrs.name.trim() : "",
        });
      }
    } else if (lowerName === "testcase") {
      if (currentCase !== null) {
        throw new Error("Invalid JUnit XML: unclosed <testcase> element");
      }
      const attrs = parseXmlAttributesLinear(attrsRaw);
      const suiteName = getInnermostSuiteName(openSuiteStack);
      if (selfClosing) {
        recordExecutedTestcase(attrs, suiteName);
      } else {
        currentCase = { attrs, skipped: false, suiteName };
      }
    } else if (currentCase !== null && activeChildTag === null) {
      if (lowerName === "failure" || lowerName === "error") {
        if (!selfClosing) {
          activeChildTag = lowerName;
        }
      } else if (lowerName === "skipped") {
        currentCase.skipped = true;
        if (!selfClosing) {
          activeChildTag = "skipped";
        }
      }
    }

    pos = tagEnd + 1;
  }

  if (skipElement !== null) {
    throw new Error(`Invalid JUnit XML: unclosed <${skipElement}> element`);
  }
  if (activeChildTag !== null) {
    throw new Error(`Invalid JUnit XML: unclosed <${activeChildTag}> element`);
  }
  if (currentCase !== null) {
    throw new Error("Invalid JUnit XML: unclosed <testcase> element");
  }
  if (openSuiteStack.length > 0) {
    throw new Error(
      `Invalid JUnit XML: unclosed <${openSuiteStack[openSuiteStack.length - 1].tag}> element`,
    );
  }
  if (!hasRootMarker) {
    throw new Error("Invalid JUnit XML: missing <testsuites>, <testsuite>, or <testcase> element");
  }
  return ids;
}

function resolveCtrfQualifier(item) {
  if (typeof item.filePath === "string" && item.filePath.trim()) {
    return item.filePath.trim();
  }
  if (typeof item.suite === "string" && item.suite.trim()) {
    return item.suite.trim();
  }
  if (Array.isArray(item.suite)) {
    const joined = item.suite
      .map((part) => (typeof part === "string" ? part.trim() : ""))
      .filter(Boolean)
      .join(" > ");
    if (joined) return joined;
  }
  return "";
}

function parseCtrfIds(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new Error(`Invalid CTRF JSON: ${err.message}`);
  }
  if (!parsed || typeof parsed !== "object" || !parsed.results || !Array.isArray(parsed.results.tests)) {
    throw new Error("Invalid CTRF JSON: missing results.tests array");
  }
  const ids = new Set();
  const baseCounts = new Map();
  for (const item of parsed.results.tests) {
    if (!item || typeof item !== "object" || typeof item.name !== "string" || !item.name.trim()) {
      throw new Error("Invalid CTRF JSON: every results.tests entry must have a non-empty string name");
    }
    if (item.status !== "passed" && item.status !== "failed") {
      continue;
    }
    let baseId;
    if (typeof item.testId === "string" && item.testId.trim()) {
      baseId = item.testId.trim();
    } else if (typeof item.id === "string" && item.id.trim()) {
      baseId = item.id.trim();
    } else {
      const qualifier = resolveCtrfQualifier(item);
      baseId = qualifier ? `${qualifier}::${item.name.trim()}` : item.name.trim();
    }
    addWithMultiplicity(ids, baseCounts, baseId);
  }
  return ids;
}

function parseGoJsonIds(rawText) {
  const ids = new Set();
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  let sawValidEvent = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch (err) {
      throw new Error(`Invalid go test -json line ${i + 1}: ${err.message}`);
    }
    if (!event || typeof event !== "object" || typeof event.Action !== "string") {
      throw new Error(`Invalid go test -json line ${i + 1}: missing string Action field`);
    }
    sawValidEvent = true;
    if (
      (event.Action === "pass" || event.Action === "fail") &&
      typeof event.Test === "string" &&
      event.Test.trim().length > 0
    ) {
      const pkg = typeof event.Package === "string" ? event.Package.trim() : "";
      ids.add(pkg ? `${pkg}::${event.Test.trim()}` : event.Test.trim());
    }
  }
  if (!sawValidEvent) {
    throw new Error("Invalid go test -json: no events found");
  }
  return ids;
}

function parseReportFile(reportPath, requestedFormat) {
  if (!existsSync(reportPath)) {
    throw new Error(`Report file not found: ${reportPath}`);
  }
  const rawText = readFileSync(reportPath, "utf8");
  const format = requestedFormat === "auto" ? detectReportFormat(rawText) : requestedFormat;
  let ids;
  if (format === "junit") {
    ids = parseJunitIds(rawText);
  } else if (format === "ctrf") {
    ids = parseCtrfIds(rawText);
  } else if (format === "go-json") {
    ids = parseGoJsonIds(rawText);
  } else {
    throw new Error(`Unsupported report format: ${format}`);
  }
  return { format, ids };
}

const QUALITY_CHANGE_APPROVAL_NOTE =
  "Trailer records rationale only; enforce owner approval via branch rulesets / CODEOWNERS";

function wildcardMatchLinear(str, pattern) {
  let sIdx = 0;
  let pIdx = 0;
  let starIdx = -1;
  let matchIdx = 0;
  while (sIdx < str.length) {
    if (pIdx < pattern.length && pattern[pIdx] === "*") {
      starIdx = pIdx;
      matchIdx = sIdx;
      pIdx += 1;
    } else if (pIdx < pattern.length && pattern[pIdx] === str[sIdx]) {
      sIdx += 1;
      pIdx += 1;
    } else if (starIdx !== -1) {
      pIdx = starIdx + 1;
      matchIdx += 1;
      sIdx = matchIdx;
    } else {
      return false;
    }
  }
  while (pIdx < pattern.length && pattern[pIdx] === "*") {
    pIdx += 1;
  }
  return pIdx === pattern.length;
}

function matchesQualityChangeScope(testId, scopePattern) {
  const pat = String(scopePattern ?? "").trim();
  if (!pat) return false;
  if (pat === "*" || pat === testId) return true;
  if (pat.endsWith("::") && testId.startsWith(pat)) return true;
  if (pat.includes("*")) {
    return wildcardMatchLinear(testId, pat);
  }
  return false;
}

function parseIso8601DateMs(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2}))?$/.exec(
    trimmed,
  );
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    return null;
  }
  if (m[4] !== undefined) {
    const hour = Number(m[4]);
    const minute = Number(m[5]);
    const second = Number(m[6]);
    if (hour > 23 || minute > 59 || second > 59) return null;
    if (m[8] && m[8] !== "Z") {
      const offH = Number(m[8].slice(1, 3));
      const offM = Number(m[8].slice(4, 6));
      if (offH > 23 || offM > 59) return null;
    }
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

function loadQuarantineFile(filePath, nowMs = Date.now()) {
  if (!existsSync(filePath)) {
    throw new Error(`Quarantine file not found: ${filePath}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (err) {
    throw new Error(`Invalid quarantine JSON in ${filePath}: ${err.message}`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`Invalid quarantine schema in ${filePath}: root must be a JSON array`);
  }
  const activeQuarantines = [];
  const expiredQuarantines = [];
  for (let i = 0; i < parsed.length; i += 1) {
    const item = parsed[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`Invalid quarantine entry[${i}] in ${filePath}: must be an object`);
    }
    for (const field of ["id", "ticket", "owner", "expires"]) {
      if (typeof item[field] !== "string" || item[field].trim().length === 0) {
        throw new Error(
          `Invalid quarantine entry[${i}].${field} in ${filePath}: must be a non-empty string`,
        );
      }
    }
    const expiresMs = parseIso8601DateMs(item.expires);
    if (expiresMs === null) {
      throw new Error(
        `Invalid quarantine entry[${i}].expires in ${filePath}: "${item.expires}" is not a valid ISO-8601 date`,
      );
    }
    const normalized = {
      id: item.id.trim(),
      ticket: item.ticket.trim(),
      owner: item.owner.trim(),
      expires: item.expires.trim(),
    };
    if (expiresMs > nowMs) {
      activeQuarantines.push(normalized);
    } else {
      expiredQuarantines.push(normalized);
    }
  }
  return { activeQuarantines, expiredQuarantines };
}

function isGitTrailerHeaderLine(line) {
  if (/^[ \t]/.test(line)) return false;
  if (/^Quality-change(?:\([^)]+\))?:\s*\S/i.test(line)) return true;
  if (/^[A-Za-z][A-Za-z0-9-]*:\s*\S/.test(line)) return true;
  if (/^(?:\(cherry picked from commit [0-9a-f]+\)|(?:Fixes|Closes|Resolves|Refs|See)\s+#\S+)/i.test(line)) {
    return true;
  }
  return false;
}

function extractTrailingTrailerHeaders(singleCommitMessage) {
  const normalized = String(singleCommitMessage ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
    lines.pop();
  }
  const paragraphs = [];
  let current = [];
  for (const line of lines) {
    if (line.trim() === "") {
      if (current.length > 0) {
        paragraphs.push(current);
        current = [];
      }
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) {
    paragraphs.push(current);
  }
  // A git trailer block must follow at least a subject paragraph separated by a blank line.
  if (paragraphs.length < 2) {
    return [];
  }
  const lastParagraph = paragraphs[paragraphs.length - 1];
  const headers = [];
  let sawHeader = false;
  for (const line of lastParagraph) {
    if (isGitTrailerHeaderLine(line)) {
      sawHeader = true;
      headers.push(line);
    } else if (sawHeader && /^[ \t]+\S/.test(line)) {
      // Folded continuation line of the preceding trailer value (not a new trailer key)
      continue;
    } else {
      return [];
    }
  }
  return sawHeader ? headers : [];
}

function parseQualityChangeTrailers(commitMessages) {
  const trailers = [];
  const messages = String(commitMessages ?? "").split("\0");
  const lineRe = /^Quality-change(?:\(([^)]+)\))?:\s*(.+)$/i;

  for (const msg of messages) {
    if (!msg.trim()) continue;
    const trailerLines = extractTrailingTrailerHeaders(msg);
    for (const line of trailerLines) {
      const m = lineRe.exec(line);
      if (!m) continue;
      const parenScopeRaw = (m[1] ?? "").trim();
      let rationale = (m[2] ?? "").trim();
      if (!rationale) continue;

      let scopes = null;
      if (parenScopeRaw) {
        const parts = parenScopeRaw
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        if (parts.length > 0) {
          scopes = parts;
        }
      } else {
        const bracketM = /^\[([^\]]+)\]\s+(\S.*)$/.exec(rationale);
        const kvM = /^(?:ids|scope)=([^\s]+)\s+(\S.*)$/i.exec(rationale);
        if (bracketM) {
          const parts = bracketM[1]
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
          if (parts.length > 0) {
            scopes = parts;
            rationale = bracketM[2].trim();
          }
        } else if (kvM) {
          const parts = kvM[1]
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
          if (parts.length > 0) {
            scopes = parts;
            rationale = kvM[2].trim();
          }
        }
      }
      trailers.push({ scopes, rationale });
    }
  }
  return trailers;
}

function checkQualityChangeTrailer(repoDir, baseRef, droppedIds = []) {
  if (baseRef) {
    verifyBaseCommitRef(repoDir, baseRef);
  }
  const args = baseRef
    ? ["log", "--format=%B%x00", "--end-of-options", `${baseRef}..HEAD`, "--"]
    : ["log", "-1", "--format=%B%x00", "--end-of-options", "HEAD", "--"];
  const res = runGit(repoDir, args);
  if (res.status !== 0) {
    return {
      found: false,
      scopeBound: false,
      scopes: [],
      coveredAll: false,
      uncoveredDroppedIds: [...droppedIds],
    };
  }
  const trailers = parseQualityChangeTrailers(res.stdout);
  if (trailers.length === 0) {
    return {
      found: false,
      scopeBound: false,
      scopes: [],
      coveredAll: false,
      uncoveredDroppedIds: [...droppedIds],
    };
  }
  const scopedTrailers = trailers.filter((t) => Array.isArray(t.scopes) && t.scopes.length > 0);
  if (scopedTrailers.length === 0) {
    return {
      found: true,
      scopeBound: false,
      scopes: [],
      coveredAll: true,
      uncoveredDroppedIds: [],
    };
  }
  const declaredScopes = [...new Set(scopedTrailers.flatMap((t) => t.scopes))].sort();
  const uncoveredDroppedIds = droppedIds.filter(
    (id) => !declaredScopes.some((scope) => matchesQualityChangeScope(id, scope)),
  );
  return {
    found: true,
    scopeBound: true,
    scopes: declaredScopes,
    coveredAll: uncoveredDroppedIds.length === 0,
    uncoveredDroppedIds,
  };
}

// ============================================================================
// Tier 2: Comment/String-Aware Lexer (preserves exact line & column offsets)
// ============================================================================

const JS_REGEX_PREFIX_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "else",
  "do",
  "in",
  "of",
  "instanceof",
  "typeof",
  "void",
  "delete",
  "new",
  "yield",
  "await",
  "export",
  "default",
  "extends",
  "as",
  "satisfies",
]);

const JS_CONTROL_PAREN_KEYWORDS = new Set(["if", "while", "for", "with"]);

function scanJsRegexLiteral(text, slashIdx) {
  const len = text.length;
  let p = slashIdx + 1;
  let inCharClass = false;
  while (p < len) {
    const c = text[p];
    if (c === "\n") return null;
    if (c === "\\") {
      if (p + 1 < len && text[p + 1] !== "\n") {
        p += 2;
        continue;
      }
      return null;
    }
    if (inCharClass) {
      if (c === "]") {
        inCharClass = false;
      }
      p += 1;
      continue;
    }
    if (c === "[") {
      inCharClass = true;
      p += 1;
      continue;
    }
    if (c === "/") {
      const closeSlashIdx = p;
      let endIdx = p + 1;
      while (endIdx < len && /[A-Za-z0-9_$]/.test(text[endIdx])) {
        endIdx += 1;
      }
      const flags = text.slice(closeSlashIdx + 1, endIdx);
      if (!/^[dgimsuvy]*$/.test(flags)) {
        return null;
      }
      return { closeSlashIdx, endIdx };
    }
    p += 1;
  }
  return null;
}

function isLikelyJsxOpenTag(text, ltIdx) {
  const len = text.length;
  let p = ltIdx + 1;
  if (p >= len || !/[A-Za-z_$]/.test(text[p])) return false;
  while (p < len && /[\w$.:-]/.test(text[p])) p += 1;
  if (p >= len) return false;
  if (text[p] === ">") {
    let afterGt = p + 1;
    while (afterGt < len && (text[afterGt] === " " || text[afterGt] === "\t")) afterGt += 1;
    if (text[afterGt] === "(") return false;
    return true;
  }
  if (text[p] === "/" && text[p + 1] === ">") return true;
  if (!/\s/.test(text[p])) return false;

  let braceDepth = 0;
  let inQuote = null;
  while (p < len) {
    const c = text[p];
    if (inQuote !== null) {
      if (c === "\\" && p + 1 < len) {
        p += 2;
        continue;
      }
      if (c === inQuote) inQuote = null;
      p += 1;
      continue;
    }
    if (braceDepth > 0) {
      if (c === '"' || c === "'" || c === "`") {
        const q = c;
        p += 1;
        while (p < len && text[p] !== q) {
          if (text[p] === "\\" && p + 1 < len) p += 2;
          else p += 1;
        }
      } else if (c === "{") {
        braceDepth += 1;
      } else if (c === "}") {
        braceDepth -= 1;
      }
      p += 1;
      continue;
    }
    if (c === '"' || c === "'") {
      inQuote = c;
      p += 1;
      continue;
    }
    if (c === "{") {
      braceDepth = 1;
      p += 1;
      continue;
    }
    if (c === "/" && text[p + 1] === ">") return true;
    if (c === ">") return true;
    if (c === "," || c === ";" || c === "<") return false;
    if (
      c === "e" &&
      text.startsWith("extends", p) &&
      !/[\w$]/.test(text[p - 1] ?? "") &&
      !/[\w$]/.test(text[p + 7] ?? "")
    ) {
      return false;
    }
    p += 1;
  }
  return false;
}

function lexSource(rawText, lang, options = {}) {
  const { isJsx = false } = options ?? {};
  const text = rawText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const len = text.length;
  const codeChars = new Array(len);
  const commentChars = new Array(len);
  for (let k = 0; k < len; k += 1) {
    const ch = text[k];
    codeChars[k] = ch === "\n" ? "\n" : " ";
    commentChars[k] = ch === "\n" ? "\n" : " ";
  }

  let i = 0;
  const emitCode = (idx) => {
    codeChars[idx] = text[idx];
  };
  const emitComment = (idx) => {
    commentChars[idx] = text[idx];
  };

  if (lang === "py") {
    while (i < len) {
      const ch = text[i];
      if (ch === "#") {
        while (i < len && text[i] !== "\n") {
          emitComment(i);
          i += 1;
        }
        continue;
      }
      // Triple-quoted strings
      if (
        (ch === '"' && text[i + 1] === '"' && text[i + 2] === '"') ||
        (ch === "'" && text[i + 1] === "'" && text[i + 2] === "'")
      ) {
        const q = ch;
        emitCode(i);
        emitCode(i + 1);
        emitCode(i + 2);
        i += 3;
        while (i < len) {
          if (text[i] === "\\" && i + 1 < len) {
            i += 2;
            continue;
          }
          if (text[i] === q && text[i + 1] === q && text[i + 2] === q) {
            emitCode(i);
            emitCode(i + 1);
            emitCode(i + 2);
            i += 3;
            break;
          }
          i += 1;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        const q = ch;
        emitCode(i);
        i += 1;
        while (i < len && text[i] !== "\n") {
          if (text[i] === "\\" && i + 1 < len) {
            i += 2;
            continue;
          }
          if (text[i] === q) {
            emitCode(i);
            i += 1;
            break;
          }
          i += 1;
        }
        continue;
      }
      emitCode(i);
      i += 1;
    }
  } else if (lang === "rs") {
    while (i < len) {
      const ch = text[i];
      const next = text[i + 1];
      if (ch === "/" && next === "/") {
        while (i < len && text[i] !== "\n") {
          emitComment(i);
          i += 1;
        }
        continue;
      }
      if (ch === "/" && next === "*") {
        let depth = 1;
        emitComment(i);
        emitComment(i + 1);
        i += 2;
        while (i < len && depth > 0) {
          if (text[i] === "/" && text[i + 1] === "*") {
            depth += 1;
            emitComment(i);
            emitComment(i + 1);
            i += 2;
          } else if (text[i] === "*" && text[i + 1] === "/") {
            depth -= 1;
            emitComment(i);
            emitComment(i + 1);
            i += 2;
          } else {
            emitComment(i);
            i += 1;
          }
        }
        continue;
      }
      // Rust raw strings r"..." or r#"..."#
      if (ch === "r" && (next === '"' || next === "#")) {
        let hashes = 0;
        let p = i + 1;
        while (p < len && text[p] === "#") {
          hashes += 1;
          p += 1;
        }
        if (text[p] === '"') {
          for (let k = i; k <= p; k += 1) emitCode(k);
          i = p + 1;
          while (i < len) {
            if (text[i] === '"') {
              let h = 0;
              while (h < hashes && text[i + 1 + h] === "#") h += 1;
              if (h === hashes) {
                for (let k = i; k <= i + hashes; k += 1) emitCode(k);
                i += 1 + hashes;
                break;
              }
            }
            i += 1;
          }
          continue;
        }
      }
      if (ch === '"') {
        emitCode(i);
        i += 1;
        while (i < len) {
          if (text[i] === "\\" && i + 1 < len) {
            i += 2;
            continue;
          }
          if (text[i] === '"') {
            emitCode(i);
            i += 1;
            break;
          }
          i += 1;
        }
        continue;
      }
      // Char literals vs lifetimes ('a)
      if (ch === "'") {
        if (text[i + 1] === "\\" && i + 3 < len && text[i + 3] === "'") {
          emitCode(i);
          emitCode(i + 3);
          i += 4;
          continue;
        }
        if (i + 2 < len && text[i + 1] !== "'" && text[i + 1] !== "\n" && text[i + 2] === "'") {
          emitCode(i);
          emitCode(i + 2);
          i += 3;
          continue;
        }
      }
      emitCode(i);
      i += 1;
    }
  } else if (lang === "swift") {
    while (i < len) {
      const ch = text[i];
      const next = text[i + 1];
      if (ch === "/" && next === "/") {
        while (i < len && text[i] !== "\n") {
          emitComment(i);
          i += 1;
        }
        continue;
      }
      if (ch === "/" && next === "*") {
        let depth = 1;
        emitComment(i);
        emitComment(i + 1);
        i += 2;
        while (i < len && depth > 0) {
          if (text[i] === "/" && text[i + 1] === "*") {
            depth += 1;
            emitComment(i);
            emitComment(i + 1);
            i += 2;
          } else if (text[i] === "*" && text[i + 1] === "/") {
            depth -= 1;
            emitComment(i);
            emitComment(i + 1);
            i += 2;
          } else {
            emitComment(i);
            i += 1;
          }
        }
        continue;
      }
      // Swift extended raw strings: #"..."#, ##"..."##, #"""..."""#
      if (ch === "#") {
        let p = i;
        while (p < len && text[p] === "#") p += 1;
        const hashes = p - i;
        if (text[p] === '"') {
          const isTriple = text[p + 1] === '"' && text[p + 2] === '"';
          const quoteLen = isTriple ? 3 : 1;
          for (let k = i; k < p + quoteLen; k += 1) emitCode(k);
          i = p + quoteLen;
          while (i < len) {
            if (!isTriple && text[i] === "\n") break;
            if (text[i] === "\\") {
              let eh = 0;
              while (eh < hashes && text[i + 1 + eh] === "#") eh += 1;
              if (eh === hashes && i + 1 + hashes < len) {
                i += 2 + hashes;
                continue;
              }
            }
            if (isTriple) {
              if (text[i] === '"' && text[i + 1] === '"' && text[i + 2] === '"') {
                let chCount = 0;
                while (chCount < hashes && text[i + 3 + chCount] === "#") chCount += 1;
                if (chCount === hashes) {
                  for (let k = i; k < i + 3 + hashes; k += 1) emitCode(k);
                  i += 3 + hashes;
                  break;
                }
              }
            } else if (text[i] === '"') {
              let chCount = 0;
              while (chCount < hashes && text[i + 1 + chCount] === "#") chCount += 1;
              if (chCount === hashes) {
                for (let k = i; k < i + 1 + hashes; k += 1) emitCode(k);
                i += 1 + hashes;
                break;
              }
            }
            i += 1;
          }
          continue;
        }
      }
      if (ch === '"' && text[i + 1] === '"' && text[i + 2] === '"') {
        emitCode(i);
        emitCode(i + 1);
        emitCode(i + 2);
        i += 3;
        while (i < len) {
          if (text[i] === "\\" && i + 1 < len) {
            i += 2;
            continue;
          }
          if (text[i] === '"' && text[i + 1] === '"' && text[i + 2] === '"') {
            emitCode(i);
            emitCode(i + 1);
            emitCode(i + 2);
            i += 3;
            break;
          }
          i += 1;
        }
        continue;
      }
      if (ch === '"') {
        emitCode(i);
        i += 1;
        while (i < len && text[i] !== "\n") {
          if (text[i] === "\\" && i + 1 < len) {
            i += 2;
            continue;
          }
          if (text[i] === '"') {
            emitCode(i);
            i += 1;
            break;
          }
          i += 1;
        }
        continue;
      }
      emitCode(i);
      i += 1;
    }
  } else if (lang === "go") {
    while (i < len) {
      const ch = text[i];
      const next = text[i + 1];
      if (ch === "/" && next === "/") {
        while (i < len && text[i] !== "\n") {
          emitComment(i);
          i += 1;
        }
        continue;
      }
      if (ch === "/" && next === "*") {
        emitComment(i);
        emitComment(i + 1);
        i += 2;
        while (i < len) {
          if (text[i] === "*" && text[i + 1] === "/") {
            emitComment(i);
            emitComment(i + 1);
            i += 2;
            break;
          }
          emitComment(i);
          i += 1;
        }
        continue;
      }
      if (ch === "`") {
        emitCode(i);
        i += 1;
        while (i < len) {
          if (text[i] === "`") {
            emitCode(i);
            i += 1;
            break;
          }
          i += 1;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        const q = ch;
        emitCode(i);
        i += 1;
        while (i < len && text[i] !== "\n") {
          if (text[i] === "\\" && i + 1 < len) {
            i += 2;
            continue;
          }
          if (text[i] === q) {
            emitCode(i);
            i += 1;
            break;
          }
          i += 1;
        }
        continue;
      }
      emitCode(i);
      i += 1;
    }
  } else if (lang === "cpp") {
    while (i < len) {
      const ch = text[i];
      const next = text[i + 1];
      if (ch === "/" && next === "/") {
        while (i < len && text[i] !== "\n") {
          emitComment(i);
          i += 1;
        }
        continue;
      }
      if (ch === "/" && next === "*") {
        emitComment(i);
        emitComment(i + 1);
        i += 2;
        while (i < len) {
          if (text[i] === "*" && text[i + 1] === "/") {
            emitComment(i);
            emitComment(i + 1);
            i += 2;
            break;
          }
          emitComment(i);
          i += 1;
        }
        continue;
      }
      // C++ raw string literal: R"delim(...)delim"
      if (ch === "R" && next === '"' && (i === 0 || !/[\w$]/.test(text[i - 1]))) {
        let p = i + 2;
        while (p < len && p - (i + 2) <= 16 && text[p] !== "(" && text[p] !== "\n" && !/[\s)\\]/.test(text[p])) {
          p += 1;
        }
        if (p < len && text[p] === "(") {
          const delim = text.slice(i + 2, p);
          const closeSeq = `)${delim}"`;
          for (let k = i; k <= p; k += 1) emitCode(k);
          const closeIdx = text.indexOf(closeSeq, p + 1);
          if (closeIdx === -1) {
            i = len;
          } else {
            for (let k = closeIdx; k < closeIdx + closeSeq.length; k += 1) emitCode(k);
            i = closeIdx + closeSeq.length;
          }
          continue;
        }
      }
      if (ch === '"') {
        emitCode(i);
        i += 1;
        while (i < len && text[i] !== "\n") {
          if (text[i] === "\\" && i + 1 < len) {
            i += 2;
            continue;
          }
          if (text[i] === '"') {
            emitCode(i);
            i += 1;
            break;
          }
          i += 1;
        }
        continue;
      }
      if (ch === "'") {
        // C++14 numeric digit separator (e.g. 1'000'000)
        const isDigitSep =
          i > 0 &&
          /[0-9a-fA-F]/.test(text[i - 1]) &&
          i + 1 < len &&
          /[0-9a-fA-F]/.test(text[i + 1]);
        if (!isDigitSep) {
          emitCode(i);
          i += 1;
          while (i < len && text[i] !== "\n") {
            if (text[i] === "\\" && i + 1 < len) {
              i += 2;
              continue;
            }
            if (text[i] === "'") {
              emitCode(i);
              i += 1;
              break;
            }
            i += 1;
          }
          continue;
        }
      }
      emitCode(i);
      i += 1;
    }
  } else {
    // JS / TS family (with regex-literal disambiguation and optional JSX awareness)
    const contextStack = [];
    const parenStack = [];
    let prevToken = { kind: "start", text: "" };
    let prevWasDot = false;

    const scanTemplateChunk = () => {
      while (i < len) {
        if (text[i] === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (text[i] === "`") {
          emitCode(i);
          i += 1;
          prevToken = { kind: "value", text: "" };
          prevWasDot = false;
          return;
        }
        if (text[i] === "$" && text[i + 1] === "{") {
          emitCode(i);
          emitCode(i + 1);
          i += 2;
          contextStack.push({ kind: "template-expr", braceDepth: 0 });
          prevToken = { kind: "expr-prefix", text: "${" };
          prevWasDot = false;
          return;
        }
        i += 1;
      }
    };

    while (i < len) {
      const ch = text[i];
      const next = text[i + 1];
      const topCtx = contextStack.length > 0 ? contextStack[contextStack.length - 1] : null;

      if (isJsx && topCtx?.kind === "jsx-children") {
        if (ch === "{") {
          emitCode(i);
          i += 1;
          contextStack.push({ kind: "jsx-expr", braceDepth: 0 });
          prevToken = { kind: "expr-prefix", text: "{" };
          prevWasDot = false;
          continue;
        }
        if (ch === "<" && next === "/") {
          emitCode(i);
          emitCode(i + 1);
          i += 2;
          while (i < len && text[i] !== ">") {
            emitCode(i);
            i += 1;
          }
          if (i < len && text[i] === ">") {
            emitCode(i);
            i += 1;
          }
          contextStack.pop();
          prevToken = { kind: "jsx-close", text: ">" };
          prevWasDot = false;
          continue;
        }
        if (ch === "<") {
          if (next === ">") {
            emitCode(i);
            emitCode(i + 1);
            i += 2;
            contextStack.push({ kind: "jsx-children" });
            continue;
          }
          if (isLikelyJsxOpenTag(text, i)) {
            emitCode(i);
            i += 1;
            contextStack.push({ kind: "jsx-tag" });
            continue;
          }
        }
        // JSX literal text (including apostrophes like "It's") does not start JS strings or code
        i += 1;
        continue;
      }

      if (isJsx && topCtx?.kind === "jsx-tag") {
        if (ch === " " || ch === "\t" || ch === "\n" || ch === "\f" || ch === "\v") {
          emitCode(i);
          i += 1;
          continue;
        }
        if (ch === "/" && next === "/") {
          while (i < len && text[i] !== "\n") {
            emitComment(i);
            i += 1;
          }
          continue;
        }
        if (ch === "/" && next === "*") {
          emitComment(i);
          emitComment(i + 1);
          i += 2;
          while (i < len) {
            if (text[i] === "*" && text[i + 1] === "/") {
              emitComment(i);
              emitComment(i + 1);
              i += 2;
              break;
            }
            emitComment(i);
            i += 1;
          }
          continue;
        }
        if (ch === '"' || ch === "'") {
          const q = ch;
          emitCode(i);
          i += 1;
          while (i < len && text[i] !== "\n") {
            if (text[i] === "\\" && i + 1 < len) {
              i += 2;
              continue;
            }
            if (text[i] === q) {
              emitCode(i);
              i += 1;
              break;
            }
            i += 1;
          }
          continue;
        }
        if (ch === "{") {
          emitCode(i);
          i += 1;
          contextStack.push({ kind: "jsx-expr", braceDepth: 0 });
          prevToken = { kind: "expr-prefix", text: "{" };
          prevWasDot = false;
          continue;
        }
        if (ch === "/" && next === ">") {
          emitCode(i);
          emitCode(i + 1);
          i += 2;
          contextStack.pop();
          prevToken = { kind: "jsx-close", text: "/>" };
          prevWasDot = false;
          continue;
        }
        if (ch === ">") {
          emitCode(i);
          i += 1;
          contextStack[contextStack.length - 1] = { kind: "jsx-children" };
          continue;
        }
        emitCode(i);
        i += 1;
        continue;
      }

      // Whitespace does not alter previous token state
      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\f" || ch === "\v") {
        emitCode(i);
        i += 1;
        continue;
      }

      // Comments do not alter previous token state
      if (ch === "/" && next === "/") {
        while (i < len && text[i] !== "\n") {
          emitComment(i);
          i += 1;
        }
        continue;
      }
      if (ch === "/" && next === "*") {
        emitComment(i);
        emitComment(i + 1);
        i += 2;
        while (i < len) {
          if (text[i] === "*" && text[i + 1] === "/") {
            emitComment(i);
            emitComment(i + 1);
            i += 2;
            break;
          }
          emitComment(i);
          i += 1;
        }
        continue;
      }

      // JSX opening tag / fragment in expression position on .jsx / .tsx
      if (isJsx && ch === "<") {
        const canStartJsx =
          prevToken.kind === "start" ||
          prevToken.kind === "expr-prefix" ||
          prevToken.kind === "keyword" ||
          prevToken.kind === "jsx-close";
        if (canStartJsx) {
          if (next === ">") {
            emitCode(i);
            emitCode(i + 1);
            i += 2;
            contextStack.push({ kind: "jsx-children" });
            continue;
          }
          if (isLikelyJsxOpenTag(text, i)) {
            emitCode(i);
            i += 1;
            contextStack.push({ kind: "jsx-tag" });
            continue;
          }
        }
      }

      // Strings
      if (ch === "'" || ch === '"') {
        const q = ch;
        emitCode(i);
        i += 1;
        while (i < len && text[i] !== "\n") {
          if (text[i] === "\\" && i + 1 < len) {
            i += 2;
            continue;
          }
          if (text[i] === q) {
            emitCode(i);
            i += 1;
            break;
          }
          i += 1;
        }
        prevToken = { kind: "value", text: "" };
        prevWasDot = false;
        continue;
      }

      // Template literals
      if (ch === "`") {
        emitCode(i);
        i += 1;
        scanTemplateChunk();
        continue;
      }

      // Regex literal vs division operator
      if (ch === "/") {
        const canStartRegex =
          (prevToken.kind === "start" ||
            prevToken.kind === "expr-prefix" ||
            prevToken.kind === "keyword" ||
            prevToken.kind === "close-brace") &&
          text[i - 1] !== "<" &&
          !(prevToken.kind === "close-brace" && next === ">");
        if (canStartRegex) {
          const regexHit = scanJsRegexLiteral(text, i);
          if (regexHit !== null) {
            emitCode(i);
            for (let k = regexHit.closeSlashIdx; k < regexHit.endIdx; k += 1) {
              emitCode(k);
            }
            i = regexHit.endIdx;
            prevToken = { kind: "value", text: "" };
            prevWasDot = false;
            continue;
          }
        }
        emitCode(i);
        i += 1;
        prevToken = { kind: "expr-prefix", text: "/" };
        prevWasDot = false;
        continue;
      }

      // Template / JSX interpolation braces and normal braces
      if (ch === "{") {
        if (topCtx && (topCtx.kind === "template-expr" || topCtx.kind === "jsx-expr")) {
          topCtx.braceDepth += 1;
        }
        emitCode(i);
        i += 1;
        prevToken = { kind: "expr-prefix", text: "{" };
        prevWasDot = false;
        continue;
      }
      if (ch === "}") {
        if (topCtx?.kind === "template-expr") {
          if (topCtx.braceDepth === 0) {
            contextStack.pop();
            emitCode(i);
            i += 1;
            scanTemplateChunk();
            continue;
          }
          topCtx.braceDepth -= 1;
        } else if (topCtx?.kind === "jsx-expr") {
          if (topCtx.braceDepth === 0) {
            contextStack.pop();
            emitCode(i);
            i += 1;
            continue;
          }
          topCtx.braceDepth -= 1;
        }
        emitCode(i);
        i += 1;
        prevToken = { kind: "close-brace", text: "}" };
        prevWasDot = false;
        continue;
      }

      // Parentheses (track control-header parens for `if (...) /re/`)
      if (ch === "(") {
        parenStack.push(prevToken.kind === "control-keyword");
        emitCode(i);
        i += 1;
        prevToken = { kind: "expr-prefix", text: "(" };
        prevWasDot = false;
        continue;
      }
      if (ch === ")") {
        const wasControl = parenStack.length > 0 ? parenStack.pop() : false;
        emitCode(i);
        i += 1;
        prevToken = { kind: wasControl ? "expr-prefix" : "value", text: ")" };
        prevWasDot = false;
        continue;
      }

      if (ch === "[") {
        emitCode(i);
        i += 1;
        prevToken = { kind: "expr-prefix", text: "[" };
        prevWasDot = false;
        continue;
      }
      if (ch === "]") {
        emitCode(i);
        i += 1;
        prevToken = { kind: "value", text: "]" };
        prevWasDot = false;
        continue;
      }

      // Identifiers & keywords
      if (/[A-Za-z_$]/.test(ch)) {
        const start = i;
        while (i < len && /[\w$]/.test(text[i])) {
          emitCode(i);
          i += 1;
        }
        const word = text.slice(start, i);
        if (!prevWasDot && JS_CONTROL_PAREN_KEYWORDS.has(word)) {
          prevToken = { kind: "control-keyword", text: word };
        } else if (!prevWasDot && JS_REGEX_PREFIX_KEYWORDS.has(word)) {
          prevToken = { kind: "keyword", text: word };
        } else {
          prevToken = { kind: "ident", text: word };
        }
        prevWasDot = false;
        continue;
      }

      // Numeric literals
      if (/[0-9]/.test(ch)) {
        while (i < len && /[\w.]/.test(text[i])) {
          emitCode(i);
          i += 1;
        }
        prevToken = { kind: "value", text: "" };
        prevWasDot = false;
        continue;
      }

      // Multi-character operators & member access
      if (ch === "." && next === "." && text[i + 2] === ".") {
        emitCode(i);
        emitCode(i + 1);
        emitCode(i + 2);
        i += 3;
        prevToken = { kind: "expr-prefix", text: "..." };
        prevWasDot = false;
        continue;
      }
      if (ch === ".") {
        emitCode(i);
        i += 1;
        prevToken = { kind: "dot", text: "." };
        prevWasDot = true;
        continue;
      }
      if (ch === "?" && next === "." && !/[0-9]/.test(text[i + 2] ?? "")) {
        emitCode(i);
        emitCode(i + 1);
        i += 2;
        prevToken = { kind: "dot", text: "?." };
        prevWasDot = true;
        continue;
      }
      if ((ch === "+" && next === "+") || (ch === "-" && next === "-")) {
        emitCode(i);
        emitCode(i + 1);
        i += 2;
        prevToken = { kind: "value", text: ch + next };
        prevWasDot = false;
        continue;
      }
      if (ch === "=" && next === ">") {
        emitCode(i);
        emitCode(i + 1);
        i += 2;
        prevToken = { kind: "expr-prefix", text: "=>" };
        prevWasDot = false;
        continue;
      }

      emitCode(i);
      i += 1;
      prevToken = { kind: "expr-prefix", text: ch };
      prevWasDot = false;
    }
  }

  return {
    normalizedText: text,
    codeText: codeChars.join(""),
    commentText: commentChars.join(""),
  };
}

function buildLineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") {
      starts.push(i + 1);
    }
  }
  return starts;
}

function lineNumberAt(lineStarts, index) {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid] <= index) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return hi + 1;
}

const JS_COMMENT_RULES = [
  { kind: "type-suppression", token: "@ts-expect-error", regex: /(?:^|[\s*/])@ts-expect-error\b/g },
  { kind: "type-suppression", token: "@ts-ignore", regex: /(?:^|[\s*/])@ts-ignore\b/g },
  { kind: "type-suppression", token: "@ts-nocheck", regex: /(?:^|[\s*/])@ts-nocheck\b/g },
];

const JS_DIRECT_SKIP_RULES = [
  {
    kind: "unconditional-skip",
    token: "xit(",
    regex: /(?<![.\w$])(?<!\bfunction\s+)xit\s*(?:\(|\.\s*(?:each|for)\s*(?:\(|`))/g,
  },
  {
    kind: "unconditional-skip",
    token: "xtest(",
    regex: /(?<![.\w$])(?<!\bfunction\s+)xtest\s*(?:\(|\.\s*(?:each|for)\s*(?:\(|`))/g,
  },
  {
    kind: "unconditional-skip",
    token: "xdescribe(",
    regex: /(?<![.\w$])(?<!\bfunction\s+)xdescribe\s*(?:\(|\.\s*(?:each|for)\s*(?:\(|`))/g,
  },
  {
    kind: "focused-test",
    token: "fit(",
    regex: /(?<![.\w$])(?<!\bfunction\s+)fit\s*(?:\(|\.\s*(?:each|for)\s*(?:\(|`))/g,
  },
  {
    kind: "focused-test",
    token: "fdescribe(",
    regex: /(?<![.\w$])(?<!\bfunction\s+)fdescribe\s*(?:\(|\.\s*(?:each|for)\s*(?:\(|`))/g,
  },
];

const JS_ANCHORED_SKIP_METHODS = new Map([
  ["only", { kind: "focused-test", token: ".only(" }],
  ["skip", { kind: "unconditional-skip", token: ".skip(" }],
  ["skipIf", { kind: "conditional-skip", token: ".skipIf(" }],
  ["runIf", { kind: "conditional-skip", token: ".runIf(" }],
  ["todo", { kind: "todo-skip", token: ".todo(" }],
]);

const JS_ANCHORED_FIX_FAIL_METHODS = new Map([
  ["fixme", { kind: "fixme-skip", token: "test.fixme(" }],
  ["fail", { kind: "expected-fail", token: "test.fail(" }],
  ["fails", { kind: "expected-fail", token: "test.fails(" }],
  ["failing", { kind: "expected-fail", token: "it.failing(" }],
]);

const JS_FIX_FAIL_ROOTS = new Set(["test", "it", "describe", "suite", "context", "specify"]);

const JS_CHAIN_MODIFIERS = new Set([
  "concurrent",
  "sequential",
  "serial",
  "parallel",
  "describe",
  "suite",
  "step",
  "shuffle",
  "cb",
]);

const JS_PARAM_CHAIN_MODIFIERS = new Set(["each", "for", "extend"]);

function isJsTestFile(filePath) {
  const norm = filePath.replaceAll("\\", "/");
  return (
    /(?:^|\/)[^/]+\.(?:test|spec|test-d)\.[^/]+$/i.test(norm) ||
    /(?:^|\/)(?:__tests__|tests|test|e2e)\//i.test(norm)
  );
}

function isTsTypeTestFile(filePath) {
  const norm = filePath.replaceAll("\\", "/");
  return /(?:^|\/)[^/]+\.test-d\.tsx?$/i.test(norm);
}

function isJsxFile(filePath) {
  return /\.(?:jsx|tsx)$/i.test(filePath);
}

function skipOptionalTsGenericArgs(codeText, pos) {
  if (pos >= codeText.length || codeText[pos] !== "<") return pos;
  let angleDepth = 1;
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  let p = pos + 1;
  while (p < codeText.length && angleDepth > 0) {
    const ch = codeText[p];
    if (ch === "=" && codeText[p + 1] === ">") {
      p += 2;
      continue;
    }
    if (ch === "(") parenDepth += 1;
    else if (ch === ")" && parenDepth > 0) parenDepth -= 1;
    else if (ch === "{") braceDepth += 1;
    else if (ch === "}" && braceDepth > 0) braceDepth -= 1;
    else if (ch === "[") bracketDepth += 1;
    else if (ch === "]" && bracketDepth > 0) bracketDepth -= 1;
    else if (parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
      if (ch === "<") angleDepth += 1;
      else if (ch === ">") angleDepth -= 1;
      else if (ch === ";") return pos;
    }
    p += 1;
  }
  return angleDepth === 0 ? skipWhitespace(codeText, p) : pos;
}

function skipWhitespace(text, pos) {
  while (pos < text.length && /\s/.test(text[pos])) {
    pos += 1;
  }
  return pos;
}

function skipBalancedParensInCode(codeText, openIdx) {
  let depth = 1;
  let pos = openIdx + 1;
  while (pos < codeText.length && depth > 0) {
    if (codeText[pos] === "(") depth += 1;
    else if (codeText[pos] === ")") depth -= 1;
    pos += 1;
  }
  return depth === 0 ? pos : -1;
}

function skipTemplateLiteralInCode(codeText, startIdx) {
  let pos = startIdx + 1;
  const braceStack = [];
  while (pos < codeText.length) {
    const ch = codeText[pos];
    if (braceStack.length === 0) {
      if (ch === "`") return pos + 1;
      if (ch === "$" && codeText[pos + 1] === "{") {
        braceStack.push(0);
        pos += 2;
        continue;
      }
      pos += 1;
    } else {
      if (ch === "`") {
        const nextPos = skipTemplateLiteralInCode(codeText, pos);
        if (nextPos < 0) return -1;
        pos = nextPos;
        continue;
      }
      if (ch === "{") {
        braceStack[braceStack.length - 1] += 1;
      } else if (ch === "}") {
        const depth = braceStack[braceStack.length - 1];
        if (depth === 0) {
          braceStack.pop();
        } else {
          braceStack[braceStack.length - 1] -= 1;
        }
      }
      pos += 1;
    }
  }
  return -1;
}

function readIdentAt(text, pos) {
  if (pos >= text.length || !/[A-Za-z_$]/.test(text[pos])) return null;
  let end = pos + 1;
  while (end < text.length && /[\w$]/.test(text[end])) {
    end += 1;
  }
  return { name: text.slice(pos, end), end };
}

function findJsAnchoredSkipMatches(codeText) {
  const matches = [];
  const rootRe = /(?<![.\w$])(test|it|describe|suite|context|specify|bench|t|fixture)\b/g;
  let m;
  while ((m = rootRe.exec(codeText)) !== null) {
    const rootName = m[1];
    let pos = skipWhitespace(codeText, m.index + m[0].length);
    while (pos < codeText.length && codeText[pos] === ".") {
      const dotIdx = pos;
      pos = skipWhitespace(codeText, pos + 1);
      const ident = readIdentAt(codeText, pos);
      if (!ident) break;
      const afterIdent = skipWhitespace(codeText, ident.end);

      const skipRule =
        JS_ANCHORED_SKIP_METHODS.get(ident.name) ??
        (JS_FIX_FAIL_ROOTS.has(rootName) ? JS_ANCHORED_FIX_FAIL_METHODS.get(ident.name) : null);
      if (skipRule) {
        const afterGeneric = skipOptionalTsGenericArgs(codeText, afterIdent);
        if (codeText[afterGeneric] === "(") {
          matches.push({
            startIndex: m.index,
            methodIndex: dotIdx,
            endIndex: afterGeneric,
            kind: skipRule.kind,
            token: skipRule.token,
          });
          break;
        }
        // Support Jest/Vitest reversed form: test.skip.each(...) / it.only.for(...) / it.failing.each(...)
        if (
          (ident.name === "skip" ||
            ident.name === "only" ||
            ident.name === "fails" ||
            ident.name === "failing") &&
          codeText[afterIdent] === "."
        ) {
          const nextPos = skipWhitespace(codeText, afterIdent + 1);
          const nextIdent = readIdentAt(codeText, nextPos);
          if (
            nextIdent &&
            (nextIdent.name === "each" ||
              nextIdent.name === "for" ||
              JS_CHAIN_MODIFIERS.has(nextIdent.name))
          ) {
            const afterNext = skipOptionalTsGenericArgs(
              codeText,
              skipWhitespace(codeText, nextIdent.end),
            );
            if (codeText[afterNext] === "(" || codeText[afterNext] === "`") {
              matches.push({
                startIndex: m.index,
                methodIndex: dotIdx,
                endIndex: afterNext,
                kind: skipRule.kind,
                token: skipRule.token,
              });
            }
          }
        }
        break;
      }

      if (JS_CHAIN_MODIFIERS.has(ident.name)) {
        pos = afterIdent;
        continue;
      }

      if (JS_PARAM_CHAIN_MODIFIERS.has(ident.name)) {
        const paramStart = skipOptionalTsGenericArgs(codeText, afterIdent);
        if (codeText[paramStart] === "(") {
          const closed = skipBalancedParensInCode(codeText, paramStart);
          if (closed < 0) break;
          pos = skipWhitespace(codeText, closed);
          continue;
        }
        if (codeText[paramStart] === "`") {
          const closed = skipTemplateLiteralInCode(codeText, paramStart);
          if (closed < 0) break;
          pos = skipWhitespace(codeText, closed);
          continue;
        }
      }

      break;
    }
  }
  return matches;
}

const JS_SUBTEST_RUNNER_METHODS = new Set(["test", "describe", "suite"]);

function findMatchingDelimiterInCode(codeText, openIdx, openCh, closeCh) {
  let depth = 1;
  let pos = openIdx + 1;
  while (pos < codeText.length && depth > 0) {
    const ch = codeText[pos];
    if (ch === "`") {
      const nextPos = skipTemplateLiteralInCode(codeText, pos);
      if (nextPos < 0) return -1;
      pos = nextPos;
      continue;
    }
    if (ch === openCh) depth += 1;
    else if (ch === closeCh) depth -= 1;
    if (depth === 0) return pos;
    pos += 1;
  }
  return -1;
}

function splitTopLevelDelimitedRanges(codeText, openIdx, closeIdx) {
  const ranges = [];
  let segStart = openIdx + 1;
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  let pos = openIdx + 1;
  while (pos < closeIdx) {
    const ch = codeText[pos];
    if (ch === "`") {
      const nextPos = skipTemplateLiteralInCode(codeText, pos);
      if (nextPos < 0 || nextPos > closeIdx) break;
      pos = nextPos;
      continue;
    }
    if (ch === "(") parenDepth += 1;
    else if (ch === ")" && parenDepth > 0) parenDepth -= 1;
    else if (ch === "{") braceDepth += 1;
    else if (ch === "}" && braceDepth > 0) braceDepth -= 1;
    else if (ch === "[") bracketDepth += 1;
    else if (ch === "]" && bracketDepth > 0) bracketDepth -= 1;
    else if (ch === "," && parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
      ranges.push({ start: segStart, end: pos });
      segStart = pos + 1;
    }
    pos += 1;
  }
  if (segStart <= closeIdx) {
    ranges.push({ start: segStart, end: closeIdx });
  }
  return ranges;
}

const JS_OPTION_SKIP_KEYS = new Map([
  ["skip", { kind: "option-skip", token: "{ skip:" }],
  ["todo", { kind: "todo-skip", token: "{ todo:" }],
  ["only", { kind: "focused-test", token: "{ only:" }],
]);

function extractObjectPropertyKeyName(rawKey) {
  const trimmed = rawKey.trim();
  if (!trimmed) return "";
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function findJsAnchoredOptionSkipMatches(codeText, normalizedText = codeText) {
  const matches = [];
  const rootRe = /(?<![.\w$])(test|it|describe|suite|context|specify|t)\b/g;
  let m;
  while ((m = rootRe.exec(codeText)) !== null) {
    const rootName = m[1];
    let pos = skipWhitespace(codeText, m.index + m[0].length);
    let validRunnerHead = rootName !== "t";

    while (pos < codeText.length && codeText[pos] === ".") {
      pos = skipWhitespace(codeText, pos + 1);
      const ident = readIdentAt(codeText, pos);
      if (!ident) {
        validRunnerHead = false;
        break;
      }
      const afterIdent = skipWhitespace(codeText, ident.end);

      if (!validRunnerHead) {
        if (JS_SUBTEST_RUNNER_METHODS.has(ident.name)) {
          validRunnerHead = true;
          pos = afterIdent;
          continue;
        }
        break;
      }

      if (JS_CHAIN_MODIFIERS.has(ident.name)) {
        pos = afterIdent;
        continue;
      }

      if (JS_PARAM_CHAIN_MODIFIERS.has(ident.name)) {
        const paramStart = skipOptionalTsGenericArgs(codeText, afterIdent);
        if (codeText[paramStart] === "(") {
          const closed = skipBalancedParensInCode(codeText, paramStart);
          if (closed < 0) {
            validRunnerHead = false;
            break;
          }
          pos = skipWhitespace(codeText, closed);
          continue;
        }
        if (codeText[paramStart] === "`") {
          const closed = skipTemplateLiteralInCode(codeText, paramStart);
          if (closed < 0) {
            validRunnerHead = false;
            break;
          }
          pos = skipWhitespace(codeText, closed);
          continue;
        }
      }

      validRunnerHead = false;
      break;
    }

    pos = skipOptionalTsGenericArgs(codeText, pos);
    if (!validRunnerHead || codeText[pos] !== "(") continue;
    const callCloseIdx = findMatchingDelimiterInCode(codeText, pos, "(", ")");
    if (callCloseIdx < 0) continue;

    const argRanges = splitTopLevelDelimitedRanges(codeText, pos, callCloseIdx);
    for (const arg of argRanges) {
      const argStart = skipWhitespace(codeText, arg.start);
      if (argStart >= arg.end || codeText[argStart] !== "{") continue;
      const objCloseIdx = findMatchingDelimiterInCode(codeText, argStart, "{", "}");
      if (objCloseIdx < 0 || objCloseIdx >= arg.end) continue;
      const trailing = codeText.slice(objCloseIdx + 1, arg.end).trim();
      if (trailing && !/^(?:as|satisfies)\b/.test(trailing)) continue;

      const entries = splitTopLevelDelimitedRanges(codeText, argStart, objCloseIdx);
      for (const entry of entries) {
        const propStart = skipWhitespace(codeText, entry.start);
        if (propStart >= entry.end) continue;
        const propCodeSlice = codeText.slice(propStart, entry.end);
        const colonRel = propCodeSlice.indexOf(":");
        if (colonRel >= 0) {
          const keyName = extractObjectPropertyKeyName(
            normalizedText.slice(propStart, propStart + colonRel),
          );
          const rule = JS_OPTION_SKIP_KEYS.get(keyName);
          if (!rule) continue;
          const valueText = propCodeSlice.slice(colonRel + 1).trim();
          if (valueText && !/^false$/.test(valueText)) {
            const propEnd = entry.end - 1;
            matches.push({
              startIndex: propStart,
              endIndex: Math.max(propStart, propEnd),
              kind: rule.kind,
              token: rule.token,
            });
          }
        } else {
          const shorthandName = propCodeSlice.trim();
          const rule = JS_OPTION_SKIP_KEYS.get(shorthandName);
          if (rule) {
            matches.push({
              startIndex: propStart,
              endIndex: propStart + shorthandName.length - 1,
              kind: rule.kind,
              token: rule.token,
            });
          }
        }
      }
    }
  }
  return matches;
}

const PY_CODE_RULES = [
  { kind: "conditional-skip", token: "pytest.skip(", regex: /\bpytest\.skip\s*\(/g },
  { kind: "expected-fail", token: "pytest.xfail(", regex: /\bpytest\.xfail\s*\(/g },
  { kind: "decorator-skip", token: "@pytest.mark.skip", regex: /@pytest\.mark\.skip(?:if)?\b/g },
  { kind: "module-skip", token: "pytest.mark.skip", regex: /(?<!@)\bpytest\.mark\.skip(?:if)?\b/g },
  { kind: "expected-fail", token: "@pytest.mark.xfail", regex: /(?:@|\b)pytest\.mark\.xfail\b/g },
  { kind: "decorator-skip", token: "@unittest.skip", regex: /@\s*unittest\.skip(?:If|Unless)?\b/g },
  {
    kind: "expected-fail",
    token: "@unittest.expectedFailure",
    regex: /@\s*unittest\.expectedFailure\b/g,
  },
  { kind: "runtime-skip", token: "unittest.SkipTest", regex: /\bunittest\.SkipTest\b/g },
  { kind: "runtime-skip", token: "self.skipTest(", regex: /\b(?:self|cls)\.skipTest\s*\(/g },
];

const RS_CODE_RULES = [
  { kind: "attribute-skip", token: "#[ignore]", regex: /#\[\s*ignore\b/g },
  {
    kind: "conditional-skip",
    token: "#[cfg_attr(..., ignore)]",
    regex: /#\[\s*cfg_attr\s*\([^\]]*\bignore\b[^\]]*\)\s*\]/g,
  },
];

const SWIFT_CODE_RULES = [
  { kind: "runtime-skip", token: "XCTSkip(", regex: /\bXCTSkip\s*\(/g },
];

function findSwiftAnchoredDisabledMatches(codeText) {
  const matches = [];
  const headRe = /@(?:Test|Suite)\s*\(/g;
  let m;
  while ((m = headRe.exec(codeText)) !== null) {
    const openIdx = m.index + m[0].length - 1;
    let depth = 1;
    let pos = openIdx + 1;
    while (pos < codeText.length && depth > 0) {
      if (codeText[pos] === "(") depth += 1;
      else if (codeText[pos] === ")") depth -= 1;
      pos += 1;
    }
    const attrSlice = codeText.slice(openIdx, pos);
    const disabledRe = /(?:(?<![\w)\]])\.disabled|\b(?:Testing\.)?ConditionTrait\.disabled)\b/g;
    let dm;
    while ((dm = disabledRe.exec(attrSlice)) !== null) {
      matches.push({
        startIndex: m.index,
        endIndex: openIdx + dm.index + dm[0].length - 1,
        disabledIndex: openIdx + dm.index,
        kind: "anchored-disabled",
        token: "@Test/@Suite(.disabled)",
      });
    }
    const enabledIfRe =
      /(?:(?<![\w)\]])\.enabled|\b(?:Testing\.)?ConditionTrait\.enabled)\s*\(\s*if\s*:/g;
    let em;
    while ((em = enabledIfRe.exec(attrSlice)) !== null) {
      matches.push({
        startIndex: m.index,
        endIndex: openIdx + em.index + em[0].length - 1,
        disabledIndex: openIdx + em.index,
        kind: "conditional-skip",
        token: "@Test/@Suite(.enabled(if:))",
      });
    }
  }
  return matches;
}

const GO_TEST_CODE_RULES = [
  { kind: "runtime-skip", token: "t.Skip(", regex: /(?<![.\w])(?:t|b|f|tb)\.Skip(?:f|Now)?\s*\(/g },
];

const GO_DEFAULT_TESTING_HANDLES = new Set(["t", "b", "f", "tb"]);

function findGoDeclaredTestingHandleSkipMatches(codeText) {
  const matches = [];
  const funcRe = /\bfunc\b/g;
  let fm;
  while ((fm = funcRe.exec(codeText)) !== null) {
    let pos = skipWhitespace(codeText, fm.index + fm[0].length);
    let paramOpen = -1;
    let paramClose = -1;

    if (codeText[pos] === "(") {
      const close1 = findMatchingDelimiterInCode(codeText, pos, "(", ")");
      if (close1 < 0) continue;
      const after1 = skipWhitespace(codeText, close1 + 1);
      const maybeMethod = readIdentAt(codeText, after1);
      if (maybeMethod) {
        let afterMethod = skipWhitespace(codeText, maybeMethod.end);
        if (codeText[afterMethod] === "[") {
          const closeBracket = findMatchingDelimiterInCode(codeText, afterMethod, "[", "]");
          if (closeBracket > 0) afterMethod = skipWhitespace(codeText, closeBracket + 1);
        }
        if (codeText[afterMethod] === "(") {
          paramOpen = afterMethod;
          paramClose = findMatchingDelimiterInCode(codeText, paramOpen, "(", ")");
        }
      }
      if (paramOpen < 0) {
        paramOpen = pos;
        paramClose = close1;
      }
    } else {
      const fnName = readIdentAt(codeText, pos);
      if (!fnName) continue;
      let afterName = skipWhitespace(codeText, fnName.end);
      if (codeText[afterName] === "[") {
        const closeBracket = findMatchingDelimiterInCode(codeText, afterName, "[", "]");
        if (closeBracket > 0) afterName = skipWhitespace(codeText, closeBracket + 1);
      }
      if (codeText[afterName] !== "(") continue;
      paramOpen = afterName;
      paramClose = findMatchingDelimiterInCode(codeText, paramOpen, "(", ")");
    }
    if (paramOpen < 0 || paramClose < 0) continue;

    const paramRanges = splitTopLevelDelimitedRanges(codeText, paramOpen, paramClose);
    const testingHandles = [];
    let pendingNames = [];
    for (const pr of paramRanges) {
      const seg = codeText.slice(pr.start, pr.end).trim();
      if (!seg) continue;
      const bareName = /^([A-Za-z_]\w*)$/.exec(seg);
      if (bareName) {
        pendingNames.push(bareName[1]);
        continue;
      }
      const typedParam = /^([A-Za-z_]\w*)\s+([\s\S]+)$/.exec(seg);
      if (typedParam) {
        const typeStr = typedParam[2].trim();
        if (/^\*?\s*testing\.(?:T|B|F|TB)\b/.test(typeStr)) {
          for (const n of [...pendingNames, typedParam[1]]) {
            if (n !== "_" && !GO_DEFAULT_TESTING_HANDLES.has(n)) {
              testingHandles.push(n);
            }
          }
        }
        pendingNames = [];
      } else {
        pendingNames = [];
      }
    }
    if (testingHandles.length === 0) continue;

    // Locate function body '{ ... }'
    let bodyStart = -1;
    let p = paramClose + 1;
    let pDepth = 0;
    while (p < codeText.length) {
      const ch = codeText[p];
      if (ch === "(") pDepth += 1;
      else if (ch === ")" && pDepth > 0) pDepth -= 1;
      else if (ch === "{" && pDepth === 0) {
        bodyStart = p;
        break;
      } else if (ch === ";" && pDepth === 0) {
        break;
      }
      p += 1;
    }
    if (bodyStart < 0) continue;
    const bodyEnd = findMatchingDelimiterInCode(codeText, bodyStart, "{", "}");
    const effectiveEnd = bodyEnd >= 0 ? bodyEnd : codeText.length;
    const bodySlice = codeText.slice(bodyStart, effectiveEnd);
    const uniqueHandles = [...new Set(testingHandles)];
    const callRe = new RegExp(`(?<![.\\w])(?:${uniqueHandles.join("|")})\\.Skip(?:f|Now)?\\s*\\(`, "g");
    let cm;
    while ((cm = callRe.exec(bodySlice)) !== null) {
      matches.push({
        startIndex: bodyStart + cm.index,
        endIndex: bodyStart + cm.index + Math.max(0, cm[0].length - 1),
        kind: "runtime-skip",
        token: "t.Skip(",
      });
    }
  }
  return matches;
}

function isCppTestFile(filePath) {
  const norm = filePath.replaceAll("\\", "/");
  return (
    /(?:^|\/)(?:tests?|__tests__|e2e|unit_tests?|spec)\//i.test(norm) ||
    /(?:^|\/)(?:test_[^/]+|[^/]+(?:_test|_tests|-test|-tests|\.test|\.tests|Test|Tests))\.(?:c|cc|cpp|cxx|h|hpp)$/i.test(
      norm,
    )
  );
}

const CPP_TEST_CODE_RULES = [
  { kind: "disabled-test", token: "DISABLED_", regex: /\bDISABLED_/g },
  { kind: "runtime-skip", token: "GTEST_SKIP(", regex: /\bGTEST_SKIP\s*\(/g },
  { kind: "runtime-skip", token: "SKIP(", regex: /(?<![.\w>])SKIP\s*\(/g },
];

const CPP_PROD_CODE_RULES = [
  { kind: "runtime-skip", token: "GTEST_SKIP(", regex: /\bGTEST_SKIP\s*\(/g },
  {
    kind: "disabled-test",
    token: "DISABLED_",
    regex: /\b(?:TYPED_)?TEST(?:_[A-Z]+)?\s*\([^,]+,\s*DISABLED_\w*/g,
  },
];

function scanSingleFile(fileLabel, rawText, lang, allowedLines, scopePath = fileLabel) {
  const { normalizedText, codeText, commentText } = lexSource(rawText, lang, {
    isJsx: lang === "js" && isJsxFile(scopePath),
  });
  const rawLines = normalizedText.split("\n");
  const lineStarts = buildLineStarts(normalizedText);
  const findings = [];
  const seen = new Set();

  const recordMatches = (haystack, rules) => {
    for (const rule of rules) {
      rule.regex.lastIndex = 0;
      let match;
      while ((match = rule.regex.exec(haystack)) !== null) {
        const startLine = lineNumberAt(lineStarts, match.index);
        const endLine = lineNumberAt(lineStarts, match.index + Math.max(0, match[0].length - 1));
        let matchedLine = null;
        if (allowedLines === null) {
          matchedLine = startLine;
        } else {
          for (let ln = startLine; ln <= endLine; ln += 1) {
            if (allowedLines.has(ln)) {
              matchedLine = ln;
              break;
            }
          }
        }
        if (matchedLine === null) continue;
        const key = `${matchedLine}:${rule.token}:${match.index}`;
        if (seen.has(key)) continue;
        seen.add(key);
        findings.push({
          file: fileLabel,
          line: matchedLine,
          kind: rule.kind,
          token: rule.token,
          excerpt: (rawLines[matchedLine - 1] ?? "").trim().slice(0, 140),
        });
      }
    }
  };

  if (lang === "js") {
    if (isJsTestFile(scopePath)) {
      for (const hit of findJsAnchoredSkipMatches(codeText)) {
        const startLine = lineNumberAt(lineStarts, hit.startIndex);
        const methodLine = lineNumberAt(lineStarts, hit.methodIndex);
        const endLine = lineNumberAt(lineStarts, hit.endIndex);
        let matchedLine = null;
        if (allowedLines === null) {
          matchedLine = methodLine;
        } else {
          for (let ln = startLine; ln <= endLine; ln += 1) {
            if (allowedLines.has(ln)) {
              matchedLine = ln;
              break;
            }
          }
        }
        if (matchedLine === null) continue;
        const key = `${matchedLine}:${hit.token}:${hit.methodIndex}`;
        if (seen.has(key)) continue;
        seen.add(key);
        findings.push({
          file: fileLabel,
          line: matchedLine,
          kind: hit.kind,
          token: hit.token,
          excerpt: (rawLines[matchedLine - 1] ?? "").trim().slice(0, 140),
        });
      }
      for (const hit of findJsAnchoredOptionSkipMatches(codeText, normalizedText)) {
        const startLine = lineNumberAt(lineStarts, hit.startIndex);
        const endLine = lineNumberAt(lineStarts, hit.endIndex);
        let matchedLine = null;
        if (allowedLines === null) {
          matchedLine = startLine;
        } else {
          for (let ln = startLine; ln <= endLine; ln += 1) {
            if (allowedLines.has(ln)) {
              matchedLine = ln;
              break;
            }
          }
        }
        if (matchedLine === null) continue;
        const key = `${matchedLine}:${hit.token}:${hit.startIndex}`;
        if (seen.has(key)) continue;
        seen.add(key);
        findings.push({
          file: fileLabel,
          line: matchedLine,
          kind: hit.kind,
          token: hit.token,
          excerpt: (rawLines[matchedLine - 1] ?? "").trim().slice(0, 140),
        });
      }
      recordMatches(codeText, JS_DIRECT_SKIP_RULES);
    }
    const commentRules = isTsTypeTestFile(scopePath)
      ? JS_COMMENT_RULES.filter((r) => r.token !== "@ts-expect-error")
      : JS_COMMENT_RULES;
    recordMatches(commentText, commentRules);
  } else if (lang === "py") {
    recordMatches(codeText, PY_CODE_RULES);
  } else if (lang === "rs") {
    recordMatches(codeText, RS_CODE_RULES);
  } else if (lang === "swift") {
    recordMatches(codeText, SWIFT_CODE_RULES);
    for (const hit of findSwiftAnchoredDisabledMatches(codeText)) {
      const startLine = lineNumberAt(lineStarts, hit.startIndex);
      const disabledLine = lineNumberAt(lineStarts, hit.disabledIndex);
      let matchedLine = null;
      if (allowedLines === null) {
        matchedLine = disabledLine;
      } else {
        for (let ln = startLine; ln <= disabledLine; ln += 1) {
          if (allowedLines.has(ln)) {
            matchedLine = ln;
            break;
          }
        }
      }
      if (matchedLine === null) continue;
      const key = `${matchedLine}:${hit.token}:${hit.disabledIndex}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push({
        file: fileLabel,
        line: matchedLine,
        kind: hit.kind,
        token: hit.token,
        excerpt: (rawLines[matchedLine - 1] ?? "").trim().slice(0, 140),
      });
    }
  } else if (lang === "go" && /_test\.go$/i.test(scopePath)) {
    recordMatches(codeText, GO_TEST_CODE_RULES);
    for (const hit of findGoDeclaredTestingHandleSkipMatches(codeText)) {
      const startLine = lineNumberAt(lineStarts, hit.startIndex);
      const endLine = lineNumberAt(lineStarts, hit.endIndex);
      let matchedLine = null;
      if (allowedLines === null) {
        matchedLine = startLine;
      } else {
        for (let ln = startLine; ln <= endLine; ln += 1) {
          if (allowedLines.has(ln)) {
            matchedLine = ln;
            break;
          }
        }
      }
      if (matchedLine === null) continue;
      const key = `${matchedLine}:${hit.token}:${hit.startIndex}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push({
        file: fileLabel,
        line: matchedLine,
        kind: hit.kind,
        token: hit.token,
        excerpt: (rawLines[matchedLine - 1] ?? "").trim().slice(0, 140),
      });
    }
  } else if (lang === "cpp") {
    recordMatches(codeText, isCppTestFile(scopePath) ? CPP_TEST_CODE_RULES : CPP_PROD_CODE_RULES);
  }

  return findings;
}

function unquoteGitDiffPath(rawTarget) {
  let target = rawTarget.replace(/\r$/, "").replace(/\t$/, "");
  if (target.startsWith('"') && target.endsWith('"') && target.length >= 2) {
    const inner = target.slice(1, -1);
    const bytes = [];
    for (let i = 0; i < inner.length; i += 1) {
      const ch = inner[i];
      if (ch === "\\" && i + 1 < inner.length) {
        const next = inner[i + 1];
        if (next >= "0" && next <= "7" && i + 3 < inner.length && /^[0-7]{3}$/.test(inner.slice(i + 1, i + 4))) {
          bytes.push(parseInt(inner.slice(i + 1, i + 4), 8));
          i += 3;
          continue;
        }
        const escMap = { '"': 34, "\\": 92, n: 10, r: 13, t: 9, b: 8, f: 12, a: 7, v: 11 };
        if (Object.hasOwn(escMap, next)) {
          bytes.push(escMap[next]);
          i += 1;
          continue;
        }
      }
      for (const byte of Buffer.from(ch, "utf8")) {
        bytes.push(byte);
      }
    }
    target = Buffer.from(bytes).toString("utf8");
  }
  return target;
}

function parseAddedLinesByFile(diffText) {
  const addedByFile = new Map();
  const lines = diffText.replace(/\r\n/g, "\n").split("\n");
  let currentFile = null;
  let newLineNo = 0;
  let remainingOld = 0;
  let remainingNew = 0;

  for (const line of lines) {
    if (remainingOld > 0 || remainingNew > 0) {
      if (line.startsWith("+")) {
        if (currentFile && newLineNo > 0) {
          let set = addedByFile.get(currentFile);
          if (!set) {
            set = new Set();
            addedByFile.set(currentFile, set);
          }
          set.add(newLineNo);
        }
        newLineNo += 1;
        if (remainingNew > 0) remainingNew -= 1;
        continue;
      }
      if (line.startsWith("-")) {
        if (remainingOld > 0) remainingOld -= 1;
        continue;
      }
      if (line.startsWith(" ")) {
        newLineNo += 1;
        if (remainingOld > 0) remainingOld -= 1;
        if (remainingNew > 0) remainingNew -= 1;
        continue;
      }
      if (line.startsWith("\\")) {
        // "\ No newline at end of file" does not consume hunk line counts
        continue;
      }
      // Unexpected non-hunk line terminates hunk body safely
      remainingOld = 0;
      remainingNew = 0;
    }

    if (line.startsWith("diff --git ")) {
      currentFile = null;
      newLineNo = 0;
      remainingOld = 0;
      remainingNew = 0;
      continue;
    }
    if (line.startsWith("--- ")) {
      continue;
    }
    if (line.startsWith("+++ ")) {
      const rawTarget = line.slice(4).trim();
      if (rawTarget === "/dev/null") {
        currentFile = null;
      } else {
        const unquoted = unquoteGitDiffPath(line.slice(4));
        currentFile = unquoted.startsWith("b/") ? unquoted.slice(2) : unquoted;
      }
      newLineNo = 0;
      continue;
    }
    if (line.startsWith("@@ ")) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (m) {
        remainingOld = m[2] !== undefined ? Number(m[2]) : 1;
        newLineNo = Number(m[3]);
        remainingNew = m[4] !== undefined ? Number(m[4]) : 1;
      } else {
        newLineNo = 0;
        remainingOld = 0;
        remainingNew = 0;
      }
      continue;
    }
  }
  return addedByFile;
}

function runTier2GitDiff(repoDir, baseRef, { workingTree = false } = {}) {
  const diffCommonArgs = [
    "-c",
    "core.quotepath=false",
    "-c",
    "diff.noprefix=false",
    "-c",
    "diff.mnemonicPrefix=false",
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "-U0",
    "--no-color",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "--end-of-options",
  ];
  let diffRes;
  if (workingTree) {
    const targetBase = baseRef ? resolveMergeBaseCommit(repoDir, baseRef) : "HEAD";
    diffRes = runGit(repoDir, [...diffCommonArgs, targetBase, "--"]);
    if (diffRes.status !== 0) {
      throw new Error(`git diff failed for base ref "${baseRef ?? "HEAD"}": ${diffRes.stderr.trim()}`);
    }
  } else {
    const mergeBaseSha = resolveMergeBaseCommit(repoDir, baseRef);
    diffRes = runGit(repoDir, [...diffCommonArgs, mergeBaseSha, "HEAD", "--"]);
    if (diffRes.status !== 0) {
      throw new Error(`git diff failed for base ref "${baseRef}": ${diffRes.stderr.trim()}`);
    }
  }

  const addedByFile = parseAddedLinesByFile(diffRes.stdout);
  if (workingTree) {
    const untrackedRes = runGit(repoDir, [
      "-c",
      "core.quotepath=false",
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
    ]);
    if (untrackedRes.status === 0 && untrackedRes.stdout) {
      for (const relPath of untrackedRes.stdout.split("\0")) {
        if (relPath && !addedByFile.has(relPath)) {
          addedByFile.set(relPath, null);
        }
      }
    }
  }

  const scannedFiles = [];
  const unsupportedFiles = [];
  const findings = [];

  for (const [relPath, addedLines] of [...addedByFile.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const ext = extname(relPath).toLowerCase();
    const lang = EXTENSION_LANGUAGE.get(ext);
    if (!lang) {
      unsupportedFiles.push(relPath);
      continue;
    }
    let content = null;
    if (workingTree) {
      const absPath = resolve(repoDir, relPath);
      if (existsSync(absPath)) {
        content = readFileSync(absPath, "utf8");
      }
    } else {
      const showRes = runGit(repoDir, ["show", "--end-of-options", `HEAD:${relPath}`]);
      if (showRes.status === 0) {
        content = showRes.stdout;
      } else {
        const absPath = resolve(repoDir, relPath);
        if (existsSync(absPath)) {
          content = readFileSync(absPath, "utf8");
        }
      }
    }
    if (content === null) continue;
    scannedFiles.push(relPath);
    findings.push(...scanSingleFile(relPath, content, lang, addedLines));
  }

  return { scannedFiles, unsupportedFiles, findings };
}

function runTier2Files(repoDir, filesCsv) {
  const rawList = filesCsv
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (rawList.length === 0) {
    throw new Error("--files requires at least one file path");
  }

  const scannedFiles = [];
  const unsupportedFiles = [];
  const findings = [];

  for (const rawPath of rawList) {
    const absPath = isAbsolute(rawPath) ? rawPath : resolve(repoDir, rawPath);
    if (!existsSync(absPath)) {
      throw new Error(`File not found: ${rawPath}`);
    }
    const ext = extname(absPath).toLowerCase();
    const lang = EXTENSION_LANGUAGE.get(ext);
    if (!lang) {
      unsupportedFiles.push(rawPath);
      continue;
    }
    scannedFiles.push(rawPath);
    const content = readFileSync(absPath, "utf8");
    const rel = relative(repoDir, absPath).replaceAll("\\", "/");
    const scopePath = rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : rawPath;
    findings.push(...scanSingleFile(rawPath, content, lang, null, scopePath));
  }

  return { scannedFiles, unsupportedFiles, findings };
}

function formatTextReport(result) {
  const lines = [];
  lines.push(`floor-guard: ${result.ok ? "PASS" : "FAIL"} (exit ${result.exitCode})`);
  if (result.tier1) {
    lines.push(
      `  Tier 1 (${result.tier1.format}): base=${result.tier1.baseCount}, head=${result.tier1.headCount}, dropped=${result.tier1.droppedIds.length}`,
    );
    for (const id of result.tier1.droppedIds) {
      lines.push(`    - dropped test ID: ${id}`);
    }
    if (result.tier1.qualityChangeTrailerChecked) {
      lines.push(`    - Quality-change trailer found: ${result.tier1.qualityChangeTrailerFound}`);
      if (result.tier1.approvalNote) {
        lines.push(`    - Note: ${result.tier1.approvalNote}`);
      }
    }
  }
  if (Array.isArray(result.activeQuarantines) || Array.isArray(result.expiredQuarantines)) {
    lines.push(
      `  Quarantine: active=${result.activeQuarantines?.length ?? 0}, expired=${result.expiredQuarantines?.length ?? 0}`,
    );
  }
  if (result.tier2) {
    lines.push(
      `  Tier 2 (${result.tier2.source}): scanned=${result.tier2.scannedFiles.length}, findings=${result.tier2.findings.length}, allowed=${result.tier2.allowNewSkips}, unsupported=${result.tier2.unsupportedFiles.length}`,
    );
    for (const f of result.tier2.findings) {
      lines.push(`    - ${f.file}:${f.line} [${f.kind}] ${f.token} :: ${f.excerpt}`);
    }
    if (result.tier2.unsupportedFiles.length > 0) {
      lines.push(`    - unsupported files: ${result.tier2.unsupportedFiles.join(", ")}`);
    }
  }
  for (const err of result.errors) {
    lines.push(`  ERROR: ${err}`);
  }
  return `${lines.join("\n")}\n`;
}

function flushAndExit(text, code, stream = process.stdout) {
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    stream.removeListener("error", onError);
    process.exit(code);
  };
  const onError = () => {
    finish();
  };
  stream.once("error", onError);
  let writeDone = false;
  let needsDrain = false;
  const ok = stream.write(text, "utf8", () => {
    writeDone = true;
    if (!needsDrain) {
      finish();
    }
  });
  if (!ok) {
    needsDrain = true;
    if (writeDone) {
      finish();
    } else {
      stream.once("drain", finish);
    }
  }
}

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      strict: true,
      allowPositionals: false,
      options: {
        repo: { type: "string" },
        base: { type: "string" },
        "working-tree": { type: "boolean", default: false },
        files: { type: "string" },
        "base-report": { type: "string" },
        "head-report": { type: "string" },
        "report-format": { type: "string", default: "auto" },
        "quarantine-file": { type: "string" },
        "allow-new-skips": { type: "string", default: "0" },
        "quality-change-trailer": { type: "boolean", default: false },
        format: { type: "string", default: "json" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    return flushAndExit(`Usage error: ${err.message}\n`, 2, process.stderr);
  }

  const opts = parsed.values;
  if (opts.help) {
    return flushAndExit(HELP_TEXT, 0, process.stdout);
  }

  const format = opts.format;
  if (format !== "json" && format !== "text") {
    return flushAndExit(`Usage error: --format must be "json" or "text" (got "${format}")\n`, 2, process.stderr);
  }

  const reportFormat = opts["report-format"];
  if (!["auto", "junit", "ctrf", "go-json"].includes(reportFormat)) {
    return flushAndExit(
      `Usage error: --report-format must be auto, junit, ctrf, or go-json (got "${reportFormat}")\n`,
      2,
      process.stderr,
    );
  }

  const rawAllowNewSkips = opts["allow-new-skips"];
  if (typeof rawAllowNewSkips !== "string" || !/^\d+$/.test(rawAllowNewSkips)) {
    return flushAndExit(
      `Usage error: --allow-new-skips must be a non-negative integer (got "${rawAllowNewSkips}")\n`,
      2,
      process.stderr,
    );
  }
  const allowNewSkips = Number(rawAllowNewSkips);
  if (!Number.isSafeInteger(allowNewSkips) || allowNewSkips < 0) {
    return flushAndExit(
      `Usage error: --allow-new-skips must be a non-negative integer (got "${rawAllowNewSkips}")\n`,
      2,
      process.stderr,
    );
  }

  const hasBaseReport = typeof opts["base-report"] === "string";
  const hasHeadReport = typeof opts["head-report"] === "string";
  if (hasBaseReport !== hasHeadReport) {
    return flushAndExit(
      "Usage error: --base-report and --head-report must be provided together\n",
      2,
      process.stderr,
    );
  }

  const hasTier1 = hasBaseReport && hasHeadReport;
  const hasFiles = typeof opts.files === "string";
  const hasBaseRef = typeof opts.base === "string";
  const workingTree = Boolean(opts["working-tree"]);
  const hasQuarantineFile = typeof opts["quarantine-file"] === "string";
  if (hasQuarantineFile && !opts["quarantine-file"].trim()) {
    return flushAndExit("Usage error: --quarantine-file must not be empty\n", 2, process.stderr);
  }
  if (hasBaseRef) {
    try {
      validateBaseRefSyntax(opts.base);
    } catch (err) {
      return flushAndExit(`Usage error: ${err.message}\n`, 2, process.stderr);
    }
  }
  if (!hasTier1 && !hasFiles && !hasBaseRef && !workingTree && !hasQuarantineFile) {
    return flushAndExit(
      "Usage error: provide --base <ref>, --working-tree, --files <csv>, --quarantine-file <path>, or --base-report <path> --head-report <path>\n",
      2,
      process.stderr,
    );
  }

  const repoDir = resolve(opts.repo ?? process.cwd());
  if (typeof opts.repo === "string") {
    if (!opts.repo.trim()) {
      return flushAndExit("Usage error: --repo must not be empty\n", 2, process.stderr);
    }
    let repoStat;
    try {
      repoStat = statSync(repoDir);
    } catch {
      return flushAndExit(
        `Usage error: --repo directory does not exist: "${opts.repo}"\n`,
        2,
        process.stderr,
      );
    }
    if (!repoStat.isDirectory()) {
      return flushAndExit(
        `Usage error: --repo is not a directory: "${opts.repo}"\n`,
        2,
        process.stderr,
      );
    }
  }

  const errors = [];
  let tier1 = null;
  let tier2 = null;
  let quarantineState = null;

  try {
    if (hasQuarantineFile) {
      const quarantinePath = isAbsolute(opts["quarantine-file"])
        ? opts["quarantine-file"]
        : resolve(repoDir, opts["quarantine-file"]);
      quarantineState = loadQuarantineFile(quarantinePath);
      if (quarantineState.expiredQuarantines.length > 0) {
        errors.push(
          `Expired quarantine entry(ies) (${quarantineState.expiredQuarantines.length}): ${quarantineState.expiredQuarantines.map((q) => `${q.id} (expired ${q.expires})`).join(", ")}`,
        );
      }
    }

    if (hasTier1) {
      const baseReportPath = isAbsolute(opts["base-report"])
        ? opts["base-report"]
        : resolve(repoDir, opts["base-report"]);
      const headReportPath = isAbsolute(opts["head-report"])
        ? opts["head-report"]
        : resolve(repoDir, opts["head-report"]);

      const baseParsed = parseReportFile(baseReportPath, reportFormat);
      const headParsed = parseReportFile(headReportPath, reportFormat === "auto" ? baseParsed.format : reportFormat);

      const droppedIds = [...baseParsed.ids].filter((id) => !headParsed.ids.has(id)).sort();
      const addedIds = [...headParsed.ids].filter((id) => !baseParsed.ids.has(id)).sort();

      const activeQuarantineIds = new Set(
        (quarantineState?.activeQuarantines ?? []).map((q) => q.id),
      );
      const quarantinedDroppedIds = droppedIds.filter((id) => activeQuarantineIds.has(id));
      const nonQuarantinedDroppedIds = droppedIds.filter((id) => !activeQuarantineIds.has(id));

      const trailerChecked = Boolean(opts["quality-change-trailer"]);
      const trailerInfo = trailerChecked
        ? checkQualityChangeTrailer(repoDir, opts.base ?? null, nonQuarantinedDroppedIds)
        : {
            found: false,
            scopeBound: false,
            scopes: [],
            coveredAll: false,
            uncoveredDroppedIds: [...nonQuarantinedDroppedIds],
          };
      const trailerFound = trailerInfo.found;

      tier1 = {
        format: baseParsed.format,
        baseCount: baseParsed.ids.size,
        headCount: headParsed.ids.size,
        droppedIds,
        addedIds,
        qualityChangeTrailerChecked: trailerChecked,
        qualityChangeTrailerFound: trailerFound,
        ...(trailerChecked
          ? {
              qualityChangeScopeBound: trailerInfo.scopeBound,
              qualityChangeScopes: trailerInfo.scopes,
              uncoveredDroppedIds: trailerInfo.uncoveredDroppedIds,
              approvalNote: QUALITY_CHANGE_APPROVAL_NOTE,
            }
          : {}),
        ...(quarantineState
          ? {
              quarantinedDroppedIds,
              activeQuarantines: quarantineState.activeQuarantines,
              expiredQuarantines: quarantineState.expiredQuarantines,
            }
          : {}),
      };

      if (
        nonQuarantinedDroppedIds.length > 0 &&
        !(trailerChecked && trailerFound && trailerInfo.coveredAll)
      ) {
        const missingIds =
          trailerChecked && trailerFound && trailerInfo.scopeBound
            ? trailerInfo.uncoveredDroppedIds
            : nonQuarantinedDroppedIds;
        errors.push(`Dropped ${missingIds.length} test ID(s): ${missingIds.join(", ")}`);
      }
    }

    if (hasFiles || hasBaseRef || workingTree) {
      const scan = hasFiles
        ? runTier2Files(repoDir, opts.files)
        : runTier2GitDiff(repoDir, opts.base ?? null, { workingTree });
      tier2 = {
        source: hasFiles ? "files" : workingTree ? "git-working-tree" : "git-diff",
        baseRef: hasFiles ? null : (opts.base ?? "HEAD"),
        ...(workingTree && !hasFiles ? { workingTree: true } : {}),
        allowNewSkips,
        scannedFiles: scan.scannedFiles,
        unsupportedFiles: scan.unsupportedFiles,
        findings: scan.findings,
      };
      if (scan.findings.length > allowNewSkips) {
        errors.push(
          `Detected ${scan.findings.length} new skip/suppression finding(s) exceeding --allow-new-skips=${allowNewSkips}`,
        );
      }
    }
  } catch (err) {
    return flushAndExit(`Error: ${err.message}\n`, 2, process.stderr);
  }

  const ok = errors.length === 0;
  const exitCode = ok ? 0 : 1;
  const result = {
    ok,
    exitCode,
    mode: {
      tier1Reports: hasTier1,
      tier2DiffOrFiles: hasFiles || hasBaseRef || workingTree,
    },
    ...(tier1?.qualityChangeTrailerChecked ? { approvalNote: QUALITY_CHANGE_APPROVAL_NOTE } : {}),
    ...(quarantineState
      ? {
          activeQuarantines: quarantineState.activeQuarantines,
          expiredQuarantines: quarantineState.expiredQuarantines,
        }
      : {}),
    tier1,
    tier2,
    errors,
  };

  const output = format === "json" ? `${JSON.stringify(result, null, 2)}\n` : formatTextReport(result);
  return flushAndExit(output, exitCode, process.stdout);
}

main();

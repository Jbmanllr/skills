#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

const HELP_TEXT = `Usage: node skills/harness-gating/scripts/floor-guard.mjs [options]

Two-tier test floor guard:
  Tier 1 (Structured Test-ID Diff): detects dropped test IDs (BaseIDs \\ HeadIDs)
    across JUnit XML, CTRF JSON, and go test -json reports.
  Tier 2 (Comment/String-Aware Lexer): detects newly added test skips and type
    suppressions without false positives in comments, strings, or SwiftUI modifiers.

Options:
  --repo <dir>                    Repository directory (default: cwd)
  --base <ref>                    Git base ref for diff scanning (git diff -U0 <base>...HEAD)
  --files <csv>                   Comma-separated file paths to scan directly
  --base-report <path>            Baseline structured test report (Tier 1)
  --head-report <path>            Head structured test report (Tier 1)
  --report-format <fmt>           auto | junit | ctrf | go-json (default: auto)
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
]);

function sanitizedEnv() {
  const env = { ...process.env };
  for (const key of GIT_ENV_KEYS_TO_STRIP) {
    delete env[key];
  }
  return env;
}

function runGit(repoDir, args) {
  return spawnSync("git", args, {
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

function parseJunitIds(rawText) {
  const ids = new Set();
  const baseCounts = new Map();
  const len = rawText.length;
  let pos = 0;
  let hasRootMarker = false;
  let skipElement = null;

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
      const closeGt = rawText.indexOf(">", lt + 2);
      if (closeGt === -1) {
        throw new Error("Invalid JUnit XML: unterminated closing tag");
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
    } else if (lowerName === "testcase") {
      const attrs = parseXmlAttributesLinear(attrsRaw);
      const name = (attrs.name ?? "").trim();
      if (name) {
        const classname = (attrs.classname ?? "").trim();
        const baseId = classname ? `${classname}::${name}` : name;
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
    }

    pos = tagEnd + 1;
  }

  if (skipElement !== null) {
    throw new Error(`Invalid JUnit XML: unclosed <${skipElement}> element`);
  }
  if (!hasRootMarker) {
    throw new Error("Invalid JUnit XML: missing <testsuites>, <testsuite>, or <testcase> element");
  }
  return ids;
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
  for (const item of parsed.results.tests) {
    if (!item || typeof item !== "object" || typeof item.name !== "string" || !item.name.trim()) {
      throw new Error("Invalid CTRF JSON: every results.tests entry must have a non-empty string name");
    }
    ids.add(item.name.trim());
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
      (event.Action === "pass" || event.Action === "fail" || event.Action === "skip") &&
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

function matchesQualityChangeScope(testId, scopePattern) {
  const pat = String(scopePattern ?? "").trim();
  if (!pat) return false;
  if (pat === "*" || pat === testId) return true;
  if (pat.endsWith("::") && testId.startsWith(pat)) return true;
  if (pat.includes("*")) {
    const escaped = pat.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
    return new RegExp(`^${escaped}$`).test(testId);
  }
  return false;
}

function parseQualityChangeTrailers(commitMessages) {
  const trailers = [];
  const lineRe = /^\s*Quality-change(?:\(([^)]+)\))?:\s*(.+)$/gim;
  let m;
  while ((m = lineRe.exec(commitMessages)) !== null) {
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
  return trailers;
}

function checkQualityChangeTrailer(repoDir, baseRef, droppedIds = []) {
  const args = baseRef ? ["log", "--format=%B", `${baseRef}..HEAD`] : ["log", "-1", "--format=%B", "HEAD"];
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
  const hasUnscoped = trailers.some((t) => t.scopes === null);
  if (hasUnscoped) {
    return {
      found: true,
      scopeBound: false,
      scopes: [],
      coveredAll: true,
      uncoveredDroppedIds: [],
    };
  }
  const declaredScopes = [...new Set(trailers.flatMap((t) => t.scopes ?? []))].sort();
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

function lexSource(rawText, lang) {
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
  } else {
    // JS / TS family
    const templateBraceStack = [];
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
        continue;
      }
      if (ch === "`") {
        emitCode(i);
        i += 1;
        while (i < len) {
          if (text[i] === "\\" && i + 1 < len) {
            i += 2;
            continue;
          }
          if (text[i] === "`") {
            emitCode(i);
            i += 1;
            break;
          }
          if (text[i] === "$" && text[i + 1] === "{") {
            emitCode(i);
            emitCode(i + 1);
            i += 2;
            templateBraceStack.push(0);
            break;
          }
          i += 1;
        }
        continue;
      }
      if (templateBraceStack.length > 0) {
        if (ch === "{") {
          templateBraceStack[templateBraceStack.length - 1] += 1;
          emitCode(i);
          i += 1;
          continue;
        }
        if (ch === "}") {
          const depth = templateBraceStack[templateBraceStack.length - 1];
          if (depth === 0) {
            templateBraceStack.pop();
            emitCode(i);
            i += 1;
            // Resume scanning enclosing template literal
            while (i < len) {
              if (text[i] === "\\" && i + 1 < len) {
                i += 2;
                continue;
              }
              if (text[i] === "`") {
                emitCode(i);
                i += 1;
                break;
              }
              if (text[i] === "$" && text[i + 1] === "{") {
                emitCode(i);
                emitCode(i + 1);
                i += 2;
                templateBraceStack.push(0);
                break;
              }
              i += 1;
            }
            continue;
          }
          templateBraceStack[templateBraceStack.length - 1] -= 1;
        }
      }
      emitCode(i);
      i += 1;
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

const JS_OPTION_SKIP_RULES = [
  { kind: "option-skip", token: "{ skip:", regex: /\{\s*skip\s*:(?!\s*false(?:\s*[,}]|$))\s*[^},\s]/g },
];

const JS_COMMENT_RULES = [
  { kind: "type-suppression", token: "@ts-expect-error", regex: /(?:^|[\s*/])@ts-expect-error\b/g },
  { kind: "type-suppression", token: "@ts-ignore", regex: /(?:^|[\s*/])@ts-ignore\b/g },
];

const JS_ANCHORED_SKIP_METHODS = new Map([
  ["only", { kind: "focused-test", token: ".only(" }],
  ["skip", { kind: "unconditional-skip", token: ".skip(" }],
  ["skipIf", { kind: "conditional-skip", token: ".skipIf(" }],
  ["runIf", { kind: "conditional-skip", token: ".runIf(" }],
]);

const JS_ANCHORED_FIX_FAIL_METHODS = new Map([
  ["fixme", { kind: "fixme-skip", token: "test.fixme(" }],
  ["fail", { kind: "expected-fail", token: "test.fail(" }],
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
  "failing",
  "fails",
  "shuffle",
  "cb",
]);

const JS_PARAM_CHAIN_MODIFIERS = new Set(["each", "for", "extend"]);

function isJsTestFile(filePath) {
  const norm = filePath.replaceAll("\\", "/");
  return (
    /(?:^|\/)[^/]+\.(?:test|spec)\.[^/]+$/i.test(norm) ||
    /(?:^|\/)(?:__tests__|tests|test|e2e)\//i.test(norm)
  );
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
        if (codeText[afterIdent] === "(") {
          matches.push({
            startIndex: m.index,
            methodIndex: dotIdx,
            endIndex: afterIdent,
            kind: skipRule.kind,
            token: skipRule.token,
          });
          break;
        }
        // Support Jest/Vitest reversed form: test.skip.each(...) / it.only.for(...)
        if ((ident.name === "skip" || ident.name === "only") && codeText[afterIdent] === ".") {
          const nextPos = skipWhitespace(codeText, afterIdent + 1);
          const nextIdent = readIdentAt(codeText, nextPos);
          if (nextIdent && (nextIdent.name === "each" || nextIdent.name === "for")) {
            const afterNext = skipWhitespace(codeText, nextIdent.end);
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
        if (codeText[afterIdent] === "(") {
          const closed = skipBalancedParensInCode(codeText, afterIdent);
          if (closed < 0) break;
          pos = skipWhitespace(codeText, closed);
          continue;
        }
        if (codeText[afterIdent] === "`") {
          const closed = skipTemplateLiteralInCode(codeText, afterIdent);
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

const PY_CODE_RULES = [
  { kind: "conditional-skip", token: "pytest.skip(", regex: /\bpytest\.skip\s*\(/g },
  { kind: "decorator-skip", token: "@pytest.mark.skip", regex: /@pytest\.mark\.skip(?:if)?\b/g },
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
    const disabledRe = /\.disabled\s*\(/g;
    let dm;
    while ((dm = disabledRe.exec(attrSlice)) !== null) {
      matches.push({
        startIndex: m.index,
        endIndex: openIdx + dm.index + dm[0].length - 1,
        disabledIndex: openIdx + dm.index,
      });
    }
  }
  return matches;
}

const GO_TEST_CODE_RULES = [
  { kind: "runtime-skip", token: "t.Skip(", regex: /\b[A-Za-z_][\w]*\.Skip(?:f|Now)?\s*\(/g },
];

function scanSingleFile(fileLabel, rawText, lang, allowedLines, scopePath = fileLabel) {
  const { normalizedText, codeText, commentText } = lexSource(rawText, lang);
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
      recordMatches(codeText, JS_OPTION_SKIP_RULES);
    }
    recordMatches(commentText, JS_COMMENT_RULES);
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
      const key = `${matchedLine}:swift-disabled:${hit.disabledIndex}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push({
        file: fileLabel,
        line: matchedLine,
        kind: "anchored-disabled",
        token: "@Test/@Suite(.disabled(",
        excerpt: (rawLines[matchedLine - 1] ?? "").trim().slice(0, 140),
      });
    }
  } else if (lang === "go" && /_test\.go$/i.test(scopePath)) {
    recordMatches(codeText, GO_TEST_CODE_RULES);
  }

  return findings;
}

function parseAddedLinesByFile(diffText) {
  const addedByFile = new Map();
  const lines = diffText.replace(/\r\n/g, "\n").split("\n");
  let currentFile = null;
  let newLineNo = 0;

  for (const line of lines) {
    if (line.startsWith("+++ ")) {
      const target = line.slice(4).trim();
      if (target === "/dev/null") {
        currentFile = null;
      } else {
        currentFile = target.startsWith("b/") ? target.slice(2) : target;
        if (currentFile.startsWith('"') && currentFile.endsWith('"')) {
          currentFile = currentFile.slice(1, -1);
        }
      }
      continue;
    }
    if (line.startsWith("@@ ")) {
      const m = /\+(\d+)(?:,(\d+))?/.exec(line);
      newLineNo = m ? Number(m[1]) : 0;
      continue;
    }
    if (!currentFile || newLineNo <= 0) continue;
    if (line.startsWith("+") && !line.startsWith("+++")) {
      let set = addedByFile.get(currentFile);
      if (!set) {
        set = new Set();
        addedByFile.set(currentFile, set);
      }
      set.add(newLineNo);
      newLineNo += 1;
    } else if (line.startsWith(" ")) {
      newLineNo += 1;
    }
  }
  return addedByFile;
}

function runTier2GitDiff(repoDir, baseRef) {
  let diffRes = runGit(repoDir, ["diff", "-U0", "--no-color", `${baseRef}...HEAD`]);
  if (diffRes.status !== 0) {
    diffRes = runGit(repoDir, ["diff", "-U0", "--no-color", `${baseRef}..HEAD`]);
    if (diffRes.status !== 0) {
      throw new Error(`git diff failed for base ref "${baseRef}": ${diffRes.stderr.trim()}`);
    }
  }

  const addedByFile = parseAddedLinesByFile(diffRes.stdout);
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
    const showRes = runGit(repoDir, ["show", `HEAD:${relPath}`]);
    if (showRes.status === 0) {
      content = showRes.stdout;
    } else {
      const absPath = resolve(repoDir, relPath);
      if (existsSync(absPath)) {
        content = readFileSync(absPath, "utf8");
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

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      strict: true,
      allowPositionals: false,
      options: {
        repo: { type: "string" },
        base: { type: "string" },
        files: { type: "string" },
        "base-report": { type: "string" },
        "head-report": { type: "string" },
        "report-format": { type: "string", default: "auto" },
        "allow-new-skips": { type: "string", default: "0" },
        "quality-change-trailer": { type: "boolean", default: false },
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
    process.stdout.write(HELP_TEXT);
    process.exit(0);
  }

  const format = opts.format;
  if (format !== "json" && format !== "text") {
    process.stderr.write(`Usage error: --format must be "json" or "text" (got "${format}")\n`);
    process.exit(2);
  }

  const reportFormat = opts["report-format"];
  if (!["auto", "junit", "ctrf", "go-json"].includes(reportFormat)) {
    process.stderr.write(
      `Usage error: --report-format must be auto, junit, ctrf, or go-json (got "${reportFormat}")\n`,
    );
    process.exit(2);
  }

  const allowNewSkips = Number(opts["allow-new-skips"]);
  if (!Number.isInteger(allowNewSkips) || allowNewSkips < 0) {
    process.stderr.write(
      `Usage error: --allow-new-skips must be a non-negative integer (got "${opts["allow-new-skips"]}")\n`,
    );
    process.exit(2);
  }

  const hasBaseReport = typeof opts["base-report"] === "string";
  const hasHeadReport = typeof opts["head-report"] === "string";
  if (hasBaseReport !== hasHeadReport) {
    process.stderr.write("Usage error: --base-report and --head-report must be provided together\n");
    process.exit(2);
  }

  const hasTier1 = hasBaseReport && hasHeadReport;
  const hasFiles = typeof opts.files === "string";
  const hasBaseRef = typeof opts.base === "string";
  if (!hasTier1 && !hasFiles && !hasBaseRef) {
    process.stderr.write(
      "Usage error: provide --base <ref>, --files <csv>, or --base-report <path> --head-report <path>\n",
    );
    process.exit(2);
  }

  const repoDir = resolve(opts.repo ?? process.cwd());
  const errors = [];
  let tier1 = null;
  let tier2 = null;

  try {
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

      const trailerChecked = Boolean(opts["quality-change-trailer"]);
      const trailerInfo = trailerChecked
        ? checkQualityChangeTrailer(repoDir, opts.base ?? null, droppedIds)
        : {
            found: false,
            scopeBound: false,
            scopes: [],
            coveredAll: false,
            uncoveredDroppedIds: [...droppedIds],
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
      };

      if (droppedIds.length > 0 && !(trailerChecked && trailerFound && trailerInfo.coveredAll)) {
        const missingIds =
          trailerChecked && trailerFound && trailerInfo.scopeBound
            ? trailerInfo.uncoveredDroppedIds
            : droppedIds;
        errors.push(`Dropped ${missingIds.length} test ID(s): ${missingIds.join(", ")}`);
      }
    }

    if (hasFiles || hasBaseRef) {
      const scan = hasFiles ? runTier2Files(repoDir, opts.files) : runTier2GitDiff(repoDir, opts.base);
      tier2 = {
        source: hasFiles ? "files" : "git-diff",
        baseRef: hasFiles ? null : opts.base,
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
    process.stderr.write(`Error: ${err.message}\n`);
    process.exit(2);
  }

  const ok = errors.length === 0;
  const exitCode = ok ? 0 : 1;
  const result = {
    ok,
    exitCode,
    mode: {
      tier1Reports: hasTier1,
      tier2DiffOrFiles: hasFiles || hasBaseRef,
    },
    ...(tier1?.qualityChangeTrailerChecked ? { approvalNote: QUALITY_CHANGE_APPROVAL_NOTE } : {}),
    tier1,
    tier2,
    errors,
  };

  if (format === "json") {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(formatTextReport(result));
  }
  process.exit(exitCode);
}

main();

#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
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
  --batch <BATCH-ID>               Required batch_id in pr_batches[]
  --repo <dir>                     Git repository root (default: cwd)
  --check-legacy-pattern <pat>     Retired symbol substring or /regex/flags (repeatable)
  --quarantine-allowlist <json>    JSON array of quarantined repo-relative paths
                                   (or { "paths": [...] }) excluded from legacy scan
  --now-utc <iso>                  Override current UTC ISO-8601 clock for age check
  --format <json|text>             Output format on stdout for gate reports (default: json);
                                   CLI/schema/runtime errors (exits 1 and 2) write to stderr
  -h, --help                       Show this help message and exit 0

Exit codes:
  0   PASS
  1   Unexpected runtime or git error
  2   Invalid CLI arguments, regex, allowlist, or ledger schema / missing batch
  3   Git SHA, tree, or ancestry mismatch (e.g. inverted Migrate/Delete order)
  13  Loop order, verification floor, Expand-Contract, or Chesterton Fence violation
  14  Stage-1 Migration Completeness failure (residual legacy symbol/pattern found)
  15  PR batch anti-rot cap exceeded (diff LOC, branch age, or open PRs)
`;

const GIT_ENV_LEAKS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"];
const VALID_RELEASE_STATUSES = new Set(["pre-release", "released"]);
const VALID_STAGES = new Set([
  "in_place_prerelease",
  "expand",
  "backfill",
  "switch",
  "contract",
]);
const VALID_TIER_RE = /^(?:tier1_private|tier2_[a-z0-9_]+)$/;
const HEX_SHA_RE = /^[0-9a-f]{7,40}$/i;

const RELEASED_CONTRACT_MATCHERS = [
  { kind: "ddl", re: /\.sql$/i },
  { kind: "ddl", re: /(?:^|\/)(?:migrations|drizzle|prisma\/migrations)\//i },
  { kind: "public_api_contract", re: /(?:^|\/)openapi[^/]*\.(?:ya?ml|json)$/i },
  { kind: "public_api_contract", re: /\.(?:proto|graphql|gql)$/i },
  { kind: "public_api_contract", re: /(?:^|\/)contracts\//i },
  { kind: "public_api_contract", re: /(?:^|\/)schemas?\/public\//i },
  { kind: "exported_sdk_entrypoint", re: /(?:^|\/)sdk\//i },
  { kind: "exported_sdk_entrypoint", re: /(?:^|\/)packages\/[^/]+\/src\/index\.(?:[mc]?[jt]sx?|d\.ts)$/i },
  { kind: "exported_sdk_entrypoint", re: /(?:^|\/)(?:public[-_]?api|exports)\.(?:[mc]?[jt]sx?|d\.ts)$/i },
  { kind: "exported_sdk_entrypoint", re: /(?:^|\/)index\.d\.ts$/i },
];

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

function classifyReleasedContractPath(relPath) {
  const norm = normalizePosixPath(relPath);
  for (const matcher of RELEASED_CONTRACT_MATCHERS) {
    if (matcher.re.test(norm)) {
      return matcher.kind;
    }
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

function assertHexSha(value, label) {
  if (typeof value !== "string" || !HEX_SHA_RE.test(value)) {
    throw new GateError(
      2,
      `${label} must be a strict 7-40 character hex commit SHA (got ${JSON.stringify(value)})`,
    );
  }
}

function cleanEnv() {
  const env = { ...process.env };
  for (const key of GIT_ENV_LEAKS) {
    delete env[key];
  }
  return env;
}

function runGit(repoDir, args, { allowFail = false } = {}) {
  const fullArgs = ["-c", "core.quotepath=false", ...args];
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
  const fullArgs = ["-c", "core.quotepath=false", ...args];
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
        "check-legacy-pattern": { type: "string", multiple: true },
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
  if (!isNonEmptyString(values.batch)) {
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

  const patterns = (values["check-legacy-pattern"] ?? []).map((raw) => compilePattern(raw));

  return {
    help: false,
    ledgerPath: resolve(values.ledger),
    batchId: values.batch.trim(),
    repoDir: repoRoot,
    patterns,
    quarantineAllowlistPath: values["quarantine-allowlist"]
      ? resolve(values["quarantine-allowlist"])
      : null,
    nowIso,
    nowMs,
    format,
  };
}

const VALID_REGEX_FLAGS_RE = /^[dgimsuvy]*$/;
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
  if (body.length > MAX_REGEX_PATTERN_LENGTH) {
    return `regex pattern exceeds ${MAX_REGEX_PATTERN_LENGTH}-character safety cap`;
  }
  const ignoreCase = flags.includes("i");
  const dotAll = flags.includes("s");
  let pos = 0;
  let unsafeReason = null;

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
    let first = true;
    while (pos < body.length) {
      if (body[pos] === "]" && !first) {
        pos += 1;
        break;
      }
      first = false;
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
        } else {
          // Modifiers group (?ims-ims:...)
          const colon = body.indexOf(":", pos);
          if (colon !== -1) pos = colon + 1;
        }
      }
      const inner = parseAlternation(true);
      if (body[pos] === ")") pos += 1;
      if (isLookaround) {
        return {
          isAnchor: true,
          isBackref: false,
          nullable: true,
          firstSet: makeCharSet(),
          hasVariableQuantifier: false,
          hasUnboundedQuantifier: false,
          hasBackref: inner.hasBackref,
          isAlternation: false,
          branches: [],
        };
      }
      return {
        isAnchor: false,
        isBackref: false,
        nullable: inner.nullable,
        firstSet: inner.firstSet,
        hasVariableQuantifier: inner.hasVariableQuantifier,
        hasUnboundedQuantifier: inner.hasUnboundedQuantifier,
        hasBackref: inner.hasBackref,
        isAlternation: inner.branches.length > 1,
        branches: inner.branches,
      };
    }

    if (ch === "[") {
      return {
        isAnchor: false,
        isBackref: false,
        nullable: false,
        firstSet: parseCharClass(),
        hasVariableQuantifier: false,
        hasUnboundedQuantifier: false,
        hasBackref: false,
        isAlternation: false,
        branches: [],
      };
    }

    if (ch === "^" || ch === "$") {
      pos += 1;
      return {
        isAnchor: true,
        isBackref: false,
        nullable: true,
        firstSet: makeCharSet(),
        hasVariableQuantifier: false,
        hasUnboundedQuantifier: false,
        hasBackref: false,
        isAlternation: false,
        branches: [],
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
        isBackref: false,
        nullable: false,
        firstSet: dot,
        hasVariableQuantifier: false,
        hasUnboundedQuantifier: false,
        hasBackref: false,
        isAlternation: false,
        branches: [],
      };
    }

    if (ch === "\\") {
      const next = body[pos + 1];
      if (next === "b" || next === "B") {
        pos += 2;
        return {
          isAnchor: true,
          isBackref: false,
          nullable: true,
          firstSet: makeCharSet(),
          hasVariableQuantifier: false,
          hasUnboundedQuantifier: false,
          hasBackref: false,
          isAlternation: false,
          branches: [],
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
          isBackref: true,
          nullable: false,
          firstSet: makeCharSet(1),
          hasVariableQuantifier: false,
          hasUnboundedQuantifier: false,
          hasBackref: true,
          isAlternation: false,
          branches: [],
        };
      }
      const esc = readEscapeInClass();
      const set = makeCharSet();
      if (esc.kind === "char") addCodeToSet(set, esc.code, ignoreCase);
      else if (esc.kind === "shorthand") applyShorthand(set, esc.ch);
      else set.fill(1);
      return {
        isAnchor: false,
        isBackref: false,
        nullable: false,
        firstSet: set,
        hasVariableQuantifier: false,
        hasUnboundedQuantifier: false,
        hasBackref: false,
        isAlternation: false,
        branches: [],
      };
    }

    pos += 1;
    const set = makeCharSet();
    addCodeToSet(set, ch.charCodeAt(0), ignoreCase);
    return {
      isAnchor: false,
      isBackref: false,
      nullable: false,
      firstSet: set,
      hasVariableQuantifier: false,
      hasUnboundedQuantifier: false,
      hasBackref: false,
      isAlternation: false,
      branches: [],
    };
  }

  function parseBranch(stopAtCloseParen) {
    let nullable = true;
    const firstSet = makeCharSet();
    let hasVariableQuantifier = false;
    let hasUnboundedQuantifier = false;
    let hasBackref = false;
    let prevUnboundedSet = null;

    while (pos < body.length) {
      const ch = body[pos];
      if (ch === "|" || (stopAtCloseParen && ch === ")")) break;

      const atom = parseAtom();
      const q = atom.isAnchor ? null : parseQuantifier();

      let itemNullable = atom.nullable;
      let itemVariable = atom.hasVariableQuantifier;
      let itemUnbounded = atom.hasUnboundedQuantifier;

      if (q) {
        const qVariable = q.max > q.min;
        const qUnbounded = q.max === Infinity;
        const qRepeating = qUnbounded || (q.max > 1 && qVariable);

        if (q.min === 0) itemNullable = true;
        if (qVariable) itemVariable = true;
        if (qUnbounded) itemUnbounded = true;

        if ((atom.isBackref || atom.hasBackref) && (qRepeating || qUnbounded)) {
          fail("unsafe quantified backreference may cause catastrophic backtracking (ReDoS)");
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
        if (qUnbounded) {
          if (prevUnboundedSet && charSetsOverlap(prevUnboundedSet, atom.firstSet)) {
            fail("unsafe adjacent overlapping unbounded quantifiers may cause backtracking (ReDoS)");
          }
          prevUnboundedSet = atom.firstSet;
        } else if (!itemNullable) {
          prevUnboundedSet = null;
        }
      } else if (!atom.isAnchor && !itemNullable) {
        prevUnboundedSet = null;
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
    }

    return {
      nullable,
      firstSet,
      hasVariableQuantifier,
      hasUnboundedQuantifier,
      hasBackref,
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
    for (const br of branches) {
      unionCharSets(firstSet, br.firstSet);
      if (br.nullable) nullable = true;
      if (br.hasVariableQuantifier) hasVariableQuantifier = true;
      if (br.hasUnboundedQuantifier) hasUnboundedQuantifier = true;
      if (br.hasBackref) hasBackref = true;
    }
    return {
      branches,
      nullable,
      firstSet,
      hasVariableQuantifier,
      hasUnboundedQuantifier,
      hasBackref,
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
        new Set(flags).size !== flags.length ||
        (flags.includes("u") && flags.includes("v"))
      ) {
        throw new GateError(
          2,
          `Invalid regex flags "${flags}" in --check-legacy-pattern "${raw}" (allowed flags: d, g, i, m, s, u, v, y)`,
        );
      }
      const safeFlags = flags.replace(/[gy]/g, "");
      let regex;
      try {
        regex = new RegExp(body, safeFlags);
      } catch (err) {
        throw new GateError(2, `Invalid regex in --check-legacy-pattern "${raw}": ${err.message}`);
      }
      const unsafeReason = findUnsafeRegexReason(body, safeFlags);
      if (unsafeReason) {
        throw new GateError(
          2,
          `Rejected --check-legacy-pattern "${raw}": ${unsafeReason}`,
        );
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

function validateLedgerAndPickBatch(ledger, batchId, nowMs, nowIso) {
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

  let maxAllowedCoverageDropPp = 2.5;
  if (ledger.max_allowed_coverage_drop_pp !== undefined) {
    if (!isFiniteNonNegative(ledger.max_allowed_coverage_drop_pp)) {
      throw new GateError(2, "max_allowed_coverage_drop_pp must be a finite non-negative number");
    }
    maxAllowedCoverageDropPp = ledger.max_allowed_coverage_drop_pp;
  }

  if (!isPlainObject(ledger.stop_budget)) {
    throw new GateError(2, "stop_budget must be a JSON object");
  }
  const budget = ledger.stop_budget;
  for (const field of ["max_diff_loc_per_pr", "max_open_prs", "current_open_prs"]) {
    if (!isNonNegativeInteger(budget[field])) {
      throw new GateError(2, `stop_budget.${field} must be a non-negative integer`);
    }
  }
  if (!isFiniteNonNegative(budget.max_branch_age_hours)) {
    throw new GateError(2, "stop_budget.max_branch_age_hours must be a finite non-negative number");
  }
  if (budget.max_batches !== undefined && !isNonNegativeInteger(budget.max_batches)) {
    throw new GateError(2, "stop_budget.max_batches must be a non-negative integer");
  }

  if (ledger.characterization_baseline_sha !== undefined && ledger.characterization_baseline_sha !== null) {
    assertHexSha(ledger.characterization_baseline_sha, "characterization_baseline_sha");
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
  assertHexSha(batch.loop_receipts.step1_migrate_sha, `Batch "${batchId}" loop_receipts.step1_migrate_sha`);
  assertHexSha(batch.loop_receipts.step3_delete_sha, `Batch "${batchId}" loop_receipts.step3_delete_sha`);
  if (isPlainObject(batch.loop_receipts.step5_sha_locked_review)) {
    assertHexSha(
      batch.loop_receipts.step5_sha_locked_review.reviewed_sha,
      `Batch "${batchId}" loop_receipts.step5_sha_locked_review.reviewed_sha`,
    );
  }

  return { batch, maxAllowedCoverageDropPp, lockedBaselineTestPaths, createdMs };
}

function resolveCommitOid(repoDir, ref) {
  if (!isNonEmptyString(ref)) return null;
  const res = runGit(repoDir, ["rev-parse", "--verify", `${ref}^{commit}`], { allowFail: true });
  return res.ok ? res.stdout.trim() : null;
}

function isAncestor(repoDir, olderSha, newerSha) {
  const res = runGit(repoDir, ["merge-base", "--is-ancestor", olderSha, newerSha], { allowFail: true });
  return res.ok;
}

function checkGitAncestryAndParity(repoDir, ledger, batch) {
  const violations = [];
  const receipts = batch.loop_receipts;

  const rawMigrate = receipts.step1_migrate_sha;
  const rawDelete = receipts.step3_delete_sha;
  const reviewObj = isPlainObject(receipts.step5_sha_locked_review)
    ? receipts.step5_sha_locked_review
    : null;
  const rawReviewed = reviewObj ? reviewObj.reviewed_sha : null;

  const migrateOid = resolveCommitOid(repoDir, rawMigrate);
  if (!migrateOid) {
    violations.push({
      code: 3,
      check: "git_commit_step1_migrate",
      message: `step1_migrate_sha (${JSON.stringify(rawMigrate)}) is missing or not a valid git commit`,
    });
  }

  const deleteOid = resolveCommitOid(repoDir, rawDelete);
  if (!deleteOid) {
    violations.push({
      code: 3,
      check: "git_commit_step3_delete",
      message: `step3_delete_sha (${JSON.stringify(rawDelete)}) is missing or not a valid git commit`,
    });
  }

  if (migrateOid && deleteOid && !isAncestor(repoDir, migrateOid, deleteOid)) {
    violations.push({
      code: 3,
      check: "git_ancestry_migrate_to_delete",
      message: `Inverted loop order: step1_migrate_sha (${migrateOid.slice(0, 12)}) is not an ancestor of step3_delete_sha (${deleteOid.slice(0, 12)})`,
    });
  }

  const reviewedOid = resolveCommitOid(repoDir, rawReviewed);
  if (!isNonEmptyString(rawReviewed) || !reviewedOid || rawReviewed !== rawDelete || reviewedOid !== deleteOid) {
    violations.push({
      code: 3,
      check: "sha_locked_review_parity",
      message: `step5_sha_locked_review.reviewed_sha (${JSON.stringify(rawReviewed)}) must exactly match step3_delete_sha (${JSON.stringify(rawDelete)})`,
    });
  }

  let baseOid = null;
  if (ledger.characterization_baseline_sha !== undefined && ledger.characterization_baseline_sha !== null) {
    const baselineOid = resolveCommitOid(repoDir, ledger.characterization_baseline_sha);
    if (!baselineOid) {
      violations.push({
        code: 3,
        check: "git_commit_characterization_baseline",
        message: `characterization_baseline_sha (${JSON.stringify(ledger.characterization_baseline_sha)}) is not a valid git commit`,
      });
    } else {
      baseOid = baselineOid;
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
        const treeRes = runGit(repoDir, ["rev-parse", `${baselineOid}^{tree}`], { allowFail: true });
        const actualTree = treeRes.ok ? treeRes.stdout.trim() : null;
        if (actualTree !== ledger.characterization_baseline_tree) {
          violations.push({
            code: 3,
            check: "baseline_tree_parity",
            message: `characterization_baseline_tree (${JSON.stringify(ledger.characterization_baseline_tree)}) does not match baseline commit tree (${JSON.stringify(actualTree)})`,
          });
        }
      }
    }
  } else if (isNonEmptyString(ledger.base_branch)) {
    const branchOid = resolveCommitOid(repoDir, ledger.base_branch);
    if (!branchOid) {
      violations.push({
        code: 3,
        check: "git_base_branch",
        message: `base_branch (${JSON.stringify(ledger.base_branch)}) could not be resolved to a commit`,
      });
    } else if (deleteOid) {
      const mb = runGit(repoDir, ["merge-base", branchOid, deleteOid], { allowFail: true });
      if (!mb.ok || !mb.stdout.trim()) {
        violations.push({
          code: 3,
          check: "git_base_branch",
          message: `Could not compute merge-base between base_branch "${ledger.base_branch}" and step3_delete_sha`,
        });
      } else {
        baseOid = mb.stdout.trim();
        if (migrateOid && !isAncestor(repoDir, baseOid, migrateOid)) {
          violations.push({
            code: 3,
            check: "git_ancestry_baseline_to_migrate",
            message: `base_branch merge-base (${baseOid.slice(0, 12)}) is not an ancestor of step1_migrate_sha (${migrateOid.slice(0, 12)})`,
          });
        }
      }
    }
  } else {
    throw new GateError(
      2,
      "Ledger must specify either characterization_baseline_sha or base_branch",
    );
  }

  return {
    violations,
    shas: {
      base_sha: baseOid,
      step1_migrate_sha: migrateOid,
      step3_delete_sha: deleteOid,
      reviewed_sha: reviewedOid,
    },
  };
}

function getChangedFiles(repoDir, baseSha, headSha) {
  const res = runGit(repoDir, ["diff", "--name-only", "--no-renames", "-z", `${baseSha}..${headSha}`]);
  return res.stdout
    .split("\0")
    .filter((p) => p.length > 0)
    .map((p) => normalizePosixPath(p));
}

function getDeletedFiles(repoDir, baseSha, headSha) {
  const res = runGit(repoDir, ["diff", "--diff-filter=D", "--name-only", "-z", `${baseSha}..${headSha}`]);
  return res.stdout
    .split("\0")
    .filter((p) => p.length > 0)
    .map((p) => normalizePosixPath(p));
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

function checkLoopExpandContractAndChesterton(
  repoDir,
  ledger,
  batch,
  shas,
  maxAllowedCoverageDropPp,
  lockedBaselineTestPaths,
) {
  const violations = [];
  const receipts = batch.loop_receipts;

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

  if (batch.chesterton_deletions.length > 0 && shas.step1_migrate_sha === shas.step3_delete_sha) {
    violations.push({
      code: 13,
      check: "separate_migrate_and_delete_commits",
      message:
        "Batch contains chesterton_deletions[] but step1_migrate_sha equals step3_delete_sha; delete must occur in a separate commit after Verify #1",
    });
  } else if (batch.chesterton_deletions.length === 0 && shas.step1_migrate_sha === shas.step3_delete_sha) {
    const deletedFiles = getDeletedFiles(repoDir, shas.base_sha, shas.step3_delete_sha);
    if (deletedFiles.length > 0) {
      violations.push({
        code: 13,
        check: "untracked_chesterton_deletions",
        message: `step1_migrate_sha equals step3_delete_sha with empty chesterton_deletions[], but git diff deleted ${deletedFiles.length} file(s): ${deletedFiles.slice(0, 5).join(", ")}`,
      });
    }
  }

  const review = receipts.step5_sha_locked_review;
  if (!isPlainObject(review)) {
    violations.push({
      code: 13,
      check: "step5_sha_locked_review",
      message: "Missing required step5_sha_locked_review receipt",
    });
  } else {
    for (const flag of [
      "migration_completeness_passed",
      "deletion_preservation_passed",
      "non_functional_gates_passed",
    ]) {
      if (review[flag] !== true) {
        violations.push({
          code: 13,
          check: "step5_sha_locked_review",
          message: `step5_sha_locked_review.${flag} must be true (got ${JSON.stringify(review[flag])})`,
        });
      }
    }
  }

  const changedFiles = getChangedFiles(repoDir, shas.base_sha, shas.step3_delete_sha);
  const changedFileSet = new Set(changedFiles);

  // Independently verify locked_baseline_test_paths were not modified in git diff
  for (const locked of lockedBaselineTestPaths) {
    if (changedFileSet.has(locked)) {
      violations.push({
        code: 13,
        check: "locked_baseline_tests_immutable",
        message: `Locked characterization baseline test "${locked}" was modified in ${shas.base_sha.slice(0, 12)}..${shas.step3_delete_sha.slice(0, 12)}`,
      });
    }
  }

  // Release-status vs Expand-Contract guard
  if (ledger.release_status === "released" && batch.expand_contract_stage === "in_place_prerelease") {
    for (const relPath of changedFiles) {
      const kind = classifyReleasedContractPath(relPath);
      if (kind !== null) {
        violations.push({
          code: 13,
          check: "released_expand_contract_required",
          message: `release_status is "released" and diff touches ${kind} "${relPath}"; expand_contract_stage "in_place_prerelease" is forbidden (use expand/backfill/switch/contract)`,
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
  }

  return { violations, changedFiles };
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

function loadQuarantineAllowlist(allowlistPath) {
  if (!allowlistPath) {
    return { exact: new Set(), prefixes: [] };
  }
  const raw = readJsonFile(allowlistPath, "quarantine-allowlist");
  let entries;
  if (Array.isArray(raw)) {
    entries = raw;
  } else if (isPlainObject(raw) && Array.isArray(raw.paths)) {
    entries = raw.paths;
  } else if (isPlainObject(raw) && Array.isArray(raw.entries)) {
    entries = raw.entries.map((e) => (isPlainObject(e) ? e.path : e));
  } else {
    throw new GateError(
      2,
      'quarantine-allowlist must be a JSON array of paths or an object with a "paths" array',
    );
  }

  const exact = new Set();
  const prefixes = [];
  for (let i = 0; i < entries.length; i += 1) {
    const norm = canonicalizeUserRepoRelPath(entries[i], `quarantine-allowlist entry [${i}]`);
    if (norm.endsWith("/")) {
      prefixes.push(norm);
    } else {
      exact.add(norm);
    }
  }
  return { exact, prefixes };
}

function isQuarantinedPath(relPath, allowlist) {
  if (allowlist.exact.has(relPath)) return true;
  for (const prefix of allowlist.prefixes) {
    if (relPath.startsWith(prefix)) return true;
  }
  return false;
}

function scanLegacyPatterns(repoDir, treeSha, patterns, allowlist, skipRelPaths) {
  if (patterns.length === 0) {
    return {
      violations: [],
      summary: {
        executed: false,
        patterns: [],
        files_scanned: 0,
        files_skipped_quarantine: 0,
        files_skipped_binary_or_oversized: 0,
        total_matches: 0,
        matches: [],
      },
    };
  }

  const lsRes = runGit(repoDir, ["ls-tree", "-r", "-z", "-l", "--full-tree", treeSha]);
  const entries = lsRes.stdout.split("\0").filter((entry) => entry.length > 0);

  let filesScanned = 0;
  let filesSkippedQuarantine = 0;
  let filesSkippedBinaryOrOversized = 0;
  let totalMatches = 0;
  const matches = [];
  const candidates = [];

  for (const entry of entries) {
    const tabIdx = entry.indexOf("\t");
    if (tabIdx === -1) continue;
    const meta = entry.slice(0, tabIdx).trim().split(/\s+/);
    if (meta.length < 4) continue;
    const [mode, type, oid, sizeStr] = meta;
    const relPath = normalizePosixPath(entry.slice(tabIdx + 1));

    if (skipRelPaths.has(relPath)) continue;
    if (isQuarantinedPath(relPath, allowlist)) {
      filesSkippedQuarantine += 1;
      continue;
    }
    if (type !== "blob" || (mode !== "100644" && mode !== "100755")) {
      filesSkippedBinaryOrOversized += 1;
      continue;
    }
    const size = Number.parseInt(sizeStr, 10);
    if (!Number.isFinite(size) || size < 0 || size > MAX_SCAN_FILE_BYTES) {
      filesSkippedBinaryOrOversized += 1;
      continue;
    }
    candidates.push({ relPath, oid, size });
  }

  readGitBlobsInBatches(repoDir, candidates, (item, blobBuf) => {
    const probeLen = Math.min(blobBuf.length, 8192);
    if (blobBuf.subarray(0, probeLen).includes(0x00)) {
      filesSkippedBinaryOrOversized += 1;
      return;
    }

    filesScanned += 1;
    const text = blobBuf.toString("utf8");
    const lines = text.replace(/\r\n/g, "\n").split("\n");

    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i];
      const regexLine =
        lineText.length > MAX_REGEX_LINE_LENGTH
          ? lineText.slice(0, MAX_REGEX_LINE_LENGTH)
          : lineText;
      for (const pat of patterns) {
        const hit =
          pat.kind === "regex" ? pat.regex.test(regexLine) : lineText.includes(pat.literal);
        if (hit) {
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

  return {
    violations,
    summary: {
      executed: true,
      patterns: patterns.map((p) => p.raw),
      files_scanned: filesScanned,
      files_skipped_quarantine: filesSkippedQuarantine,
      files_skipped_binary_or_oversized: filesSkippedBinaryOrOversized,
      total_matches: totalMatches,
      matches,
    },
  };
}

function computeDiffLoc(repoDir, baseSha, headSha) {
  const res = runGit(repoDir, ["diff", "--numstat", "-z", `${baseSha}..${headSha}`]);
  const tokens = res.stdout.split("\0");
  let addedTotal = 0;
  let deletedTotal = 0;
  let filesChanged = 0;

  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry) continue;
    const parts = entry.split("\t");
    if (parts.length < 3) continue;
    const added = parts[0] === "-" ? 0 : Number.parseInt(parts[0], 10) || 0;
    const deleted = parts[1] === "-" ? 0 : Number.parseInt(parts[1], 10) || 0;
    const pathPart = parts.slice(2).join("\t");
    if (pathPart === "") {
      // Rename/copy entry under -z: "<added>\t<deleted>\t\0<old>\0<new>\0"
      i += 2;
    }
    addedTotal += added;
    deletedTotal += deleted;
    filesChanged += 1;
  }

  return {
    diff_loc: addedTotal + deletedTotal,
    added_loc: addedTotal,
    deleted_loc: deletedTotal,
    files_changed: filesChanged,
  };
}

function checkPrBatchCaps(repoDir, ledger, batch, shas, nowMs, createdMs) {
  const violations = [];
  const budget = ledger.stop_budget;
  const diffStats = computeDiffLoc(repoDir, shas.base_sha, shas.step3_delete_sha);

  const rawAgeHours = (nowMs - createdMs) / 3_600_000;
  const branchAgeHours = Number(Math.max(0, rawAgeHours).toFixed(4));

  if (diffStats.diff_loc > budget.max_diff_loc_per_pr) {
    violations.push({
      code: 15,
      check: "pr_batch_diff_loc_cap",
      message: `Batch diff LOC (${diffStats.diff_loc}) exceeds stop_budget.max_diff_loc_per_pr (${budget.max_diff_loc_per_pr})`,
    });
  }

  if (branchAgeHours > budget.max_branch_age_hours) {
    violations.push({
      code: 15,
      check: "pr_batch_age_cap",
      message: `Branch age (${branchAgeHours}h) exceeds stop_budget.max_branch_age_hours (${budget.max_branch_age_hours}h)`,
    });
  }

  if (budget.current_open_prs > budget.max_open_prs) {
    violations.push({
      code: 15,
      check: "pr_batch_open_prs_cap",
      message: `Open PR count (${budget.current_open_prs}) exceeds stop_budget.max_open_prs (${budget.max_open_prs})`,
    });
  }

  return {
    violations,
    summary: {
      diff_loc: diffStats.diff_loc,
      added_loc: diffStats.added_loc,
      deleted_loc: diffStats.deleted_loc,
      files_changed: diffStats.files_changed,
      max_diff_loc_per_pr: budget.max_diff_loc_per_pr,
      branch_age_hours: branchAgeHours,
      max_branch_age_hours: budget.max_branch_age_hours,
      current_open_prs: budget.current_open_prs,
      max_open_prs: budget.max_open_prs,
    },
  };
}

function formatTextReport(report) {
  const lines = [
    `untangle-transition-gate: ${report.ok ? "PASS" : "FAIL"} (exit ${report.exit_code})`,
    `batch: ${report.batch_id} | release_status: ${report.release_status} | stage: ${report.expand_contract_stage}`,
  ];
  if (report.pr_batch_caps) {
    const c = report.pr_batch_caps;
    lines.push(
      `caps: diff_loc=${c.diff_loc}/${c.max_diff_loc_per_pr} | age=${c.branch_age_hours}h/${c.max_branch_age_hours}h | open_prs=${c.current_open_prs}/${c.max_open_prs}`,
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

function main() {
  const opts = parseCli(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(HELP_TEXT);
    process.exit(0);
  }

  const ledger = readJsonFile(opts.ledgerPath, "untangle-ledger");
  const allowlist = loadQuarantineAllowlist(opts.quarantineAllowlistPath);
  const { batch, maxAllowedCoverageDropPp, lockedBaselineTestPaths, createdMs } =
    validateLedgerAndPickBatch(ledger, opts.batchId, opts.nowMs, opts.nowIso);

  const ancestry = checkGitAncestryAndParity(opts.repoDir, ledger, batch);
  if (ancestry.violations.length > 0) {
    const report = {
      ok: false,
      exit_code: 3,
      batch_id: batch.batch_id,
      release_status: ledger.release_status,
      expand_contract_stage: batch.expand_contract_stage,
      shas: ancestry.shas,
      legacy_scan: null,
      pr_batch_caps: null,
      violations: ancestry.violations,
    };
    emitReport(report, opts.format);
    process.exit(3);
  }

  const loopCheck = checkLoopExpandContractAndChesterton(
    opts.repoDir,
    ledger,
    batch,
    ancestry.shas,
    maxAllowedCoverageDropPp,
    lockedBaselineTestPaths,
  );
  const skipRelPaths = computeSkipRelPaths(opts.repoDir, [
    opts.ledgerPath,
    opts.quarantineAllowlistPath,
  ]);
  const legacyScan = scanLegacyPatterns(
    opts.repoDir,
    ancestry.shas.step3_delete_sha,
    opts.patterns,
    allowlist,
    skipRelPaths,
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
    batch_id: batch.batch_id,
    release_status: ledger.release_status,
    expand_contract_stage: batch.expand_contract_stage,
    shas: ancestry.shas,
    legacy_scan: legacyScan.summary,
    pr_batch_caps: prCaps.summary,
    violations,
  };
  emitReport(report, opts.format);
  process.exit(exitCode);
}

try {
  main();
} catch (err) {
  if (err instanceof GateError) {
    process.stderr.write(`ERROR: ${err.message}\n`);
    process.exit(err.exitCode);
  }
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`ERROR: Unexpected runtime failure: ${msg}\n`);
  process.exit(1);
}

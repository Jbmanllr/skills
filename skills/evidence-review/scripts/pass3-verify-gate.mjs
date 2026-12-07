#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const HELP_TEXT = `Usage: pass3-verify-gate.mjs [options]

Execute 0-LLM-token deterministic Pass-3 grounding, anti-TOCTOU HEAD/tree
verification, shard merging, verbatim disk anchor validation, 3-verdict
invariant enforcement, Parnas active clean-receipt spot-audit gating,
hard coverage ledger gating, and deterministic counter calculation.

Options:
  --run-dir <dir>                Required run artifact directory
  --repo <dir>                   Git repository root (default: cwd)
  --mode <pr|codebase|untangle>  Gate mode (default: codebase)
  --merge-shards                 Merge <run-dir>/shards/*.json into findings-and-receipts.json
  --sample-rate <float>          Spot-audit sample rate for non-sec T1 receipts (default: 0.20)
  --seed <string>                Deterministic spot-audit seed (default: HEAD SHA)
  --require-clean-tree           Treat dirty working tree as stale-review (exit 3)
  --format <json|text>           Output format on stdout (default: json)
  -h, --help                     Show this help message and exit 0

Exit codes:
  0  PASS
  1  Runtime or git error
  2  Invalid CLI arguments or malformed JSON schema
  3  stale-review (HEAD or HEAD^{tree} TOCTOU mismatch)
  5  Invalid/hallucinated anchor or 3-verdict / sibling-sweep invariant failure
  6  Incomplete coverage ledger, shallow/unaudited clean receipt, or RESCUE_REQUIRED deletion
`;

const GIT_ENV_LEAKS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"];

const VALID_VERDICTS = new Set(["CONFIRMED_EVIDENCE", "REFUTED_EVIDENCE", "UNVERIFIED_RUNTIME"]);
const VALID_SEVERITIES = new Set(["P0", "P1", "P2", "P3"]);
const VALID_UNIT_STATUSES = new Set([
  "UNASSIGNED",
  "ASSIGNED",
  "INSPECTED_FINDING",
  "INSPECTED_CLEAN",
  "DEFERRED_COLD",
  "OUT_OF_SCOPE",
  "UNVERIFIED_SCOPE",
]);
const MANDATORY_TIERS = new Set(["T1_HOTSPOT", "SEAM_MANDATORY", "JOURNEY_MANDATORY"]);
const VALID_DELETION_VERDICTS = new Set(["SAFE_DELETE", "RESCUE_REQUIRED", "QUARANTINE_TIER2"]);
const SHALLOW_CLEAN_RE =
  /^(?:lgtm|looks?\s+good(?:\s+to\s+me)?|no\s+issues?(?:\s+found)?|clean|ok|okay|none|n\/a|pass(?:ed)?|all\s+good)\.?$/i;

function cleanEnv() {
  const env = { ...process.env };
  for (const key of GIT_ENV_LEAKS) {
    delete env[key];
  }
  return env;
}

function runGit(repoDir, args, { allowFail = false } = {}) {
  try {
    return {
      ok: true,
      stdout: execFileSync("git", args, {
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
    throw err;
  }
}

function writeAtomic(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, filePath);
}

function readJsonStrict(filePath, label) {
  let raw;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (err) {
    throw { exitCode: 2, message: `Unable to read ${label} (${filePath}): ${err.message}` };
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    throw { exitCode: 2, message: `Malformed JSON in ${label} (${filePath}): ${err.message}` };
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw { exitCode: 2, message: `${label} root must be a JSON object` };
  }
  if (data.schema_version !== "1.0") {
    throw {
      exitCode: 2,
      message: `${label} schema_version must be "1.0" (got ${JSON.stringify(data.schema_version)})`,
    };
  }
  return data;
}

function checkToctou(obj, label, liveHeadSha, liveTreeOid) {
  if (obj.head_sha !== liveHeadSha || obj.head_tree_oid !== liveTreeOid) {
    return {
      artifact: label,
      expected_head_sha: liveHeadSha,
      actual_head_sha: obj.head_sha ?? null,
      expected_head_tree_oid: liveTreeOid,
      actual_head_tree_oid: obj.head_tree_oid ?? null,
    };
  }
  return null;
}

function createDiskAnchorVerifier(repoDir, headSha) {
  const fileLinesCache = new Map();

  function getFileLines(relPath) {
    if (fileLinesCache.has(relPath)) return fileLinesCache.get(relPath);
    if (!relPath || relPath.includes("..") || relPath.startsWith("/")) {
      fileLinesCache.set(relPath, null);
      return null;
    }
    const res = runGit(repoDir, ["show", `${headSha}:${relPath}`], { allowFail: true });
    if (!res.ok) {
      fileLinesCache.set(relPath, null);
      return null;
    }
    const lines = res.stdout.replace(/\r\n/g, "\n").split("\n");
    fileLinesCache.set(relPath, lines);
    return lines;
  }

  return function verifyAnchor(anchor, contextLabel) {
    if (!anchor || typeof anchor !== "object") {
      return `${contextLabel}: missing anchor object`;
    }
    const { path: relPath, start_line: startLine, end_line: endLine, verbatim_lines: verbatimLines } = anchor;
    if (typeof relPath !== "string" || relPath.trim() === "") {
      return `${contextLabel}: anchor.path must be a non-empty string`;
    }
    if (
      !Number.isInteger(startLine) ||
      !Number.isInteger(endLine) ||
      startLine < 1 ||
      endLine < startLine
    ) {
      return `${contextLabel}: invalid line range ${startLine}-${endLine} for ${relPath}`;
    }
    if (!Array.isArray(verbatimLines) || verbatimLines.length === 0) {
      return `${contextLabel}: anchor.verbatim_lines must be a non-empty array for ${relPath}:${startLine}-${endLine}`;
    }

    const fileLines = getFileLines(relPath);
    if (fileLines === null) {
      return `${contextLabel}: file "${relPath}" not found at pinned HEAD ${headSha.slice(0, 12)}`;
    }
    if (endLine > fileLines.length) {
      return `${contextLabel}: line range ${startLine}-${endLine} exceeds ${relPath} length (${fileLines.length} lines)`;
    }

    const slice = fileLines.slice(startLine - 1, endLine).map((l) => l.trim());
    let searchIdx = 0;
    for (const rawExpected of verbatimLines) {
      if (typeof rawExpected !== "string") {
        return `${contextLabel}: non-string entry in verbatim_lines for ${relPath}:${startLine}-${endLine}`;
      }
      const expected = rawExpected.trim();
      let foundAt = -1;
      for (let i = searchIdx; i < slice.length; i += 1) {
        if (slice[i] === expected) {
          foundAt = i;
          break;
        }
      }
      if (foundAt === -1) {
        return `${contextLabel}: verbatim line mismatch at ${relPath}:${startLine}-${endLine} ("${expected.slice(0, 80)}")`;
      }
      searchIdx = foundAt + 1;
    }

    return null;
  };
}

function mergeWorkerShards(runDir, liveHeadSha, liveTreeOid) {
  const shardsDir = join(runDir, "shards");
  if (!existsSync(shardsDir) || !statSync(shardsDir).isDirectory()) {
    throw { exitCode: 2, message: `--merge-shards specified, but ${shardsDir} does not exist` };
  }

  const shardFiles = readdirSync(shardsDir)
    .filter((name) => name.endsWith(".json"))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const staleErrors = [];
  const premiseMap = new Map();
  const findingMap = new Map();
  const receiptMap = new Map();
  const ledgerUpdates = [];
  let runId = null;

  for (const name of shardFiles) {
    const abs = join(shardsDir, name);
    const shard = readJsonStrict(abs, `shards/${name}`);
    const drift = checkToctou(shard, `shards/${name}`, liveHeadSha, liveTreeOid);
    if (drift) {
      staleErrors.push(drift);
      continue;
    }
    if (!runId && typeof shard.run_id === "string") runId = shard.run_id;

    for (const pc of Array.isArray(shard.premise_checks) ? shard.premise_checks : []) {
      if (pc?.premise_id && !premiseMap.has(pc.premise_id)) {
        premiseMap.set(pc.premise_id, pc);
      }
    }
    for (const f of Array.isArray(shard.findings) ? shard.findings : []) {
      if (f?.finding_id && !findingMap.has(f.finding_id)) {
        findingMap.set(f.finding_id, f);
      }
    }
    for (const cr of Array.isArray(shard.clean_receipts) ? shard.clean_receipts : []) {
      if (cr?.receipt_id && !receiptMap.has(cr.receipt_id)) {
        receiptMap.set(cr.receipt_id, cr);
      }
    }
    for (const upd of Array.isArray(shard.ledger_updates) ? shard.ledger_updates : []) {
      if (upd?.unit_id) ledgerUpdates.push(upd);
    }
  }

  if (staleErrors.length > 0) {
    return { staleErrors, merged: null, ledgerUpdates: [] };
  }

  const findings = Array.from(findingMap.values()).sort((a, b) => {
    const pathA = a.anchors?.[0]?.path ?? "";
    const pathB = b.anchors?.[0]?.path ?? "";
    if (pathA !== pathB) return pathA < pathB ? -1 : 1;
    const lineA = a.anchors?.[0]?.start_line ?? 0;
    const lineB = b.anchors?.[0]?.start_line ?? 0;
    if (lineA !== lineB) return lineA - lineB;
    return String(a.finding_id).localeCompare(String(b.finding_id));
  });

  const cleanReceipts = Array.from(receiptMap.values()).sort((a, b) => {
    const pathA = a.guard_anchor?.path ?? "";
    const pathB = b.guard_anchor?.path ?? "";
    if (pathA !== pathB) return pathA < pathB ? -1 : 1;
    const lineA = a.guard_anchor?.start_line ?? 0;
    const lineB = b.guard_anchor?.start_line ?? 0;
    if (lineA !== lineB) return lineA - lineB;
    return String(a.receipt_id).localeCompare(String(b.receipt_id));
  });

  const premiseChecks = Array.from(premiseMap.values()).sort((a, b) =>
    String(a.premise_id).localeCompare(String(b.premise_id)),
  );

  const merged = {
    schema_version: "1.0",
    artifact_type: "findings-and-receipts",
    run_id: runId ?? `merged-${liveHeadSha.slice(0, 8)}`,
    head_sha: liveHeadSha,
    head_tree_oid: liveTreeOid,
    premise_checks: premiseChecks,
    findings,
    clean_receipts: cleanReceipts,
  };

  writeAtomic(join(runDir, "findings-and-receipts.json"), `${JSON.stringify(merged, null, 2)}\n`);
  return { staleErrors: [], merged, ledgerUpdates };
}

function isShallowText(value) {
  if (typeof value !== "string") return true;
  const trimmed = value.trim();
  if (trimmed.length < 10) return true;
  return SHALLOW_CLEAN_RE.test(trimmed);
}

function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      options: {
        "run-dir": { type: "string" },
        repo: { type: "string" },
        mode: { type: "string", default: "codebase" },
        "merge-shards": { type: "boolean", default: false },
        "sample-rate": { type: "string", default: "0.20" },
        seed: { type: "string" },
        "require-clean-tree": { type: "boolean", default: false },
        format: { type: "string", default: "json" },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
    });
  } catch (err) {
    process.stderr.write(`ERROR: ${err.message}\n`);
    process.exit(2);
  }

  const opts = parsed.values;
  if (opts.help) {
    process.stdout.write(HELP_TEXT);
    process.exit(0);
  }

  if (!opts["run-dir"]) {
    process.stderr.write("ERROR: --run-dir <dir> is required.\n");
    process.exit(2);
  }
  if (!["pr", "codebase", "untangle"].includes(opts.mode)) {
    process.stderr.write(`ERROR: Invalid --mode "${opts.mode}". Expected pr, codebase, or untangle.\n`);
    process.exit(2);
  }
  if (opts.format !== "json" && opts.format !== "text") {
    process.stderr.write(`ERROR: Invalid --format "${opts.format}". Expected json or text.\n`);
    process.exit(2);
  }
  const sampleRate = Number.parseFloat(opts["sample-rate"]);
  if (!Number.isFinite(sampleRate) || sampleRate < 0 || sampleRate > 1) {
    process.stderr.write(`ERROR: Invalid --sample-rate "${opts["sample-rate"]}". Expected 0..1.\n`);
    process.exit(2);
  }

  const runDir = resolve(opts["run-dir"]);
  const repoDir = resolve(opts.repo ?? process.cwd());
  if (!existsSync(runDir) || !statSync(runDir).isDirectory()) {
    process.stderr.write(`ERROR: --run-dir does not exist: ${runDir}\n`);
    process.exit(2);
  }

  const insideRes = runGit(repoDir, ["rev-parse", "--is-inside-work-tree"], { allowFail: true });
  if (!insideRes.ok || insideRes.stdout.trim() !== "true") {
    process.stderr.write(`ERROR: Not a git repository: ${repoDir}\n`);
    process.exit(2);
  }

  const headRes = runGit(repoDir, ["rev-parse", "--verify", "HEAD^{commit}"], { allowFail: true });
  const treeRes = runGit(repoDir, ["rev-parse", "--verify", "HEAD^{tree}"], { allowFail: true });
  if (!headRes.ok || !treeRes.ok) {
    process.stderr.write("ERROR: Unable to resolve live HEAD or HEAD^{tree}.\n");
    process.exit(2);
  }
  const liveHeadSha = headRes.stdout.trim();
  const liveTreeOid = treeRes.stdout.trim();

  if (opts["require-clean-tree"]) {
    const porcelain = runGit(repoDir, ["status", "--porcelain"]).stdout.trim();
    if (porcelain.length > 0) {
      const out = {
        schema_version: "1.0",
        status: "STALE_REVIEW",
        exit_code: 3,
        errors: ["Working tree is dirty (--require-clean-tree set)"],
      };
      if (opts.format === "json") {
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
      } else {
        process.stdout.write("STALE_REVIEW: Working tree is dirty (--require-clean-tree set)\n");
      }
      process.exit(3);
    }
  }

  let ledgerUpdates = [];
  if (opts["merge-shards"]) {
    const mergeRes = mergeWorkerShards(runDir, liveHeadSha, liveTreeOid);
    if (mergeRes.staleErrors.length > 0) {
      const out = {
        schema_version: "1.0",
        status: "STALE_REVIEW",
        exit_code: 3,
        stale_artifacts: mergeRes.staleErrors,
      };
      if (opts.format === "json") {
        process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
      } else {
        process.stdout.write(`STALE_REVIEW: ${mergeRes.staleErrors.length} shard(s) drifted from HEAD/tree\n`);
      }
      process.exit(3);
    }
    ledgerUpdates = mergeRes.ledgerUpdates;
  }

  const invPath = join(runDir, "pass0-inventory.json");
  const ledgerPath = join(runDir, "coverage-ledger.json");
  const findingsPath = join(runDir, "findings-and-receipts.json");
  const refutePath = join(runDir, "refutation-report.json");
  const intakePath = join(runDir, "intake-route.json");

  if (!existsSync(findingsPath)) {
    throw { exitCode: 2, message: `Missing required artifact: ${findingsPath}` };
  }
  if ((opts.mode === "codebase" || opts.mode === "untangle") && !existsSync(ledgerPath)) {
    throw { exitCode: 2, message: `Missing required coverage-ledger.json for mode="${opts.mode}"` };
  }

  const inventory = existsSync(invPath) ? readJsonStrict(invPath, "pass0-inventory.json") : null;
  const ledger = existsSync(ledgerPath) ? readJsonStrict(ledgerPath, "coverage-ledger.json") : null;
  const findingsDoc = readJsonStrict(findingsPath, "findings-and-receipts.json");
  const refuteDoc = existsSync(refutePath) ? readJsonStrict(refutePath, "refutation-report.json") : null;
  const intakeDoc = existsSync(intakePath) ? readJsonStrict(intakePath, "intake-route.json") : null;

  // 1. Anti-TOCTOU parity lock across ALL present artifacts (exit 3 immediately!)
  const staleArtifacts = [];
  for (const [label, doc] of [
    ["pass0-inventory.json", inventory],
    ["coverage-ledger.json", ledger],
    ["findings-and-receipts.json", findingsDoc],
    ["refutation-report.json", refuteDoc],
    ["intake-route.json", intakeDoc],
  ]) {
    if (!doc) continue;
    const drift = checkToctou(doc, label, liveHeadSha, liveTreeOid);
    if (drift) staleArtifacts.push(drift);
  }
  if (staleArtifacts.length > 0) {
    const out = {
      schema_version: "1.0",
      status: "STALE_REVIEW",
      exit_code: 3,
      stale_artifacts: staleArtifacts,
    };
    if (opts.format === "json") {
      process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
    } else {
      process.stdout.write(
        `STALE_REVIEW: ${staleArtifacts.map((s) => s.artifact).join(", ")} mismatch live HEAD/tree\n`,
      );
    }
    process.exit(3);
  }

  // Apply shard ledger updates if present
  if (ledger && ledgerUpdates.length > 0 && Array.isArray(ledger.units)) {
    const unitById = new Map(ledger.units.map((u) => [u.unit_id, u]));
    for (const upd of ledgerUpdates) {
      const target = unitById.get(upd.unit_id);
      if (!target) continue;
      if (upd.status) target.status = upd.status;
      if (upd.lines_read !== undefined) target.lines_read = upd.lines_read;
      if (upd.assigned_lens !== undefined) target.assigned_lens = upd.assigned_lens;
      if (Array.isArray(upd.finding_ids)) target.finding_ids = upd.finding_ids;
      if (Array.isArray(upd.clean_receipt_ids)) target.clean_receipt_ids = upd.clean_receipt_ids;
      if (upd.reason !== undefined) target.reason = upd.reason;
      if (upd.updated_by_worker !== undefined) target.updated_by_worker = upd.updated_by_worker;
    }
  }

  const verifyAnchor = createDiskAnchorVerifier(repoDir, liveHeadSha);
  const anchorAndVerdictErrors = [];
  const gateErrors = [];
  let anchorsRejected = 0;

  const premiseChecks = Array.isArray(findingsDoc.premise_checks) ? findingsDoc.premise_checks : [];
  const findings = Array.isArray(findingsDoc.findings) ? findingsDoc.findings : [];
  const cleanReceipts = Array.isArray(findingsDoc.clean_receipts) ? findingsDoc.clean_receipts : [];

  // 2. Verbatim disk anchor verification
  for (const pc of premiseChecks) {
    const err = verifyAnchor(pc.live_code_anchor, `premise_checks[${pc.premise_id ?? "?"}]`);
    if (err) {
      anchorsRejected += 1;
      anchorAndVerdictErrors.push(err);
    }
  }

  const findingById = new Map();
  for (const f of findings) {
    if (!f?.finding_id) {
      anchorAndVerdictErrors.push("findings[] entry missing finding_id");
      continue;
    }
    if (findingById.has(f.finding_id)) {
      anchorAndVerdictErrors.push(
        `finding ${f.finding_id}: duplicate finding_id in findings-and-receipts.json`,
      );
      continue;
    }
    findingById.set(f.finding_id, f);
    if (!Array.isArray(f.anchors) || f.anchors.length === 0) {
      anchorsRejected += 1;
      anchorAndVerdictErrors.push(`finding ${f.finding_id}: must include at least 1 anchor`);
      continue;
    }
    for (let i = 0; i < f.anchors.length; i += 1) {
      const err = verifyAnchor(f.anchors[i], `finding ${f.finding_id} anchor[${i}]`);
      if (err) {
        anchorsRejected += 1;
        anchorAndVerdictErrors.push(err);
      }
    }
  }

  const receiptById = new Map();
  const shallowReceiptIds = new Set();
  for (const cr of cleanReceipts) {
    if (!cr?.receipt_id) {
      gateErrors.push("clean_receipts[] entry missing receipt_id");
      continue;
    }
    receiptById.set(cr.receipt_id, cr);
    const err = verifyAnchor(cr.guard_anchor, `clean_receipt ${cr.receipt_id} guard_anchor`);
    if (err) {
      anchorsRejected += 1;
      anchorAndVerdictErrors.push(err);
    }
    if (
      cr.spot_audit_status === "SHALLOW_REJECTED" ||
      isShallowText(cr.adversarial_scenario_checked) ||
      isShallowText(cr.why_guard_holds)
    ) {
      shallowReceiptIds.add(cr.receipt_id);
      gateErrors.push(
        `clean_receipt ${cr.receipt_id}: shallow or bare clean sign-off rejected (requires substantive adversarial_scenario_checked and why_guard_holds)`,
      );
    }
  }

  // 3. 3-Verdict & sibling-sweep invariants
  const verdicts = Array.isArray(refuteDoc?.verdicts) ? refuteDoc.verdicts : [];
  const dismissalTrail = Array.isArray(refuteDoc?.dismissal_audit_trail)
    ? refuteDoc.dismissal_audit_trail
    : [];
  const deletionAudit = Array.isArray(refuteDoc?.deletion_preservation_audit)
    ? refuteDoc.deletion_preservation_audit
    : [];

  if (findings.length > 0 && !refuteDoc) {
    anchorAndVerdictErrors.push("refutation-report.json is required when findings[] is non-empty");
  }

  const dismissalByFinding = new Map();
  for (const d of dismissalTrail) {
    if (d?.finding_id) dismissalByFinding.set(d.finding_id, d);
    if (Array.isArray(d?.verifier_anchors)) {
      for (let i = 0; i < d.verifier_anchors.length; i += 1) {
        const err = verifyAnchor(d.verifier_anchors[i], `dismissal_audit_trail[${d.finding_id ?? "?"}][${i}]`);
        if (err) {
          anchorsRejected += 1;
          anchorAndVerdictErrors.push(err);
        }
      }
    }
  }

  const verdictByFinding = new Map();
  const seenVerdictIds = new Set();
  const confirmedBySev = { P0: 0, P1: 0, P2: 0, P3: 0 };
  let confirmedCount = 0;
  let refutedCount = 0;
  let unverifiedRuntimeCount = 0;
  let siblingsConfirmed = 0;

  for (const v of verdicts) {
    if (typeof v?.finding_id !== "string" || v.finding_id.trim() === "") {
      anchorAndVerdictErrors.push("verdicts[] entry missing finding_id");
      continue;
    }
    if (seenVerdictIds.has(v.finding_id)) {
      anchorAndVerdictErrors.push(
        `verdict ${v.finding_id}: duplicate finding_id in refutation-report.json verdicts[]`,
      );
      continue;
    }
    seenVerdictIds.add(v.finding_id);
    if (!findingById.has(v.finding_id)) {
      anchorAndVerdictErrors.push(
        `verdict ${v.finding_id}: unknown finding_id not present in findings-and-receipts.json`,
      );
      continue;
    }
    verdictByFinding.set(v.finding_id, v);

    if (!VALID_VERDICTS.has(v.verdict)) {
      anchorAndVerdictErrors.push(`verdict ${v.finding_id}: invalid verdict "${v.verdict}"`);
      continue;
    }

    if (!Array.isArray(v.verifier_anchors) || v.verifier_anchors.length === 0) {
      anchorsRejected += 1;
      anchorAndVerdictErrors.push(`verdict ${v.finding_id}: must include >=1 verifier_anchors`);
    } else {
      for (let i = 0; i < v.verifier_anchors.length; i += 1) {
        const err = verifyAnchor(v.verifier_anchors[i], `verdict ${v.finding_id} verifier_anchor[${i}]`);
        if (err) {
          anchorsRejected += 1;
          anchorAndVerdictErrors.push(err);
        }
      }
    }

    if (v.verdict === "CONFIRMED_EVIDENCE") {
      confirmedCount += 1;
      if (!VALID_SEVERITIES.has(v.final_severity)) {
        anchorAndVerdictErrors.push(
          `verdict ${v.finding_id}: CONFIRMED_EVIDENCE requires final_severity in P0..P3 (got ${JSON.stringify(v.final_severity)})`,
        );
      } else {
        confirmedBySev[v.final_severity] += 1;
      }
    } else {
      if (v.final_severity !== null) {
        anchorAndVerdictErrors.push(
          `verdict ${v.finding_id}: ${v.verdict} MUST set final_severity === null (got ${JSON.stringify(v.final_severity)})`,
        );
      }
    }

    if (v.verdict === "REFUTED_EVIDENCE") {
      refutedCount += 1;
      if (typeof v.neutralizing_evidence !== "string" || v.neutralizing_evidence.trim().length === 0) {
        anchorAndVerdictErrors.push(`verdict ${v.finding_id}: REFUTED_EVIDENCE requires non-empty neutralizing_evidence`);
      }
      const dismissal = dismissalByFinding.get(v.finding_id);
      if (!dismissal || typeof dismissal.refutation_reason !== "string" || dismissal.refutation_reason.trim().length === 0) {
        anchorAndVerdictErrors.push(`verdict ${v.finding_id}: REFUTED_EVIDENCE requires matching dismissal_audit_trail[] record`);
      }
    }

    if (v.verdict === "UNVERIFIED_RUNTIME") {
      unverifiedRuntimeCount += 1;
      if (typeof v.unverified_runtime_reason !== "string" || v.unverified_runtime_reason.trim().length === 0) {
        anchorAndVerdictErrors.push(
          `verdict ${v.finding_id}: UNVERIFIED_RUNTIME requires non-empty unverified_runtime_reason`,
        );
      }
      if (typeof v.recommended_dynamic_probe !== "string" || v.recommended_dynamic_probe.trim().length === 0) {
        anchorAndVerdictErrors.push(
          `verdict ${v.finding_id}: UNVERIFIED_RUNTIME requires non-empty recommended_dynamic_probe`,
        );
      }
    }

    if (v.sibling_sweep && typeof v.sibling_sweep === "object") {
      const ss = v.sibling_sweep;
      if (typeof ss.depth === "number" && ss.depth > 1) {
        anchorAndVerdictErrors.push(`verdict ${v.finding_id}: sibling_sweep.depth (${ss.depth}) exceeds max 1`);
      }
      if (typeof ss.max_siblings === "number" && ss.max_siblings > 5) {
        anchorAndVerdictErrors.push(
          `verdict ${v.finding_id}: sibling_sweep.max_siblings (${ss.max_siblings}) exceeds max 5`,
        );
      }
      if (Array.isArray(ss.confirmed_siblings)) {
        if (ss.confirmed_siblings.length > 5) {
          anchorAndVerdictErrors.push(
            `verdict ${v.finding_id}: sibling_sweep.confirmed_siblings (${ss.confirmed_siblings.length}) exceeds max 5`,
          );
        }
        siblingsConfirmed += ss.confirmed_siblings.length;
      }
    }
  }

  for (const fid of findingById.keys()) {
    if (!verdictByFinding.has(fid)) {
      anchorAndVerdictErrors.push(`finding ${fid}: missing Pass-3 verdict in refutation-report.json`);
    }
  }

  // 4. Deterministic SHA-seeded Parnas clean-receipt spot-audit sampling (exit 6 if unaudited)
  const seed = opts.seed ?? liveHeadSha;
  const t1SecReceipts = cleanReceipts.filter(
    (cr) => cr.tier === "T1_HOTSPOT" && cr.security_or_concurrency === true,
  );
  const t1OtherReceipts = cleanReceipts
    .filter((cr) => cr.tier === "T1_HOTSPOT" && cr.security_or_concurrency !== true)
    .sort((a, b) =>
      sha256Hex(`${seed}:${a.receipt_id}`).localeCompare(sha256Hex(`${seed}:${b.receipt_id}`)),
    );
  const sampleCount =
    sampleRate > 0 && t1OtherReceipts.length > 0
      ? Math.min(t1OtherReceipts.length, Math.ceil(t1OtherReceipts.length * sampleRate))
      : 0;
  const selectedForSpotAudit = [...t1SecReceipts, ...t1OtherReceipts.slice(0, sampleCount)];
  const spotAuditRequired = [];
  let spotAuditedValidCount = 0;

  for (const cr of selectedForSpotAudit) {
    if (cr.spot_audit_status === "VALID" && !shallowReceiptIds.has(cr.receipt_id)) {
      spotAuditedValidCount += 1;
    } else {
      spotAuditRequired.push(cr.receipt_id);
      gateErrors.push(
        `clean_receipt ${cr.receipt_id}: selected for mandatory spot-audit (status="${cr.spot_audit_status ?? "MISSING"}")`,
      );
    }
  }

  // 5. Deletion Preservation Audit (Law T4) — RESCUE_REQUIRED blocks merge (exit 6)
  let deletionsRescued = 0;
  for (const del of deletionAudit) {
    if (!VALID_DELETION_VERDICTS.has(del?.verdict)) {
      anchorAndVerdictErrors.push(
        `deletion_preservation_audit[${del?.deleted_item ?? "?"}]: invalid verdict "${del?.verdict}"`,
      );
      continue;
    }
    if (del.verdict === "RESCUE_REQUIRED") {
      deletionsRescued += 1;
      gateErrors.push(
        `deletion_preservation_audit: RESCUE_REQUIRED for "${del.deleted_item}" (${del.preservation_evidence ?? "contract not preserved"})`,
      );
    }
  }

  // 6. Hard Coverage Ledger Gate (exit 6)
  let gateSummary = null;
  if (ledger && Array.isArray(ledger.units)) {
    let t1Total = 0;
    let t1Inspected = 0;
    let seamsTotal = 0;
    let seamsInspected = 0;
    let journeysTotal = 0;
    let journeysInspected = 0;
    let deferredCold = 0;
    let outOfScope = 0;
    let unverifiedScope = 0;

    const existingManifestById = new Map(
      (Array.isArray(ledger.unverified_scope_manifest) ? ledger.unverified_scope_manifest : []).map(
        (m) => [m.unit_id, m],
      ),
    );
    const updatedManifest = [];

    for (const u of ledger.units) {
      if (!VALID_UNIT_STATUSES.has(u.status)) {
        gateErrors.push(`coverage-ledger unit ${u.unit_id}: invalid status "${u.status}"`);
        continue;
      }

      if (u.tier === "T1_HOTSPOT") t1Total += 1;
      if (u.tier === "SEAM_MANDATORY") seamsTotal += 1;
      if (u.tier === "JOURNEY_MANDATORY") journeysTotal += 1;

      if (u.status === "DEFERRED_COLD") {
        deferredCold += 1;
        if (u.tier !== "T3_COLD") {
          gateErrors.push(`coverage-ledger unit ${u.unit_id}: DEFERRED_COLD forbidden on tier ${u.tier}`);
        }
      } else if (u.status === "OUT_OF_SCOPE") {
        outOfScope += 1;
      } else if (u.status === "UNVERIFIED_SCOPE") {
        unverifiedScope += 1;
      }

      let unitValidlyInspected = false;
      if (u.status === "INSPECTED_FINDING") {
        const fids = Array.isArray(u.finding_ids) ? u.finding_ids : [];
        if (fids.length === 0 || !fids.every((fid) => findingById.has(fid))) {
          gateErrors.push(
            `coverage-ledger unit ${u.unit_id}: INSPECTED_FINDING requires valid finding_ids present on disk`,
          );
        } else {
          unitValidlyInspected = true;
        }
      } else if (u.status === "INSPECTED_CLEAN") {
        const rids = Array.isArray(u.clean_receipt_ids) ? u.clean_receipt_ids : [];
        if (
          rids.length === 0 ||
          !rids.every((rid) => receiptById.has(rid) && !shallowReceiptIds.has(rid))
        ) {
          gateErrors.push(
            `coverage-ledger unit ${u.unit_id}: INSPECTED_CLEAN requires valid non-shallow clean_receipt_ids on disk`,
          );
        } else {
          unitValidlyInspected = true;
        }
      }

      if (unitValidlyInspected) {
        if (u.tier === "T1_HOTSPOT") t1Inspected += 1;
        if (u.tier === "SEAM_MANDATORY") seamsInspected += 1;
        if (u.tier === "JOURNEY_MANDATORY") journeysInspected += 1;
      } else {
        if (MANDATORY_TIERS.has(u.tier)) {
          gateErrors.push(
            `coverage-ledger unit ${u.unit_id} (${u.tier}): uninspected status "${u.status}" blocks DONE`,
          );
        }
        updatedManifest.push({
          unit_id: u.unit_id,
          status: u.status,
          reason:
            u.reason ??
            existingManifestById.get(u.unit_id)?.reason ??
            `Not inspected (${u.status})`,
        });
      }
    }

    const ledgerPassed =
      anchorAndVerdictErrors.length === 0 &&
      gateErrors.length === 0 &&
      t1Inspected === t1Total &&
      seamsInspected === seamsTotal &&
      journeysInspected === journeysTotal;

    gateSummary = {
      t1_total: t1Total,
      t1_inspected: t1Inspected,
      seams_total: seamsTotal,
      seams_inspected: seamsInspected,
      journeys_total: journeysTotal,
      journeys_inspected: journeysInspected,
      deferred_cold: deferredCold,
      out_of_scope: outOfScope,
      unverified_scope: unverifiedScope,
      gate_status: ledgerPassed ? "PASS" : "BLOCKED",
    };

    ledger.unverified_scope_manifest = updatedManifest;
    ledger.gate_summary = gateSummary;
    writeAtomic(ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`);
  }

  // 7. Write deterministic_counters into refutation-report.json
  const deterministicCounters = {
    computed_by: "pass3-verify-gate.mjs",
    candidates_total: findings.length,
    anchors_rejected_stale_or_invalid: anchorsRejected,
    confirmed_evidence: confirmedCount,
    confirmed_by_severity: confirmedBySev,
    refuted_evidence: refutedCount,
    unverified_runtime: unverifiedRuntimeCount,
    siblings_confirmed: siblingsConfirmed,
    deletions_rescued: deletionsRescued,
    clean_receipts_spot_audited: spotAuditedValidCount,
    clean_receipts_rejected_shallow: shallowReceiptIds.size,
  };

  if (refuteDoc) {
    refuteDoc.deterministic_counters = deterministicCounters;
    writeAtomic(refutePath, `${JSON.stringify(refuteDoc, null, 2)}\n`);
  }

  let exitCode = 0;
  let status = "PASS";
  if (anchorAndVerdictErrors.length > 0) {
    exitCode = 5;
    status = "INVALID_ANCHOR_OR_VERDICT";
  } else if (gateErrors.length > 0) {
    exitCode = 6;
    status = "BLOCKED_LEDGER_OR_RECEIPT";
  }

  const output = {
    schema_version: "1.0",
    status,
    exit_code: exitCode,
    mode: opts.mode,
    head_sha: liveHeadSha,
    head_tree_oid: liveTreeOid,
    deterministic_counters: deterministicCounters,
    gate_summary: gateSummary,
    spot_audit_required: spotAuditRequired,
    anchor_and_verdict_errors: anchorAndVerdictErrors,
    gate_errors: gateErrors,
  };

  if (opts.format === "json") {
    process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  } else {
    process.stdout.write(
      `status=${status} confirmed=${confirmedCount} refuted=${refutedCount} unverified_runtime=${unverifiedRuntimeCount} anchor_errors=${anchorAndVerdictErrors.length} gate_errors=${gateErrors.length}\n`,
    );
  }

  if (exitCode !== 0) {
    for (const err of [...anchorAndVerdictErrors, ...gateErrors]) {
      process.stderr.write(`ERROR: ${err}\n`);
    }
  }

  process.exit(exitCode);
}

try {
  main();
} catch (err) {
  if (err && typeof err === "object" && typeof err.exitCode === "number") {
    process.stderr.write(`ERROR: ${err.message}\n`);
    process.exit(err.exitCode);
  }
  process.stderr.write(`ERROR: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}

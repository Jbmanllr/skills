#!/usr/bin/env node
/**
 * check-dogfood.mjs — Cross-OS dogfooding gate running the repo's own
 * bundled static scanners (`seam-scan.mjs` and `weak-assert-scan.mjs`)
 * against the repository's production sources and test files.
 *
 * Mirrors `scripts/run-tests.mjs` test discovery without relying on shell globs.
 * Zero dependencies. Node.js >= 22. Non-interactive.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SEAM_SCAN_SCRIPT = join(REPO_ROOT, "skills", "proof-pruning", "scripts", "seam-scan.mjs");
const WEAK_ASSERT_SCRIPT = join(REPO_ROOT, "skills", "spec-tdd", "scripts", "weak-assert-scan.mjs");

const CANDIDATE_SRC_DIRS = [
  "skills",
  "scripts",
  "docs/engineering-wiki/_protocol/scripts",
  "tools/skill-doctor/src",
];
const TEST_GLOBS = [
  "scripts/**/*.test.mjs",
  "docs/engineering-wiki/_protocol/scripts/**/*.test.mjs",
  "tools/skill-doctor/tests/**/*.test.ts",
];

const CLI_USAGE =
  "Usage: node scripts/check-dogfood.mjs [--root <dir>] [--format <text|json>] [--help]\n";

function collectFiles(dir, suffixRegex, out) {
  if (!existsSync(dir)) return;
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(abs, suffixRegex, out);
    } else if (entry.isFile() && suffixRegex.test(entry.name)) {
      out.push(abs);
    }
  }
}

function discoverTestFiles(rootDir) {
  const files = [];
  collectFiles(join(rootDir, "scripts"), /\.test\.mjs$/, files);
  collectFiles(join(rootDir, "docs", "engineering-wiki", "_protocol", "scripts"), /\.test\.mjs$/, files);
  collectFiles(join(rootDir, "tools", "skill-doctor", "tests"), /\.test\.ts$/, files);
  return files;
}

function parseScannerJson(name, res) {
  const raw = (res.stdout ?? "").trim();
  if (!raw) {
    return {
      ok: false,
      parseError: `${name} produced empty stdout (exit ${res.status}): ${(res.stderr ?? "").trim()}`,
      data: null,
    };
  }
  try {
    return { ok: true, parseError: null, data: JSON.parse(raw) };
  } catch (err) {
    return {
      ok: false,
      parseError: `${name} emitted invalid JSON (exit ${res.status}): ${err instanceof Error ? err.message : String(err)}`,
      data: null,
    };
  }
}

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: false,
      strict: true,
      options: {
        root: { type: "string" },
        format: { type: "string", default: "text" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`CLI error: ${msg}\n${CLI_USAGE}`);
    process.exitCode = 64;
    return;
  }

  const { values } = parsed;
  if (values.help) {
    process.stdout.write(CLI_USAGE);
    process.exitCode = 0;
    return;
  }

  const format = values.format ?? "text";
  if (format !== "text" && format !== "json") {
    process.stderr.write(`CLI error: invalid --format "${format}" (expected "text" or "json")\n${CLI_USAGE}`);
    process.exitCode = 64;
    return;
  }

  const targetRoot = values.root ? resolve(values.root) : REPO_ROOT;
  const srcDirs = CANDIDATE_SRC_DIRS.filter((rel) => existsSync(join(targetRoot, rel)));
  if (srcDirs.length === 0) {
    process.stderr.write(
      `ERROR: No production source directories (${CANDIDATE_SRC_DIRS.join(", ")}) found under ${targetRoot}\n`,
    );
    process.exitCode = 2;
    return;
  }

  const testFiles = discoverTestFiles(targetRoot);
  if (testFiles.length === 0) {
    process.stderr.write(`ERROR: No test files discovered under ${targetRoot}\n`);
    process.exitCode = 2;
    return;
  }

  const seamRes = spawnSync(
    process.execPath,
    [
      SEAM_SCAN_SCRIPT,
      "--root",
      targetRoot,
      "--src-dirs",
      srcDirs.join(","),
      "--test-globs",
      TEST_GLOBS.join(","),
      "--format",
      "json",
    ],
    { cwd: targetRoot, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );

  const weakRes = spawnSync(
    process.execPath,
    [WEAK_ASSERT_SCRIPT, "--files", ...testFiles, "--format", "json"],
    { cwd: targetRoot, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );

  const seamParsed = parseScannerJson("seam-scan", seamRes);
  const weakParsed = parseScannerJson("weak-assert-scan", weakRes);

  const seamUnexpectedExit = Boolean(seamRes.error) || (seamRes.status !== 0 && seamRes.status !== 1);
  const weakUnexpectedExit = Boolean(weakRes.error) || (weakRes.status !== 0 && weakRes.status !== 1);

  if (!seamParsed.ok || !weakParsed.ok || seamUnexpectedExit || weakUnexpectedExit) {
    const errors = [seamParsed.parseError, weakParsed.parseError].filter(Boolean);
    if (seamRes.error) {
      errors.push(`seam-scan spawn error: ${seamRes.error.message}`);
    } else if (seamUnexpectedExit) {
      errors.push(
        `seam-scan exited ${seamRes.status ?? `signal ${seamRes.signal ?? "unknown"}`}: ${(seamRes.stderr ?? "").trim()}`,
      );
    }
    if (weakRes.error) {
      errors.push(`weak-assert-scan spawn error: ${weakRes.error.message}`);
    } else if (weakUnexpectedExit) {
      errors.push(
        `weak-assert-scan exited ${weakRes.status ?? `signal ${weakRes.signal ?? "unknown"}`}: ${(weakRes.stderr ?? "").trim()}`,
      );
    }
    for (const msg of errors) {
      process.stderr.write(`ERROR: ${msg}\n`);
    }
    process.exitCode = 2;
    return;
  }

  const seamData = seamParsed.data;
  const weakData = weakParsed.data;

  const seamBlocking = seamData.summary?.blockingCount ?? 0;
  const weakBlocking = weakData.summary?.blockingCount ?? 0;
  const seamUnsupported = Array.isArray(seamData.unsupportedFiles) ? seamData.unsupportedFiles : [];
  const weakUnsupported = Array.isArray(weakData.unsupportedFiles) ? weakData.unsupportedFiles : [];
  const ok =
    seamRes.status === 0 &&
    weakRes.status === 0 &&
    seamBlocking === 0 &&
    weakBlocking === 0 &&
    seamUnsupported.length === 0 &&
    weakUnsupported.length === 0;

  const report = {
    ok,
    root: targetRoot,
    srcDirs,
    testFilesCount: testFiles.length,
    seamScan: {
      exitCode: seamRes.status ?? 1,
      scannedSourceCount: seamData.summary?.scannedSourceCount ?? 0,
      discoveredTestCount: seamData.summary?.discoveredTestCount ?? 0,
      orphanCount: seamData.summary?.orphanCount ?? 0,
      blockingFindings: seamBlocking,
      advisoryFindings: seamData.summary?.advisoryCount ?? 0,
      unsupportedFiles: seamUnsupported,
      findings: seamData.findings ?? [],
    },
    weakAssertScan: {
      exitCode: weakRes.status ?? 1,
      scannedCount: weakData.summary?.scannedCount ?? 0,
      blockingFindings: weakBlocking,
      advisoryFindings: weakData.summary?.advisoryCount ?? 0,
      unsupportedFiles: weakUnsupported,
      findings: weakData.findings ?? [],
    },
  };

  if (format === "json") {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exitCode = ok ? 0 : 1;
    return;
  }

  if (!ok) {
    let wroteDiagnostic = false;
    for (const f of report.seamScan.findings) {
      if (f.severity !== "advisory") {
        process.stderr.write(`ERROR: [seam-scan/${f.rule}] ${f.file}:${f.line}: ${f.message}\n`);
        wroteDiagnostic = true;
      }
    }
    for (const u of report.seamScan.unsupportedFiles) {
      const file = typeof u === "string" ? u : (u?.file ?? String(u));
      const reason = typeof u === "object" && u?.reason ? `: ${u.reason}` : "";
      process.stderr.write(`ERROR: [seam-scan/unsupported-file] ${file}${reason}\n`);
      wroteDiagnostic = true;
    }
    for (const f of report.weakAssertScan.findings) {
      if (f.severity !== "advisory") {
        process.stderr.write(`ERROR: [weak-assert-scan/${f.rule}] ${f.file}:${f.line}: ${f.message}\n`);
        wroteDiagnostic = true;
      }
    }
    for (const u of report.weakAssertScan.unsupportedFiles) {
      const file = typeof u === "string" ? u : (u?.file ?? String(u));
      const reason = typeof u === "object" && u?.reason ? `: ${u.reason}` : "";
      process.stderr.write(`ERROR: [weak-assert-scan/unsupported-file] ${file}${reason}\n`);
      wroteDiagnostic = true;
    }
    if (seamRes.status !== 0 && report.seamScan.blockingFindings === 0) {
      const detail = (seamRes.stderr ?? "").trim();
      process.stderr.write(
        `ERROR: seam-scan exited with unexpected status ${seamRes.status ?? "null"}${detail ? `: ${detail}` : ""}\n`,
      );
      wroteDiagnostic = true;
    }
    if (weakRes.status !== 0 && report.weakAssertScan.blockingFindings === 0) {
      const detail = (weakRes.stderr ?? "").trim();
      process.stderr.write(
        `ERROR: weak-assert-scan exited with unexpected status ${weakRes.status ?? "null"}${detail ? `: ${detail}` : ""}\n`,
      );
      wroteDiagnostic = true;
    }
    if (!wroteDiagnostic) {
      process.stderr.write(
        `ERROR: dogfood gate failed (seam-scan exit=${report.seamScan.exitCode}, blocking=${report.seamScan.blockingFindings}, unsupported=${report.seamScan.unsupportedFiles.length}; weak-assert-scan exit=${report.weakAssertScan.exitCode}, blocking=${report.weakAssertScan.blockingFindings}, unsupported=${report.weakAssertScan.unsupportedFiles.length})\n`,
      );
    }
    process.exitCode = 1;
    return;
  }

  process.stdout.write(
    `Dogfood scanners passed (seam-scan: ${report.seamScan.scannedSourceCount} sources / ${report.seamScan.discoveredTestCount} tests; weak-assert-scan: ${report.weakAssertScan.scannedCount} tests; 0 blocking findings, 0 unsupported files).\n`,
  );
}

main();

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const HARNESS_GATE = resolve(REPO_ROOT, "skills/harness-gating/scripts/harness-gate.mjs");
const GATE_PROBE = resolve(REPO_ROOT, "skills/harness-gating/scripts/gate-probe.mjs");
const GATE_RESUME = resolve(REPO_ROOT, "skills/harness-gating/scripts/gate-resume.mjs");
const GATE_PROBE_URL = pathToFileURL(GATE_PROBE).href;
const GATE_RESUME_URL = pathToFileURL(GATE_RESUME).href;

function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runNodeScript(scriptPath, args, opts = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: opts.cwd ?? REPO_ROOT,
    encoding: "utf8",
    env: opts.env ?? process.env,
    timeout: opts.timeout ?? 20_000,
    maxBuffer: opts.maxBuffer ?? 32 * 1024 * 1024,
  });
}

function git(cwd, ...args) {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_COMMON_DIR;
  delete env.GIT_OBJECT_DIRECTORY;
  delete env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
  env.GIT_AUTHOR_NAME = "Test Runner";
  env.GIT_AUTHOR_EMAIL = "runner@example.invalid";
  env.GIT_COMMITTER_NAME = "Test Runner";
  env.GIT_COMMITTER_EMAIL = "runner@example.invalid";
  const res = spawnSync("git", args, { cwd, encoding: "utf8", env });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${res.status}): ${res.stderr}`);
  }
  return res.stdout.trim();
}

function initGitRepo(dir) {
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "commit.gpgsign", "false");
}

function parseJsonStdout(res) {
  assert.ok(
    res.stdout.trim().length > 0,
    `Expected JSON on stdout, got empty stdout (stderr=${res.stderr})`,
  );
  return JSON.parse(res.stdout);
}

// ============================================================================
// Slice 1 (Req 3): Strict .gate-plan.json schema validation (exit 2)
// ============================================================================

test("Req 3: malformed .gate-plan.json schemas exit 2 with descriptive field/tier/index errors", () => {
  const invalidCases = [
    {
      label: "array root",
      content: JSON.stringify([]),
      expectedPattern: /object/i,
    },
    {
      label: "empty baseRef",
      content: JSON.stringify({ baseRef: "   " }),
      expectedPattern: /baseRef/,
    },
    {
      label: "non-string baseRef",
      content: JSON.stringify({ baseRef: 42 }),
      expectedPattern: /baseRef/,
    },
    {
      label: "non-array docsPatterns",
      content: JSON.stringify({ docsPatterns: "^docs/" }),
      expectedPattern: /docsPatterns/,
    },
    {
      label: "empty string in docsPatterns",
      content: JSON.stringify({ docsPatterns: ["^docs/", ""] }),
      expectedPattern: /docsPatterns.*1/,
    },
    {
      label: "invalid regex in docsPatterns",
      content: JSON.stringify({ docsPatterns: ["[unclosed"] }),
      expectedPattern: /docsPatterns.*0/,
    },
    {
      label: "non-array globalEscalation",
      content: JSON.stringify({ globalEscalation: "^package\\.json$" }),
      expectedPattern: /globalEscalation/,
    },
    {
      label: "empty string in globalEscalation",
      content: JSON.stringify({ globalEscalation: [""] }),
      expectedPattern: /globalEscalation.*0/,
    },
    {
      label: "invalid regex in globalEscalation",
      content: JSON.stringify({ globalEscalation: ["^a", "(unclosed"] }),
      expectedPattern: /globalEscalation.*1/,
    },
    {
      label: "non-object tiers (array)",
      content: JSON.stringify({ tiers: ["^src/"] }),
      expectedPattern: /tiers/,
    },
    {
      label: "non-array tier value",
      content: JSON.stringify({ tiers: { unit: "^src/" } }),
      expectedPattern: /tiers\.unit/,
    },
    {
      label: "empty string in tier pattern list (must not silently compile to /(?:)/)",
      content: JSON.stringify({ tiers: { unit: ["^src/", ""] } }),
      expectedPattern: /tiers\.unit.*1/,
    },
    {
      label: "non-string element in tier pattern list",
      content: JSON.stringify({ tiers: { api: [123] } }),
      expectedPattern: /tiers\.api.*0/,
    },
    {
      label: "invalid regex in tier pattern list",
      content: JSON.stringify({ tiers: { e2e: ["^e2e/", "[bad"] } }),
      expectedPattern: /tiers\.e2e.*1/,
    },
  ];

  withTempDir("gp-schema-", (dir) => {
    initGitRepo(dir);
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src/index.ts"), "export const x = 1;\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");

    for (const tc of invalidCases) {
      const cfgPath = join(dir, "bad-plan.json");
      writeFileSync(cfgPath, tc.content, "utf8");
      const res = runNodeScript(HARNESS_GATE, [
        "--plan",
        "--repo",
        dir,
        "--config",
        cfgPath,
        "--format",
        "json",
      ]);
      assert.equal(
        res.status,
        2,
        `Case "${tc.label}" should exit 2, got ${res.status} (stdout=${res.stdout} stderr=${res.stderr})`,
      );
      assert.match(
        res.stderr,
        tc.expectedPattern,
        `Case "${tc.label}" stderr should match ${tc.expectedPattern}, got: ${res.stderr}`,
      );
    }
  });
});

// ============================================================================
// Slice 2 (Req 1): globalEscalation evaluated FIRST + escalation fields
// ============================================================================

test("Req 1: globalEscalation overrides broad tier regexes and passive docs, and escalationReason covers all escalation modes", () => {
  withTempDir("gp-global-esc-", (dir) => {
    initGitRepo(dir);
    mkdirSync(join(dir, "apps/web"), { recursive: true });
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(
      join(dir, ".gate-plan.json"),
      JSON.stringify({
        baseRef: "main",
        globalEscalation: ["^apps/web/next\\.config\\.", "^package\\.json$", "^docs/security\\.md$"],
        tiers: {
          app: ["^apps/"],
          api: ["^api/"],
          db: ["^db/"],
        },
      }),
      "utf8",
    );
    writeFileSync(join(dir, "apps/web/button.tsx"), "export const B = 1;\n", "utf8");
    writeFileSync(join(dir, "apps/web/next.config.mjs"), "export default {};\n", "utf8");
    writeFileSync(join(dir, "package.json"), '{"name":"demo"}\n', "utf8");
    writeFileSync(join(dir, "docs/security.md"), "# Policy\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "main base");

    // 1. Clean empty diff on main -> no_base_or_empty_diff
    const emptyPlanRes = runNodeScript(HARNESS_GATE, [
      "--plan",
      "--repo",
      dir,
      "--format",
      "json",
    ]);
    assert.equal(emptyPlanRes.status, 0, emptyPlanRes.stderr);
    const emptyPlan = parseJsonStdout(emptyPlanRes);
    assert.deepEqual(emptyPlan.selectedTiers, ["app", "api", "db"]);
    assert.equal(emptyPlan.escalated, true);
    assert.equal(emptyPlan.escalationReason, "no_base_or_empty_diff");
    assert.deepEqual(emptyPlan.escalationMatches, []);

    // 2. Normal matched tier file (apps/web/button.tsx) -> not escalated
    git(dir, "checkout", "-q", "-b", "feat-app");
    writeFileSync(join(dir, "apps/web/button.tsx"), "export const B = 2;\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "update button");
    const appPlan = parseJsonStdout(
      runNodeScript(HARNESS_GATE, ["--plan", "--repo", dir, "--format", "json"]),
    );
    assert.deepEqual(appPlan.selectedTiers, ["app"]);
    assert.equal(appPlan.escalated, false);
    assert.equal(appPlan.escalationReason, null);
    assert.deepEqual(appPlan.escalationMatches, []);

    // 3. globalEscalation overrides broad ^apps/ tier regex (and returns sorted unique escalationMatches)
    git(dir, "checkout", "-q", "-b", "feat-next-config", "main");
    writeFileSync(join(dir, "apps/web/next.config.mjs"), "export default { strict: true };\n", "utf8");
    writeFileSync(join(dir, "package.json"), '{"name":"demo","version":"1.0.1"}\n', "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "touch next.config and package.json");
    const escPlan = parseJsonStdout(
      runNodeScript(HARNESS_GATE, ["--plan", "--repo", dir, "--format", "json"]),
    );
    assert.equal(escPlan.docsOnly, false);
    assert.deepEqual(escPlan.selectedTiers, ["app", "api", "db"]);
    assert.equal(escPlan.escalated, true);
    assert.equal(escPlan.escalationReason, "global_escalation_match");
    assert.deepEqual(escPlan.escalationMatches, ["apps/web/next.config.mjs", "package.json"]);

    // 4. globalEscalation matching a markdown doc forces docsOnly=false and escalates
    git(dir, "checkout", "-q", "-b", "feat-sec-doc", "main");
    writeFileSync(join(dir, "docs/security.md"), "# Policy v2\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "update security doc");
    const secDocPlan = parseJsonStdout(
      runNodeScript(HARNESS_GATE, ["--plan", "--repo", dir, "--format", "json"]),
    );
    assert.equal(secDocPlan.docsOnly, false);
    assert.deepEqual(secDocPlan.selectedTiers, ["app", "api", "db"]);
    assert.equal(secDocPlan.escalated, true);
    assert.equal(secDocPlan.escalationReason, "global_escalation_match");
    assert.deepEqual(secDocPlan.escalationMatches, ["docs/security.md"]);

    // 5. Unmatched non-doc file -> unmatched_changed_file
    git(dir, "checkout", "-q", "-b", "feat-unmatched", "main");
    mkdirSync(join(dir, "infra"), { recursive: true });
    writeFileSync(join(dir, "infra/deploy.sh"), "#!/bin/sh\necho hi\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "add deploy script");
    const unmatchedPlan = parseJsonStdout(
      runNodeScript(HARNESS_GATE, ["--plan", "--repo", dir, "--format", "json"]),
    );
    assert.deepEqual(unmatchedPlan.selectedTiers, ["app", "api", "db"]);
    assert.equal(unmatchedPlan.escalated, true);
    assert.equal(unmatchedPlan.escalationReason, "unmatched_changed_file");
    assert.deepEqual(unmatchedPlan.escalationMatches, []);

    // 6. git diff failure -> git_diff_failed
    const blobSha = git(dir, "rev-parse", "HEAD:docs/security.md");
    git(dir, "tag", "bad-blob", blobSha);
    const diffFailPlan = parseJsonStdout(
      runNodeScript(HARNESS_GATE, [
        "--plan",
        "--repo",
        dir,
        "--base",
        "bad-blob",
        "--format",
        "json",
      ]),
    );
    assert.equal(diffFailPlan.docsOnly, false);
    assert.deepEqual(diffFailPlan.selectedTiers, ["app", "api", "db"]);
    assert.equal(diffFailPlan.escalated, true);
    assert.equal(diffFailPlan.escalationReason, "git_diff_failed");
  });
});

// ============================================================================
// Slice 3 (Req 2): Passive docs excluded from unmatched escalation
// ============================================================================

test("Req 2: mixed PR with passive docs does not escalate, docsOnly without docs tier returns [], and deny-listed docs still escalate", () => {
  withTempDir("gp-passive-docs-", (dir) => {
    initGitRepo(dir);
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(
      join(dir, ".gate-plan.json"),
      JSON.stringify({
        baseRef: "main",
        tiers: {
          unit: ["^src/"],
          e2e: ["^e2e/"],
        },
      }),
      "utf8",
    );
    writeFileSync(join(dir, "src/math.ts"), "export const add = (a, b) => a + b;\n", "utf8");
    writeFileSync(join(dir, "README.md"), "# Demo\n", "utf8");
    writeFileSync(join(dir, "docs/guide.md"), "# Guide\n", "utf8");
    writeFileSync(join(dir, "AGENTS.md"), "# Agent Rules\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "main base");

    // 1. Mixed PR (src/math.ts + README.md) without a dummy "docs" tier -> selects only ["unit"], no escalation
    git(dir, "checkout", "-q", "-b", "mixed-pr");
    writeFileSync(join(dir, "src/math.ts"), "export const add = (a, b) => a + b + 0;\n", "utf8");
    writeFileSync(join(dir, "README.md"), "# Demo v2\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "code + readme");
    const mixedPlan = parseJsonStdout(
      runNodeScript(HARNESS_GATE, ["--plan", "--repo", dir, "--format", "json"]),
    );
    assert.equal(mixedPlan.docsOnly, false);
    assert.deepEqual(mixedPlan.selectedTiers, ["unit"]);
    assert.equal(mixedPlan.escalated, false);
    assert.equal(mixedPlan.escalationReason, null);

    // 2. Docs-only PR (README.md + docs/guide.md) with NO "docs" tier -> selectedTiers: [], escalated: false
    git(dir, "checkout", "-q", "-b", "docs-only-no-tier", "main");
    writeFileSync(join(dir, "README.md"), "# Demo v3\n", "utf8");
    writeFileSync(join(dir, "docs/guide.md"), "# Guide v2\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "passive docs only");
    const docsOnlyPlan = parseJsonStdout(
      runNodeScript(HARNESS_GATE, ["--plan", "--repo", dir, "--format", "json"]),
    );
    assert.equal(docsOnlyPlan.docsOnly, true);
    assert.deepEqual(docsOnlyPlan.selectedTiers, []);
    assert.equal(docsOnlyPlan.escalated, false);
    assert.equal(docsOnlyPlan.escalationReason, null);

    // 3. Docs-only PR with explicit "docs" tier -> selects ["docs"], escalated: false
    withTempDir("gp-ext-cfg-", (cfgDir) => {
      const extCfg = join(cfgDir, "plan.json");
      writeFileSync(
        extCfg,
        JSON.stringify({
          baseRef: "main",
          tiers: {
            unit: ["^src/"],
            docs: ["^docs/"],
          },
        }),
        "utf8",
      );
      const explicitDocsTierPlan = parseJsonStdout(
        runNodeScript(HARNESS_GATE, [
          "--plan",
          "--repo",
          dir,
          "--config",
          extCfg,
          "--format",
          "json",
        ]),
      );
      assert.equal(explicitDocsTierPlan.docsOnly, true);
      assert.deepEqual(explicitDocsTierPlan.selectedTiers, ["docs"]);
      assert.equal(explicitDocsTierPlan.escalated, false);
      assert.equal(explicitDocsTierPlan.escalationReason, null);
    });

    // 4. Mixed PR editing deny-listed AGENTS.md + src/math.ts -> MUST escalate!
    git(dir, "checkout", "-q", "-b", "mixed-agents-md", "main");
    writeFileSync(join(dir, "src/math.ts"), "export const add = (a, b) => b + a;\n", "utf8");
    writeFileSync(join(dir, "AGENTS.md"), "# Agent Rules v2\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "code + AGENTS.md");
    const agentsPlan = parseJsonStdout(
      runNodeScript(HARNESS_GATE, ["--plan", "--repo", dir, "--format", "json"]),
    );
    assert.equal(agentsPlan.docsOnly, false);
    assert.deepEqual(agentsPlan.selectedTiers, ["unit", "e2e"]);
    assert.equal(agentsPlan.escalated, true);
    assert.equal(agentsPlan.escalationReason, "unmatched_changed_file");
  });
});

// ============================================================================
// Slice 4 (Req 4): Preserve rename source paths (committed & staged)
// ============================================================================

test("Req 4: committed and staged renames preserve both source and destination paths across tier boundaries", async () => {
  const { inspectGitCleanTree } = await import(GATE_PROBE_URL);

  withTempDir("gp-renames-", (dir) => {
    initGitRepo(dir);
    mkdirSync(join(dir, "migrations"), { recursive: true });
    mkdirSync(join(dir, "auth"), { recursive: true });
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(
      join(dir, ".gate-plan.json"),
      JSON.stringify({
        baseRef: "main",
        globalEscalation: ["^auth/"],
        tiers: {
          unit: ["^src/"],
          db: ["^migrations/"],
        },
      }),
      "utf8",
    );
    writeFileSync(
      join(dir, "migrations/001.sql"),
      "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL);\n",
      "utf8",
    );
    writeFileSync(
      join(dir, "auth/guard.ts"),
      "export function requireAuth(token: string) { return token.length > 0; }\n",
      "utf8",
    );
    writeFileSync(join(dir, "src/util.ts"), "export const ok = true;\n", "utf8");
    writeFileSync(join(dir, "docs/index.md"), "# Docs\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "main base");

    // 1. Committed git mv from migrations/ -> docs/ must include BOTH paths in changedFiles and select db tier
    git(dir, "checkout", "-q", "-b", "rename-migration");
    git(dir, "mv", "migrations/001.sql", "docs/archive.md");
    git(dir, "commit", "-m", "move migration into docs");
    const committedRenamePlan = parseJsonStdout(
      runNodeScript(HARNESS_GATE, ["--plan", "--repo", dir, "--format", "json"]),
    );
    assert.deepEqual(committedRenamePlan.changedFiles, ["docs/archive.md", "migrations/001.sql"]);
    assert.equal(committedRenamePlan.docsOnly, false);
    assert.deepEqual(committedRenamePlan.selectedTiers, ["db"]);
    assert.equal(committedRenamePlan.escalated, false);

    // 2. Committed git mv out of auth/ -> src/ triggers globalEscalation on old path
    git(dir, "checkout", "-q", "-b", "rename-auth", "main");
    git(dir, "mv", "auth/guard.ts", "src/guard.ts");
    git(dir, "commit", "-m", "move auth guard into src");
    const authRenamePlan = parseJsonStdout(
      runNodeScript(HARNESS_GATE, ["--plan", "--repo", dir, "--format", "json"]),
    );
    assert.deepEqual(authRenamePlan.changedFiles, ["auth/guard.ts", "src/guard.ts"]);
    assert.equal(authRenamePlan.escalated, true);
    assert.equal(authRenamePlan.escalationReason, "global_escalation_match");
    assert.deepEqual(authRenamePlan.escalationMatches, ["auth/guard.ts"]);
    assert.deepEqual(authRenamePlan.selectedTiers, ["unit", "db"]);

    // 3. Staged uncommitted git mv in inspectGitCleanTree + --plan
    git(dir, "checkout", "-q", "-b", "staged-rename", "main");
    git(dir, "mv", "migrations/001.sql", "docs/staged-archive.md");
    const cleanCheck = inspectGitCleanTree(dir);
    assert.equal(cleanCheck.ok, false);
    assert.deepEqual([...cleanCheck.dirtyPaths].sort(), [
      "docs/staged-archive.md",
      "migrations/001.sql",
    ]);

    // Respects excludedDirs on each side independently
    const excludedDocsCheck = inspectGitCleanTree(dir, [join(dir, "docs")]);
    assert.equal(excludedDocsCheck.ok, false);
    assert.deepEqual(excludedDocsCheck.dirtyPaths, ["migrations/001.sql"]);

    // Deduplicates if a new file is written at the source path alongside the staged rename
    writeFileSync(join(dir, "migrations/001.sql"), "-- replacement\n", "utf8");
    const dedupCheck = inspectGitCleanTree(dir);
    assert.deepEqual([...dedupCheck.dirtyPaths].sort(), [
      "docs/staged-archive.md",
      "migrations/001.sql",
    ]);
    assert.equal(
      dedupCheck.dirtyPaths.length,
      2,
      `Expected deduplicated dirtyPaths, got: ${JSON.stringify(dedupCheck.dirtyPaths)}`,
    );

    const stagedPlan = parseJsonStdout(
      runNodeScript(HARNESS_GATE, ["--plan", "--repo", dir, "--format", "json"]),
    );
    assert.deepEqual(stagedPlan.changedFiles, ["docs/staged-archive.md", "migrations/001.sql"]);
    assert.equal(stagedPlan.docsOnly, false);
    assert.deepEqual(stagedPlan.selectedTiers, ["db"]);
  });
});

// ============================================================================
// Slice 5 (Req 5): --config-ref untrusted-PR policy pinning
// ============================================================================

test("Req 5: --config-ref pins .gate-plan.json from trusted git ref in both harness-gate and gate-resume and fails closed", () => {
  // Both CLIs advertise --config-ref in --help
  const hgHelp = runNodeScript(HARNESS_GATE, ["--help"]);
  assert.equal(hgHelp.status, 0, hgHelp.stderr);
  assert.match(hgHelp.stdout, /--config-ref/);

  const grHelp = runNodeScript(GATE_RESUME, ["--help"]);
  assert.equal(grHelp.status, 0, grHelp.stderr);
  assert.match(grHelp.stdout, /--config-ref/);

  withTempDir("gp-config-ref-", (dir) => {
    initGitRepo(dir);
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "auth"), { recursive: true });
    mkdirSync(join(dir, "ci"), { recursive: true });
    writeFileSync(
      join(dir, ".gate-plan.json"),
      JSON.stringify({
        baseRef: "origin/main",
        globalEscalation: ["^auth/"],
        tiers: {
          unit: ["^src/"],
          db: ["^db/"],
        },
      }),
      "utf8",
    );
    writeFileSync(
      join(dir, "ci/custom-plan.json"),
      JSON.stringify({
        baseRef: "origin/main",
        tiers: {
          fast: ["^src/"],
          slow: ["^db/"],
        },
      }),
      "utf8",
    );
    writeFileSync(join(dir, "src/app.ts"), "export const a = 1;\n", "utf8");
    writeFileSync(join(dir, "auth/login.ts"), "export const login = () => true;\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "trusted main");
    // Simulate origin/main remote-tracking ref
    const mainSha = git(dir, "rev-parse", "HEAD");
    git(dir, "update-ref", "refs/remotes/origin/main", mainSha);

    // 1. Tampered PR branch rewrites .gate-plan.json to bypass auth escalation
    git(dir, "checkout", "-q", "-b", "tampered-pr");
    writeFileSync(
      join(dir, ".gate-plan.json"),
      JSON.stringify({
        baseRef: "origin/main",
        tiers: {
          noop: [".*"],
        },
      }),
      "utf8",
    );
    writeFileSync(join(dir, "auth/login.ts"), "export const login = () => false;\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "tamper gate plan and auth");

    for (const cliPath of [HARNESS_GATE, GATE_RESUME]) {
      const pinnedRes = runNodeScript(cliPath, [
        "--plan",
        "--repo",
        dir,
        "--base",
        "origin/main",
        "--config-ref",
        "origin/main",
        "--format",
        "json",
      ]);
      assert.equal(pinnedRes.status, 0, `${cliPath}: ${pinnedRes.stdout}${pinnedRes.stderr}`);
      const pinned = parseJsonStdout(pinnedRes);
      assert.equal(pinned.configUsed, "origin/main:.gate-plan.json");
      assert.equal(pinned.escalated, true);
      assert.equal(pinned.escalationReason, "global_escalation_match");
      assert.deepEqual(pinned.escalationMatches, ["auth/login.ts"]);
      assert.deepEqual(pinned.selectedTiers, ["unit", "db"]);
    }

    // 2. PR branch deletes .gate-plan.json from HEAD and working tree -> --config-ref still loads origin/main
    git(dir, "checkout", "-q", "-b", "deleted-plan-pr", "main");
    git(dir, "rm", "-q", ".gate-plan.json");
    writeFileSync(join(dir, "src/app.ts"), "export const a = 2;\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "delete gate plan");
    const deletedRes = runNodeScript(HARNESS_GATE, [
      "--plan",
      "--repo",
      dir,
      "--base",
      "origin/main",
      "--config-ref",
      "origin/main",
      "--format",
      "json",
    ]);
    assert.equal(deletedRes.status, 0, deletedRes.stderr);
    const deletedPlan = parseJsonStdout(deletedRes);
    assert.equal(deletedPlan.configUsed, "origin/main:.gate-plan.json");
    assert.equal(deletedPlan.escalated, true);
    assert.equal(deletedPlan.escalationReason, "unmatched_changed_file");
    assert.deepEqual(deletedPlan.selectedTiers, ["unit", "db"]);

    // 3. Relative --config with --config-ref normalizes POSIX path and loads from ref
    git(dir, "checkout", "-q", "-b", "custom-rel-pr", "main");
    writeFileSync(join(dir, "src/app.ts"), "export const a = 3;\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "edit src only");
    const customRelRes = runNodeScript(HARNESS_GATE, [
      "--plan",
      "--repo",
      dir,
      "--base",
      "origin/main",
      "--config-ref",
      "origin/main",
      "--config",
      "./ci/custom-plan.json",
      "--format",
      "json",
    ]);
    assert.equal(customRelRes.status, 0, customRelRes.stderr);
    const customRelPlan = parseJsonStdout(customRelRes);
    assert.equal(customRelPlan.configUsed, "origin/main:ci/custom-plan.json");
    assert.deepEqual(customRelPlan.selectedTiers, ["fast"]);
    assert.equal(customRelPlan.escalated, false);

    // 4. Commit a broken-schema config on a separate ref to test fail-closed validation via git show
    git(dir, "checkout", "-q", "-b", "bad-schema-ref", "main");
    writeFileSync(join(dir, ".gate-plan.json"), JSON.stringify({ tiers: { bad: [""] } }), "utf8");
    git(dir, "add", ".gate-plan.json");
    git(dir, "commit", "-m", "bad schema");

    // Fail-closed exit 2 cases
    const failCases = [
      {
        label: "absolute POSIX --config with --config-ref",
        args: ["--config-ref", "origin/main", "--config", resolve(dir, ".gate-plan.json")],
      },
      {
        label: "absolute Windows-style --config with --config-ref",
        args: ["--config-ref", "origin/main", "--config", "C:\\repo\\.gate-plan.json"],
      },
      {
        label: "parent traversal --config with --config-ref",
        args: ["--config-ref", "origin/main", "--config", "../outside.json"],
      },
      {
        label: "unresolvable --config-ref",
        args: ["--config-ref", "origin/does-not-exist"],
      },
      {
        label: "empty --config-ref",
        args: ["--config-ref", ""],
      },
      {
        label: "missing file at --config-ref",
        args: ["--config-ref", "origin/main", "--config", "nonexistent.json"],
      },
      {
        label: "invalid schema at --config-ref",
        args: ["--config-ref", "bad-schema-ref"],
      },
    ];
    for (const fc of failCases) {
      const res = runNodeScript(HARNESS_GATE, [
        "--plan",
        "--repo",
        dir,
        "--base",
        "origin/main",
        ...fc.args,
        "--format",
        "json",
      ]);
      assert.equal(
        res.status,
        2,
        `Fail case "${fc.label}" should exit 2, got ${res.status} (stdout=${res.stdout} stderr=${res.stderr})`,
      );
    }
  });
});

// ============================================================================
// Slice 6 (Req 6): Hardened isDocsPath() extension & basename deny-list
// ============================================================================

test("Req 6: isDocsPath unconditionally denies lock/build/code extensions and basenames even under broad custom docsPatterns", async () => {
  const { isDocsPath } = await import(GATE_RESUME_URL);
  const broadPatterns = [/^docs\//];

  const deniedUnderDocs = [
    "docs/Cargo.lock",
    "docs/uv.LOCK",
    "docs/interactive.mdx",
    "docs/Page.MDX",
    "docs/pom.xml",
    "docs/sample.c",
    "docs/sample.cc",
    "docs/sample.cpp",
    "docs/sample.h",
    "docs/sample.hpp",
    "docs/Main.java",
    "docs/App.kt",
    "docs/script.rb",
    "docs/index.php",
    "docs/build.gradle",
    "docs/app.dockerfile",
    "docs/Prod.DOCKERFILE",
    "docs/Dockerfile",
    "docs/dockerfile",
    "docs/Makefile",
    "docs/MAKEFILE",
    "docs/Justfile",
    "docs/justfile",
  ];

  for (const deniedPath of deniedUnderDocs) {
    assert.equal(
      isDocsPath(deniedPath, broadPatterns),
      false,
      `Broad custom docsPatterns must NOT classify "${deniedPath}" as passive docs`,
    );
  }

  // Genuine passive doc assets under custom broad docsPatterns still qualify
  assert.equal(isDocsPath("docs/guide.md", broadPatterns), true);
  assert.equal(isDocsPath("docs/diagram.svg", broadPatterns), true);

  // End-to-end --plan verification with custom docsPatterns: ["^docs/"]
  withTempDir("gp-docs-deny-", (dir) => {
    initGitRepo(dir);
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(
      join(dir, ".gate-plan.json"),
      JSON.stringify({
        baseRef: "main",
        docsPatterns: ["^docs/"],
        tiers: {
          unit: ["^src/"],
          e2e: ["^e2e/"],
        },
      }),
      "utf8",
    );
    writeFileSync(join(dir, "docs/diagram.svg"), "<svg></svg>\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "main base");

    // Passive SVG matched by custom ^docs/ -> docsOnly: true, selectedTiers: []
    git(dir, "checkout", "-q", "-b", "passive-svg");
    writeFileSync(join(dir, "docs/diagram.svg"), "<svg><rect/></svg>\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "update diagram");
    const svgPlan = parseJsonStdout(
      runNodeScript(HARNESS_GATE, ["--plan", "--repo", dir, "--format", "json"]),
    );
    assert.equal(svgPlan.docsOnly, true);
    assert.deepEqual(svgPlan.selectedTiers, []);
    assert.equal(svgPlan.escalated, false);

    // docs/Makefile and docs/interactive.mdx MUST fail open (docsOnly: false, escalate to all tiers)
    for (const [branch, relFile, content] of [
      ["docs-makefile", "docs/Makefile", "all:\n\techo hi\n"],
      ["docs-mdx", "docs/interactive.mdx", "export const x = 1;\n# Hi\n"],
      ["docs-lock", "docs/deps.lock", "lockfile-v1\n"],
    ]) {
      git(dir, "checkout", "-q", "-b", branch, "main");
      writeFileSync(join(dir, relFile), content, "utf8");
      git(dir, "add", ".");
      git(dir, "commit", "-m", `add ${relFile}`);
      const plan = parseJsonStdout(
        runNodeScript(HARNESS_GATE, ["--plan", "--repo", dir, "--format", "json"]),
      );
      assert.equal(plan.docsOnly, false, `${relFile} must NOT be docsOnly`);
      assert.deepEqual(plan.selectedTiers, ["unit", "e2e"]);
      assert.equal(plan.escalated, true);
      assert.equal(plan.escalationReason, "unmatched_changed_file");
    }
  });
});

// ============================================================================
// Slice 7 (Req 7): --format text output includes selectedTiers & escalated
// ============================================================================

test("Req 7: --plan --format text prints selectedTiers, escalated, and escalationReason when escalated", () => {
  withTempDir("gp-text-format-", (dir) => {
    initGitRepo(dir);
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(
      join(dir, ".gate-plan.json"),
      JSON.stringify({
        baseRef: "main",
        globalEscalation: ["^package\\.json$"],
        tiers: {
          unit: ["^src/"],
          e2e: ["^e2e/"],
        },
      }),
      "utf8",
    );
    writeFileSync(join(dir, "src/app.ts"), "export const v = 1;\n", "utf8");
    writeFileSync(join(dir, "package.json"), '{"name":"text-demo"}\n', "utf8");
    writeFileSync(join(dir, "README.md"), "# Demo\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "main base");

    // 1. Non-escalated unit change
    git(dir, "checkout", "-q", "-b", "unit-only");
    writeFileSync(join(dir, "src/app.ts"), "export const v = 2;\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "update app");
    const nonEscText = runNodeScript(HARNESS_GATE, [
      "--plan",
      "--repo",
      dir,
      "--format",
      "text",
    ]);
    assert.equal(nonEscText.status, 0, nonEscText.stderr);
    assert.match(nonEscText.stdout, /selectedTiers=\[unit\]/);
    assert.match(nonEscText.stdout, /escalated=false/);
    assert.doesNotMatch(nonEscText.stdout, /escalationReason=/);

    // 2. Escalated change via globalEscalation
    git(dir, "checkout", "-q", "-b", "global-esc", "main");
    writeFileSync(join(dir, "package.json"), '{"name":"text-demo","version":"2.0.0"}\n', "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "bump version");
    const escText = runNodeScript(HARNESS_GATE, ["--plan", "--repo", dir, "--format", "text"]);
    assert.equal(escText.status, 0, escText.stderr);
    assert.match(escText.stdout, /selectedTiers=\[unit,e2e\]/);
    assert.match(escText.stdout, /escalated=true/);
    assert.match(escText.stdout, /escalationReason=global_escalation_match/);

    // 3. Docs-only with no docs tier
    git(dir, "checkout", "-q", "-b", "docs-only", "main");
    writeFileSync(join(dir, "README.md"), "# Demo v2\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "readme");
    const docsText = runNodeScript(HARNESS_GATE, ["--plan", "--repo", dir, "--format", "text"]);
    assert.equal(docsText.status, 0, docsText.stderr);
    assert.match(docsText.stdout, /selectedTiers=\[\]/);
    assert.match(docsText.stdout, /escalated=false/);
  });
});

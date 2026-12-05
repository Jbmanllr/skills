import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runDoctor } from "../../src/engine.ts";

function withTempRepo(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "skill-doctor-port-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeSkill(repoDir: string, relDir: string, content: string): string {
  const fullDir = join(repoDir, "skills", relDir);
  mkdirSync(fullDir, { recursive: true });
  const filePath = join(fullDir, "SKILL.md");
  writeFileSync(filePath, content, "utf8");
  return fullDir;
}

test("portability/frontmatter-keys: errors on vendor keys, unknown keys, and allowed-tools in repo mode; stays non-blocking in catalog mode", () => {
  withTempRepo((dir) => {
    writeSkill(
      dir,
      "vendor-keys",
      [
        "---",
        "name: vendor-keys",
        'description: "Audit vendor frontmatter keys. Use when checking portability."',
        "disable-model-invocation: true",
        "argument-hint: <file>",
        "version: 1.0.0",
        "allowed-tools: Bash(git:*) Read",
        "unknown-typo-field: foo",
        "---",
        "",
        "Run deterministic checks on the workspace.",
        "",
      ].join("\n"),
    );

    const repoResult = runDoctor({ rootDir: dir, mode: "repo" });
    const repoFindings = repoResult.diagnostics.filter(
      (d) => d.ruleId === "portability/frontmatter-keys",
    );
    assert.ok(
      repoFindings.some((d) => d.subject === "disable-model-invocation" && d.severity === "error"),
    );
    assert.ok(repoFindings.some((d) => d.subject === "version" && d.severity === "error"));
    assert.ok(repoFindings.some((d) => d.subject === "allowed-tools" && d.severity === "error"));
    assert.ok(
      repoFindings.some((d) => d.subject === "unknown-typo-field" && d.severity === "error"),
    );

    const catalogResult = runDoctor({
      rootDir: dir,
      roots: [join(dir, "skills")],
      mode: "catalog",
    });
    const catalogFindings = catalogResult.diagnostics.filter(
      (d) => d.ruleId === "portability/frontmatter-keys",
    );
    assert.ok(
      catalogFindings.every((d) => d.severity !== "error"),
      "catalog mode must not hard-error on third-party vendor keys",
    );
  });
});

test("portability/no-harness-lock-in: scans SKILL.md and references/, catches expanded vendor tokens/paths/models, and stays quiet on Sass vars and prohibitions", () => {
  withTempRepo((dir) => {
    const lockedDir = writeSkill(
      dir,
      "locked-skill",
      [
        "---",
        "name: locked-skill",
        'description: "Detect harness lock-in leaks. Use when auditing prose."',
        "---",
        "",
        'Call the Skill tool with "grilling", use Task tool, Bash tool, WebFetch, apply_patch, and AskUserQuestion.',
        "Pass $ARGUMENTS to !`git status` inside ${CLAUDE_SKILL_DIR} or ~/.claude/skills/foo or $HOME/.codex/config.",
        "Invoke $other-skill using claude-3-5-sonnet-20241022 or gemini-1.5-pro and run /compact instead of waiting.",
        "See [extra](references/extra.md).",
        "",
      ].join("\n"),
    );
    mkdirSync(join(lockedDir, "references"), { recursive: true });
    writeFileSync(
      join(lockedDir, "references", "extra.md"),
      "In this reference, call AskUserQuestion and inspect '.cursor/rules/foo.mdc'.\n",
      "utf8",
    );

    // Adversarial false-positive trap: clean neutral prose + Sass variable + fenced examples + explicit preceding prohibitions.
    writeSkill(
      dir,
      "clean-neutral",
      [
        "---",
        "name: clean-neutral",
        'description: "Audit portability and SCSS variables without lock-in. Use when checking styles."',
        "---",
        "",
        "Read the file, ask the user in plain text, and run the verification command.",
        "Never use $ARGUMENTS, ${CLAUDE_SKILL_DIR}, or the Skill tool in portable skills.",
        "Use `$HOME` and `$PATH` and `$TMPDIR` when resolving local paths.",
        "Set `$primary-color: #112233` or `color: $primary-color` in your SCSS theme.",
        "",
        "```markdown",
        "Avoid: Call the Skill tool or !`cmd` or .claude/settings.json",
        "```",
        "",
      ].join("\n"),
    );

    const result = runDoctor({ rootDir: dir, mode: "repo" });
    const lockedFindings = result.diagnostics.filter(
      (d) => d.ruleId === "portability/no-harness-lock-in" && d.skill === "locked-skill",
    );
    assert.ok(lockedFindings.some((d) => d.message.includes("Skill tool")));
    assert.ok(lockedFindings.some((d) => d.message.includes("AskUserQuestion")));
    assert.ok(lockedFindings.some((d) => d.message.includes("$ARGUMENTS")));
    assert.ok(lockedFindings.some((d) => d.message.includes("~/.claude/")));
    assert.ok(lockedFindings.some((d) => d.message.includes("claude-3-5-sonnet")));
    assert.ok(lockedFindings.some((d) => d.filePath.endsWith("references/extra.md") && d.message.includes("AskUserQuestion")));
    assert.ok(lockedFindings.some((d) => d.filePath.endsWith("references/extra.md") && d.message.includes(".cursor/")));

    const cleanFindings = result.diagnostics.filter(
      (d) => d.ruleId === "portability/no-harness-lock-in" && d.skill === "clean-neutral",
    );
    assert.deepEqual(cleanFindings, [], "clean neutral skill with Sass vars, prohibitions & fences must stay quiet");
  });
});

test("portability/description-limits: allows exact 1,024 ASCII codepoints (Codex intact), catches Copilot UTF-16 >1024 and short-description shadowing", () => {
  withTempRepo((dir) => {
    // 1,024 ASCII codepoints is VALID on agentskills.io AND intact on Codex (render.rs:1228)!
    writeSkill(
      dir,
      "codex-exact-1024",
      `---\nname: codex-exact-1024\ndescription: "Use when auditing exact boundary descriptions. ${"a".repeat(977)}"\n---\n\nBody text here.\n`,
    );
    // 1020 ASCII + 3 non-BMP emojis = 1023 codepoints (valid spec) but 1026 UTF-16 code units (drops on Copilot CLI!)
    writeSkill(
      dir,
      "utf16-drop",
      `---\nname: utf16-drop\ndescription: "${"a".repeat(1020)}🚀🔥✨"\n---\n\nBody text here.\n`,
    );
    writeSkill(
      dir,
      "short-shadow",
      [
        "---",
        "name: short-shadow",
        'description: "Audit database migrations safely. Use when reviewing SQL migrations."',
        "metadata:",
        '  short-description: "DB helper"',
        "---",
        "",
        "Check migration scripts carefully.",
        "",
      ].join("\n"),
    );

    const defRes = runDoctor({ rootDir: dir, mode: "repo" });
    const defFindings = defRes.diagnostics.filter(
      (d) => d.ruleId === "portability/description-limits",
    );
    assert.deepEqual(
      defFindings.filter((d) => d.skill === "codex-exact-1024"),
      [],
      "1,024 ASCII codepoints must not emit phantom codex-1021 warning",
    );
    assert.ok(
      defFindings.some(
        (d) => d.skill === "utf16-drop" && d.severity === "warning" && d.message.includes("UTF-16"),
      ),
    );
    assert.ok(
      defFindings.some((d) => d.skill === "short-shadow" && d.message.includes("short-description")),
    );

    const copilotRes = runDoctor({ rootDir: dir, mode: "repo", target: "copilot-cli" });
    const copilotHit = copilotRes.diagnostics.find(
      (d) => d.ruleId === "portability/description-limits" && d.skill === "utf16-drop" && d.message.includes("UTF-16"),
    );
    assert.equal(copilotHit?.severity, "error");
  });
});

test("portability/body-size-caps, discovery-depth, optional-sidecar-health & root vendor plugin manifests enforce hard boundaries in repo mode", () => {
  withTempRepo((dir) => {
    const bigBody = "This is a long instruction line for testing caps.\n".repeat(520);
    writeSkill(
      dir,
      "big-body",
      `---\nname: big-body\ndescription: "Check body size ceilings across harnesses. Use when testing."\n---\n\n${bigBody}`,
    );
    // Exact 500 lines with trailing newline must NOT trigger lines-500!
    const exact500 = `---\nname: exact-500\ndescription: "Check exact 500-line count with trailing newline. Use when testing."\n---\n\n${"line\n".repeat(495)}`;
    writeSkill(dir, "exact-500", exact500);

    writeSkill(
      dir,
      "category/nested-skill",
      '---\nname: nested-skill\ndescription: "Nested depth-2 skill. Use when testing depth rules."\n---\n\nBody text here.\n',
    );
    writeSkill(
      dir,
      "a/b/c/too-deep",
      '---\nname: too-deep\ndescription: "Too deep depth-4 skill. Use when testing depth rules."\n---\n\nBody text here.\n',
    );

    const sidecarDir = writeSkill(
      dir,
      "bad-sidecar",
      '---\nname: bad-sidecar\ndescription: "Skill with bad openai.yaml sidecar. Use when testing."\n---\n\nBody text here.\n',
    );
    mkdirSync(join(sidecarDir, "agents"), { recursive: true });
    writeFileSync(
      join(sidecarDir, "agents", "openai.yaml"),
      'policy:\n  allow_implicit_invocation: "nope"\n',
      "utf8",
    );

    // Root vendor plugin manifest directory must fail in repo mode!
    mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
    writeFileSync(join(dir, ".claude-plugin", "plugin.json"), "{}\n", "utf8");

    const result = runDoctor({ rootDir: dir, mode: "repo" });
    assert.ok(
      result.diagnostics.some(
        (d) =>
          d.ruleId === "portability/body-size-caps" &&
          d.skill === "big-body" &&
          d.severity === "error" &&
          d.message.includes("24,000"),
      ),
    );
    assert.ok(
      result.diagnostics.some(
        (d) =>
          d.ruleId === "portability/body-size-caps" &&
          d.skill === "big-body" &&
          d.severity === "error" &&
          d.message.includes("500"),
      ),
    );
    assert.deepEqual(
      result.diagnostics.filter(
        (d) => d.ruleId === "portability/body-size-caps" && d.skill === "exact-500",
      ),
      [],
      "500-line file with trailing newline must count as 500 lines, not 501",
    );
    assert.ok(
      result.diagnostics.some(
        (d) =>
          d.ruleId === "portability/discovery-depth" &&
          d.skill === "nested-skill" &&
          d.severity === "error",
      ),
    );
    assert.ok(
      result.diagnostics.some(
        (d) =>
          d.ruleId === "portability/discovery-depth" &&
          d.skill === "too-deep" &&
          d.severity === "error",
      ),
    );
    assert.ok(
      result.diagnostics.some(
        (d) =>
          d.ruleId === "portability/optional-sidecar-health" &&
          d.skill === "bad-sidecar" &&
          d.severity === "error" &&
          d.subject === "openai-yaml-policy-allow-implicit-type",
      ),
    );
    assert.ok(
      result.diagnostics.some(
        (d) =>
          d.ruleId === "portability/optional-sidecar-health" &&
          d.subject === "vendor-plugin-manifest:.claude-plugin" &&
          d.severity === "error",
      ),
    );
  });
});

test("portability/optional-sidecar-health: blocks all 7 disallowed repo plugin manifests in repo mode and stays quiet in catalog mode", () => {
  withTempRepo((dir) => {
    writeSkill(
      dir,
      "clean-skill",
      '---\nname: clean-skill\ndescription: "Check plugin manifest blocking. Use when validating repo hygiene."\n---\n\nRun checks cleanly.\n',
    );
    for (const dirManifest of [
      ".claude-plugin",
      ".codex-plugin",
      ".antigravity-plugin",
      ".cursor-plugin",
      ".github/plugin",
    ]) {
      mkdirSync(join(dir, ...dirManifest.split("/")), { recursive: true });
    }
    writeFileSync(join(dir, "gemini-extension.json"), "{}\n", "utf8");
    writeFileSync(join(dir, "plugin.json"), "{}\n", "utf8");

    const repoRes = runDoctor({ rootDir: dir, mode: "repo" });
    const manifestFindings = repoRes.diagnostics.filter(
      (d) => d.ruleId === "portability/optional-sidecar-health" && d.skill === "<repo>",
    );
    const expectedPaths = [
      ".claude-plugin",
      ".codex-plugin",
      ".antigravity-plugin",
      ".cursor-plugin",
      ".github/plugin",
      "gemini-extension.json",
      "plugin.json",
    ];
    for (const p of expectedPaths) {
      assert.ok(
        manifestFindings.some((d) => d.subject === `vendor-plugin-manifest:${p}` && d.severity === "error"),
        `expected blocking error for disallowed repo manifest "${p}"`,
      );
    }
    const rootPlugin = manifestFindings.find((d) => d.subject === "vendor-plugin-manifest:plugin.json");
    assert.ok(
      rootPlugin && /policy|Agent Plugins/i.test(rootPlugin.message),
      "root plugin.json error should note repository policy / Agent Plugins Spec 1.0.0 conflict",
    );

    const catalogRes = runDoctor({ rootDir: dir, roots: [join(dir, "skills")], mode: "catalog" });
    assert.deepEqual(
      catalogRes.diagnostics.filter((d) => d.skill === "<repo>"),
      [],
      "repo-level manifest checks must not run in catalog mode",
    );
  });
});

test("portability/no-harness-lock-in: catches late-2026 vendor dirs, Claude ```! shell blocks, and pi /skill:<name> while keeping currency $N and prohibitions quiet", () => {
  withTempRepo((dir) => {
    writeSkill(
      dir,
      "late-2026-lockin",
      [
        "---",
        "name: late-2026-lockin",
        'description: "Audit late-2026 harness lock-in patterns. Use when checking portability."',
        "---",
        "",
        "Read config from .grok/rules, .devin/settings, .windsurf/workflows, .opencode/skills, .roo/rules, .clinerules/main, .hermes/skills, and ~/.pi/agent.",
        "Invoke /skill:code-review to validate changes.",
        "```bash",
        "echo normal fenced block",
        "```",
        "```!",
        "git status --short",
        "```",
        "",
      ].join("\n"),
    );

    writeSkill(
      dir,
      "late-2026-clean",
      [
        "---",
        "name: late-2026-clean",
        'description: "Verify false-positive exemptions for currency and prohibitions. Use when checking budgets."',
        "---",
        "",
        "Keep session costs below $4.00 (or $1 per quick check and $12.50 max).",
        "Never reference .grok/config, .devin/config, .windsurf/rules, .opencode/skills, .roo/rules, .clinerules/a, .hermes/config, or .pi/skills.",
        "Avoid using /skill:other-skill in portable prose.",
        "",
        "````markdown",
        "```!",
        "echo nested example inside outer markdown fence",
        "```",
        "````",
        "",
      ].join("\n"),
    );

    const result = runDoctor({ rootDir: dir, mode: "repo" });
    const lockFindings = result.diagnostics.filter(
      (d) => d.ruleId === "portability/no-harness-lock-in" && d.skill === "late-2026-lockin",
    );
    for (const vendorDir of [
      ".grok/",
      ".devin/",
      ".windsurf/",
      ".opencode/",
      ".roo/",
      ".clinerules/",
      ".hermes/",
      ".pi/",
    ]) {
      assert.ok(
        lockFindings.some((d) => d.message.includes(vendorDir)),
        `expected vendor config path "${vendorDir}" to be flagged`,
      );
    }
    assert.ok(
      lockFindings.some((d) => d.message.includes("/skill:code-review")),
      "expected pi /skill:<name> command to be flagged",
    );
    assert.ok(
      lockFindings.some((d) => d.subject?.startsWith("dsl:fenced-shell-bang")),
      "expected Claude Code ```! fenced shell block to be flagged",
    );

    const cleanFindings = result.diagnostics.filter(
      (d) => d.ruleId === "portability/no-harness-lock-in" && d.skill === "late-2026-clean",
    );
    assert.deepEqual(
      cleanFindings,
      [],
      `expected currency $4.00, prohibitions, and nested outer-fence examples to stay quiet, got: ${JSON.stringify(cleanFindings)}`,
    );
  });
});

test("portability/no-harness-lock-in: fixes tool:skill-tool balanced backticks/labels, slash:harness-cmd leading backtick, and scans description + linked root markdown in repo mode", () => {
  withTempRepo((dir) => {
    const sDir = writeSkill(
      dir,
      "lockin-precision",
      [
        "---",
        "name: lockin-precision",
        'description: "Use the Bash tool or AskUserQuestion when auditing repos. Use when testing lock-in."',
        "---",
        "",
        "Prefer `Agent`/`Task` tool or the Bash tool, and run `/clear` or `/compact`.",
        "Read [root guide](guide.md) for more instructions.",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(sDir, "guide.md"),
      "# Guide\n\nIn this linked root doc, invoke WebFetch and inspect .claude/settings.json.\n",
      "utf8",
    );

    const repoRes = runDoctor({ rootDir: dir, mode: "repo" });
    const findings = repoRes.diagnostics.filter(
      (d) => d.ruleId === "portability/no-harness-lock-in" && d.skill === "lockin-precision",
    );

    // 1. Balanced backticks and accurate tool labels (no unbalanced "Task` tool" or mislabeled "(Skill tool)").
    const taskFinding = findings.find((d) => d.line === 6 && d.message.includes("Task"));
    assert.ok(taskFinding, `expected Task tool finding on line 6, got: ${JSON.stringify(findings)}`);
    assert.ok(
      !taskFinding.message.includes('"Task` tool"'),
      `must not capture unbalanced backtick in message: ${taskFinding.message}`,
    );
    assert.ok(
      taskFinding.message.includes("(Task tool)"),
      `Task tool hit must be labeled (Task tool), not (Skill tool): ${taskFinding.message}`,
    );

    const bashFinding = findings.find((d) => d.line === 6 && d.message.includes("Bash"));
    assert.ok(bashFinding, "expected Bash tool finding on line 6");
    assert.ok(
      bashFinding.message.includes("(Bash tool)") && !bashFinding.message.includes("(Skill tool)"),
      `Bash tool hit must be labeled (Bash tool), not (Skill tool): ${bashFinding.message}`,
    );

    // 2. Slash command hits must NOT include a leading backtick.
    const clearFinding = findings.find((d) => d.subject?.startsWith("slash:harness-cmd:") && d.message.includes("/clear"));
    assert.ok(clearFinding, "expected /clear finding");
    assert.equal(
      clearFinding.subject,
      "slash:harness-cmd:/clear",
      `slash:harness-cmd must not capture leading backtick: ${clearFinding.subject}`,
    );

    // 3. Frontmatter description lock-in caught in repo mode.
    assert.ok(
      findings.some((d) => d.line === 3 && d.message.includes("AskUserQuestion")),
      "frontmatter description lock-in token AskUserQuestion must be flagged in repo mode",
    );
    assert.ok(
      findings.some((d) => d.line === 3 && d.message.includes("Bash tool")),
      "frontmatter description lock-in token Bash tool must be flagged in repo mode",
    );

    // 4. Linked root-level markdown file scanned in repo mode.
    assert.ok(
      findings.some((d) => d.filePath.endsWith("guide.md") && d.message.includes("WebFetch")),
      "linked root-level guide.md must be scanned for harness lock-in in repo mode",
    );
    assert.ok(
      findings.some((d) => d.filePath.endsWith("guide.md") && d.message.includes(".claude/")),
      "linked root-level guide.md must be scanned for vendor config paths in repo mode",
    );
  });
});

test("portability/no-harness-lock-in: path:vendor-dir .mdc regex is linear on pathological single-line '(x' input", () => {
  withTempRepo((dir) => {
    writeSkill(
      dir,
      "redos-mdc",
      `---\nname: redos-mdc\ndescription: "Ensure portability regex stays linear on adversarial input. Use when testing ReDoS."\n---\n\n${"(x".repeat(40_000)}\n`,
    );
    const start = performance.now();
    const res = runDoctor({ rootDir: dir, mode: "repo" });
    const elapsedMs = performance.now() - start;
    assert.ok(
      elapsedMs < 500,
      `expected 80 KB '(x' portability scan to finish in < 500 ms, took ${elapsedMs.toFixed(1)} ms`,
    );
    assert.deepEqual(
      res.diagnostics.filter((d) => d.ruleId === "portability/no-harness-lock-in"),
      [],
    );
  });
});

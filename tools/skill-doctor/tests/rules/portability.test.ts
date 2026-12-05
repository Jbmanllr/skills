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

test("portability/frontmatter-keys: errors on vendor keys in repo mode, warns on allowed-tools, and stays informational in catalog mode", () => {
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
    assert.ok(repoFindings.some((d) => d.subject === "allowed-tools" && d.severity === "warning"));
    assert.ok(
      repoFindings.some((d) => d.subject === "unknown-typo-field" && d.severity === "warning"),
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

test("portability/no-harness-lock-in: flags harness tools, body DSL, vendor paths, and model slugs while staying quiet on fenced examples and prohibitions", () => {
  withTempRepo((dir) => {
    writeSkill(
      dir,
      "locked-skill",
      [
        "---",
        "name: locked-skill",
        'description: "Detect harness lock-in leaks. Use when auditing prose."',
        "---",
        "",
        "Call the Skill tool with \"grilling\" and run AskUserQuestion.",
        "Pass $ARGUMENTS to !`git status` inside ${CLAUDE_SKILL_DIR} or .claude/skills/foo.",
        "Invoke $other-skill using claude-opus-4-5 and then run /compact.",
        "",
      ].join("\n"),
    );

    // Adversarial false-positive trap: clean capability-neutral prose + fenced examples + explicit prohibitions + standard env vars.
    writeSkill(
      dir,
      "clean-neutral",
      [
        "---",
        "name: clean-neutral",
        'description: "Audit portability without lock-in. Use when checking skills."',
        "---",
        "",
        "Read the file, ask the user in plain text, and run the verification command.",
        "Never use $ARGUMENTS, ${CLAUDE_SKILL_DIR}, or the Skill tool in portable skills.",
        "Use `$HOME` and `$PATH` and `$TMPDIR` when resolving local paths.",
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
    assert.ok(lockedFindings.some((d) => d.message.includes("!`")));
    assert.ok(lockedFindings.some((d) => d.message.includes("${CLAUDE_SKILL_DIR}")));
    assert.ok(lockedFindings.some((d) => d.message.includes("$other-skill")));
    assert.ok(lockedFindings.some((d) => d.message.includes("claude-opus-4-5")));

    const cleanFindings = result.diagnostics.filter(
      (d) => d.ruleId === "portability/no-harness-lock-in" && d.skill === "clean-neutral",
    );
    assert.deepEqual(cleanFindings, [], "clean neutral skill with prohibitions & fences must stay quiet");
  });
});

test("portability/description-limits: catches Codex 1021 truncation, Copilot UTF-16 >1024, and metadata.short-description shadowing", () => {
  withTempRepo((dir) => {
    // 1022 codepoints (valid <=1024 spec, warns for Codex 1021)
    writeSkill(
      dir,
      "codex-trunc",
      `---\nname: codex-trunc\ndescription: "${"a".repeat(1022)}"\n---\n\nBody text here.\n`,
    );
    // 1020 ASCII + 3 emojis = 1023 codepoints (valid spec) but 1026 UTF-16 code units (drops on Copilot CLI!)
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
    assert.ok(defFindings.some((d) => d.skill === "codex-trunc" && d.message.includes("1,021")));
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

test("portability/body-size-caps & portability/discovery-depth & portability/optional-sidecar-health", () => {
  withTempRepo((dir) => {
    const bigBody = ("This is a long instruction line for testing caps.\n").repeat(520);
    writeSkill(
      dir,
      "big-body",
      `---\nname: big-body\ndescription: "Check body size ceilings across harnesses. Use when testing."\n---\n\n${bigBody}`,
    );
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
      '---\nname: bad-sidecar\ndescription: "Skill with broken openai.yaml sidecar. Use when testing."\n---\n\nBody text here.\n',
    );
    mkdirSync(join(sidecarDir, "agents"), { recursive: true });
    writeFileSync(
      join(sidecarDir, "agents", "openai.yaml"),
      "policy:\n  allow_implicit_invocation: false\n  broken: [unclosed\n",
      "utf8",
    );

    const result = runDoctor({ rootDir: dir, mode: "repo" });
    assert.ok(
      result.diagnostics.some(
        (d) => d.ruleId === "portability/body-size-caps" && d.skill === "big-body" && d.message.includes("24,000"),
      ),
    );
    assert.ok(
      result.diagnostics.some(
        (d) => d.ruleId === "portability/body-size-caps" && d.skill === "big-body" && d.message.includes("500"),
      ),
    );
    assert.ok(
      result.diagnostics.some(
        (d) => d.ruleId === "portability/discovery-depth" && d.skill === "nested-skill" && d.severity === "warning",
      ),
    );
    assert.ok(
      result.diagnostics.some(
        (d) => d.ruleId === "portability/discovery-depth" && d.skill === "too-deep" && d.severity === "error",
      ),
    );
    assert.ok(
      result.diagnostics.some(
        (d) =>
          d.ruleId === "portability/optional-sidecar-health" &&
          d.skill === "bad-sidecar" &&
          d.severity === "error" &&
          d.message.includes("fails open"),
      ),
    );
  });
});

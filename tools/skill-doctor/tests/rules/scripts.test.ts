import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runDoctor } from "../../src/engine.ts";

function withTempRepo(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "skill-doctor-scripts-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("scripts/executable-hygiene & scripts/interactive-tty-trap: catches indented read, honors [ -t 0 ] / --yes guards, and ignores non-script metadata files", () => {
  withTempRepo((dir) => {
    const skillDir = join(dir, "skills", "script-audit");
    mkdirSync(join(skillDir, "scripts"), { recursive: true });
    writeFileSync(
      join(skillDir, "SKILL.md"),
      [
        "---",
        "name: script-audit",
        'description: "Audit bundled helper scripts. Use when validating script hygiene."',
        "---",
        "",
        "Run [bad](scripts/bad.sh), [indented](scripts/indented.sh), [ask](scripts/ask.py), [boot](scripts/boot.mjs), [good](scripts/good.sh), [guarded](scripts/guarded.sh), [yesflag](scripts/yesflag.sh), and inspect [version](scripts/VERSION).",
        "",
      ].join("\n"),
      "utf8",
    );

    const badSh = join(skillDir, "scripts", "bad.sh");
    writeFileSync(badSh, "#!/usr/bin/env bash\r\nread -r -p 'Proceed? ' ans\r\necho \"$ans\"\r\n", "utf8");
    chmodSync(badSh, 0o644);

    // Indented unguarded read inside if-block MUST be caught!
    const indentedSh = join(skillDir, "scripts", "indented.sh");
    writeFileSync(indentedSh, "#!/usr/bin/env sh\nif true; then\n  read -r ans\nfi\n", "utf8");
    chmodSync(indentedSh, 0o755);

    const askPy = join(skillDir, "scripts", "ask.py");
    writeFileSync(askPy, "#!/usr/bin/env python3\nname = input('Enter name: ')\nprint(name)\n", "utf8");
    chmodSync(askPy, 0o755);

    const bootMjs = join(skillDir, "scripts", "boot.mjs");
    writeFileSync(
      bootMjs,
      '#!/usr/bin/env node\nimport { execFileSync } from "node:child_process";\nexecFileSync("bun", ["install", "--frozen-lockfile"]);\n',
      "utf8",
    );
    chmodSync(bootMjs, 0o755);

    // Good script: timeout read -t
    const goodSh = join(skillDir, "scripts", "good.sh");
    writeFileSync(
      goodSh,
      '#!/usr/bin/env sh\nset -eu\nif [ -t 0 ]; then read -t 5 -r ans || ans="y"; fi\necho "ok"\n',
      "utf8",
    );
    chmodSync(goodSh, 0o755);

    // Guarded by [ -t 0 ] WITHOUT -t timeout -> MUST stay quiet!
    const guardedSh = join(skillDir, "scripts", "guarded.sh");
    writeFileSync(
      guardedSh,
      '#!/usr/bin/env sh\nset -eu\nif [ -t 0 ]; then\n  read -r ans\nfi\n',
      "utf8",
    );
    chmodSync(guardedSh, 0o755);

    // Guarded by --yes flag -> MUST stay quiet!
    const yesFlagSh = join(skillDir, "scripts", "yesflag.sh");
    writeFileSync(
      yesFlagSh,
      '#!/usr/bin/env sh\nset -eu\nif [ "${1:-}" != "--yes" ]; then\n  read -r ans\nfi\n',
      "utf8",
    );
    chmodSync(yesFlagSh, 0o755);

    // Non-script metadata & dotfiles in scripts/ must NOT be flagged as missing shebang!
    writeFileSync(join(skillDir, "scripts", "VERSION"), "1.0.0\n", "utf8");
    writeFileSync(join(skillDir, "scripts", ".prettierignore"), "dist/\n", "utf8");

    const result = runDoctor({ rootDir: dir, mode: "repo" });
    const execFindings = result.diagnostics.filter((d) => d.ruleId === "scripts/executable-hygiene");
    assert.ok(execFindings.some((d) => d.filePath.endsWith("bad.sh") && d.message.includes("CRLF")));
    if (process.platform !== "win32") {
      assert.ok(execFindings.some((d) => d.filePath.endsWith("bad.sh") && d.message.includes("executable")));
    }
    assert.ok(execFindings.some((d) => d.filePath.endsWith("boot.mjs") && d.message.includes("auto-install")));
    assert.equal(execFindings.filter((d) => d.filePath.endsWith("good.sh")).length, 0);
    assert.equal(execFindings.filter((d) => d.filePath.endsWith("VERSION")).length, 0, "scripts/VERSION must not be treated as a shell script");
    assert.equal(execFindings.filter((d) => d.filePath.endsWith(".prettierignore")).length, 0);

    const ttyFindings = result.diagnostics.filter((d) => d.ruleId === "scripts/interactive-tty-trap");
    assert.ok(ttyFindings.some((d) => d.filePath.endsWith("bad.sh")));
    assert.ok(ttyFindings.some((d) => d.filePath.endsWith("indented.sh")), "indented unguarded read must be flagged");
    assert.ok(ttyFindings.some((d) => d.filePath.endsWith("ask.py")));
    assert.equal(ttyFindings.filter((d) => d.filePath.endsWith("good.sh")).length, 0);
    assert.equal(ttyFindings.filter((d) => d.filePath.endsWith("guarded.sh")).length, 0, "[ -t 0 ] guard must suppress tty warning");
    assert.equal(ttyFindings.filter((d) => d.filePath.endsWith("yesflag.sh")).length, 0, "--yes guard must suppress tty warning");
  });
});

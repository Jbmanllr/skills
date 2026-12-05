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

test("scripts/executable-hygiene & scripts/interactive-tty-trap: catches CRLF, missing exec bit, runtime auto-install, and interactive stdin traps while allowing guarded scripts", () => {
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
        "Run [bad](scripts/bad.sh), [ask](scripts/ask.py), [boot](scripts/boot.mjs), and [good](scripts/good.sh).",
        "",
      ].join("\n"),
      "utf8",
    );

    // Bad shell script: CRLF + shebang without chmod +x + interactive read
    const badSh = join(skillDir, "scripts", "bad.sh");
    writeFileSync(badSh, "#!/usr/bin/env bash\r\nread -r -p 'Proceed? ' ans\r\necho \"$ans\"\r\n", "utf8");
    chmodSync(badSh, 0o644);

    // Interactive python input() without isatty guard
    const askPy = join(skillDir, "scripts", "ask.py");
    writeFileSync(askPy, "#!/usr/bin/env python3\nname = input('Enter name: ')\nprint(name)\n", "utf8");
    chmodSync(askPy, 0o755);

    // Runtime package auto-install inside scripts/
    const bootMjs = join(skillDir, "scripts", "boot.mjs");
    writeFileSync(
      bootMjs,
      '#!/usr/bin/env node\nimport { execFileSync } from "node:child_process";\nexecFileSync("bun", ["install", "--frozen-lockfile"]);\n',
      "utf8",
    );
    chmodSync(bootMjs, 0o755);

    // Good script: LF, shebang, chmod +x, guarded timeout read -t
    const goodSh = join(skillDir, "scripts", "good.sh");
    writeFileSync(
      goodSh,
      '#!/usr/bin/env sh\nset -eu\nif [ -t 0 ]; then read -t 5 -r ans || ans="y"; fi\necho "ok"\n',
      "utf8",
    );
    chmodSync(goodSh, 0o755);

    const result = runDoctor({ rootDir: dir, mode: "repo" });
    const execFindings = result.diagnostics.filter((d) => d.ruleId === "scripts/executable-hygiene");
    assert.ok(execFindings.some((d) => d.filePath.endsWith("bad.sh") && d.message.includes("CRLF")));
    assert.ok(
      execFindings.some((d) => d.filePath.endsWith("bad.sh") && d.message.includes("executable")),
    );
    assert.ok(
      execFindings.some((d) => d.filePath.endsWith("boot.mjs") && d.message.includes("auto-install")),
    );
    assert.equal(execFindings.filter((d) => d.filePath.endsWith("good.sh")).length, 0);

    const ttyFindings = result.diagnostics.filter((d) => d.ruleId === "scripts/interactive-tty-trap");
    assert.ok(ttyFindings.some((d) => d.filePath.endsWith("bad.sh")));
    assert.ok(ttyFindings.some((d) => d.filePath.endsWith("ask.py")));
    assert.equal(ttyFindings.filter((d) => d.filePath.endsWith("good.sh")).length, 0);
  });
});

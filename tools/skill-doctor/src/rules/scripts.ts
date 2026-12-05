import { execFileSync } from "node:child_process";
import { basename, extname, relative, sep } from "node:path";
import type { Diagnostic, DoctorMode, SkillArtifact } from "../types.ts";
import { makeDiag } from "./diag.ts";

const EXPLICIT_SCRIPT_EXTENSIONS = new Set<string>([
  ".sh",
  ".bash",
  ".zsh",
  ".py",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".rb",
]);

const DATA_EXTENSIONS = new Set<string>([
  ".json",
  ".md",
  ".txt",
  ".yaml",
  ".yml",
  ".toml",
  ".csv",
  ".tsv",
  ".sql",
  ".html",
  ".css",
  ".svg",
  ".png",
  ".jpg",
]);

const AUTO_INSTALL_RE =
  /\b(?:bun|npm|pnpm|yarn)\s+install\b|execFileSync\(\s*["'](?:bun|npm|pnpm|yarn)["']\s*,\s*\[\s*["']install["']|\bpip3?\s+install\b/i;

const PY_TTY_RE = /\b(?:input|getpass\.getpass)\s*\(/;
const NODE_TTY_RE = /\b(?:readline\.createInterface|prompts\s*\(|inquirer\.prompt)/;
// Allow leading whitespace so indented `read` inside `if`/`while` blocks is inspected.
const SH_READ_RE = /(?:^\s*|[;&|]\s*)read\b([^\n;&|]*)/;
// Avoid broken `\b` before non-word `--` and `[` tokens!
const TTY_GUARD_RE =
  /(?:\bisatty\b|\bisTTY\b|\bCI=1\b|(?:^|[\s"'(=])--(?:yes|non-interactive)\b|\[\s*-t\s+0\s*\]|\btest\s+-t\s+0\b)/;

export function readGitIndexModes(repoRoot: string): ReadonlyMap<string, string> {
  const modes = new Map<string, string>();
  try {
    const out = execFileSync("git", ["ls-files", "--stage", "-z"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    for (const entry of out.split("\0")) {
      if (!entry) continue;
      const tabIdx = entry.indexOf("\t");
      if (tabIdx === -1) continue;
      const mode = entry.slice(0, 6);
      const path = entry.slice(tabIdx + 1);
      modes.set(path, mode);
      const nfc = path.normalize("NFC");
      if (nfc !== path) {
        modes.set(nfc, mode);
      }
    }
  } catch {
    // Not a git repository or git unavailable; caller falls back to filesystem stat.
  }
  return modes;
}

export function runScriptRulesOnSkill(params: {
  readonly skill: SkillArtifact;
  readonly mode: DoctorMode;
  readonly repoRoot: string;
  readonly gitIndexModes: ReadonlyMap<string, string>;
}): readonly Diagnostic[] {
  const { skill, mode, repoRoot, gitIndexModes } = params;
  const diagnostics: Diagnostic[] = [];
  const skillPrefix = skill.skillMdRelPath.replace(/SKILL\.md$/i, "");

  for (const file of skill.files) {
    if (!file.isRegularFile || !file.relPath.startsWith("scripts/")) continue;
    if (!file.rawBytes) continue;
    const base = basename(file.relPath);
    if (base.startsWith(".")) continue; // Dotfiles like .prettierignore are config, not scripts.
    const ext = extname(file.relPath).toLowerCase();
    if (DATA_EXTENSIONS.has(ext)) continue;

    const text = file.rawBytes.toString("utf8");
    const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
    const hasShebang = firstLine.startsWith("#!");

    // Extensionless files (e.g. VERSION, LICENSE, Makefile) are only treated as scripts
    // when they carry a shebang or have an executable bit set.
    if (ext === "") {
      if (!hasShebang && !file.execBit) continue;
    } else if (!EXPLICIT_SCRIPT_EXTENSIONS.has(ext)) {
      continue;
    }

    const filePath = `${skillPrefix}${file.relPath}`;

    // 1. scripts/executable-hygiene
    if (text.includes("\r\n")) {
      diagnostics.push(
        makeDiag("scripts/executable-hygiene", {
          mode,
          severity: "error",
          skill: skill.name,
          filePath,
          line: 1,
          subject: "script-crlf",
          message: `Script "${file.relPath}" uses CRLF (\\r\\n) line endings, breaking POSIX shebang execution`,
          hint: "Convert to LF (safe-fixable via --fix).",
          llmEvalCode: [],
        }),
      );
    }

    if (!hasShebang && (ext === ".sh" || ext === ".bash" || ext === ".zsh" || ext === "")) {
      diagnostics.push(
        makeDiag("scripts/executable-hygiene", {
          mode,
          severity: "warning",
          skill: skill.name,
          filePath,
          line: 1,
          subject: "missing-shebang",
          message: `Shell script "${file.relPath}" is missing a portable shebang (e.g. #!/usr/bin/env sh)`,
          llmEvalCode: [],
          autofix: "never",
        }),
      );
    }

    if (hasShebang) {
      const repoRelPosix =
        sep === "\\"
          ? relative(repoRoot, file.absPath).replaceAll("\\", "/")
          : relative(repoRoot, file.absPath);
      const gitMode =
        gitIndexModes.get(repoRelPosix) ?? gitIndexModes.get(repoRelPosix.normalize("NFC"));
      // On Windows NTFS, untracked files have no POSIX +x bit; enforce Git index 100755 when tracked.
      const isExecutable =
        gitMode !== undefined
          ? gitMode === "100755"
          : process.platform === "win32"
            ? true
            : file.execBit;
      if (!isExecutable) {
        diagnostics.push(
          makeDiag("scripts/executable-hygiene", {
            mode,
            severity: mode === "repo" ? "error" : "warning",
            skill: skill.name,
            filePath,
            line: 1,
            subject: "missing-exec-bit",
            message: `Script "${file.relPath}" has a shebang but lacks the executable bit (${gitMode ? `Git index ${gitMode}` : "filesystem mode"})`,
            hint: "Run `chmod +x` (or `git update-index --chmod=+x`), or apply `--fix --unsafe`.",
            llmEvalCode: [],
            autofix: "unsafe",
          }),
        );
      }
    }

    if (AUTO_INSTALL_RE.test(text)) {
      diagnostics.push(
        makeDiag("scripts/executable-hygiene", {
          mode,
          severity: "warning",
          skill: skill.name,
          filePath,
          subject: "runtime-auto-install",
          message: `Script "${file.relPath}" runs package manager auto-install at runtime, which breaks offline/sandboxed harnesses`,
          hint: "Prefer zero-dependency Node 22 or POSIX sh scripts.",
          llmEvalCode: [],
          autofix: "never",
        }),
      );
    }

    // 2. scripts/interactive-tty-trap
    const hasGlobalTtyGuard = TTY_GUARD_RE.test(text);
    const scriptLines = text.split(/\r?\n/);
    for (let i = 0; i < scriptLines.length; i += 1) {
      const line = scriptLines[i] ?? "";
      const trimmed = line.trim();
      if (trimmed.startsWith("#") || trimmed.startsWith("//")) continue;

      if (ext === ".py" && PY_TTY_RE.test(line) && !hasGlobalTtyGuard) {
        diagnostics.push(
          makeDiag("scripts/interactive-tty-trap", {
            mode,
            skill: skill.name,
            filePath,
            line: i + 1,
            subject: `tty:${i + 1}`,
            message: `Interactive Python stdin prompt in "${file.relPath}:${i + 1}" can hang headless agent runs`,
            hint: "Guard with sys.stdin.isatty() or accept non-interactive CLI flags.",
            llmEvalCode: [],
          }),
        );
        break;
      }

      if ((ext === ".js" || ext === ".mjs" || ext === ".cjs" || ext === ".ts") && NODE_TTY_RE.test(line) && !hasGlobalTtyGuard) {
        diagnostics.push(
          makeDiag("scripts/interactive-tty-trap", {
            mode,
            skill: skill.name,
            filePath,
            line: i + 1,
            subject: `tty:${i + 1}`,
            message: `Interactive Node stdin prompt in "${file.relPath}:${i + 1}" can hang headless agent runs`,
            hint: "Guard with process.stdin.isTTY or accept CLI arguments.",
            llmEvalCode: [],
          }),
        );
        break;
      }

      if (ext === ".sh" || ext === ".bash" || ext === ".zsh" || ext === "") {
        const readMatch = SH_READ_RE.exec(line);
        if (readMatch) {
          const args = readMatch[1] ?? "";
          const hasTimeout = /(?:^|\s)-t\b/.test(args);
          const hasRedirection = args.includes("<") || line.includes("<<<");
          if (!hasTimeout && !hasRedirection && !hasGlobalTtyGuard) {
            diagnostics.push(
              makeDiag("scripts/interactive-tty-trap", {
                mode,
                skill: skill.name,
                filePath,
                line: i + 1,
                subject: `tty:${i + 1}`,
                message: `Unguarded interactive shell \`read\` in "${file.relPath}:${i + 1}" can hang headless agent runs`,
                hint: "Use CLI flags, file redirection, or a TTY/timeout guard (`-t`).",
                llmEvalCode: [],
              }),
            );
            break;
          }
        }
      }
    }
  }

  return diagnostics;
}

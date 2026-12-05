import { execFileSync } from "node:child_process";
import { extname, relative, sep } from "node:path";
import type { Diagnostic, DoctorMode, SkillArtifact } from "../types.ts";
import { getRuleDescriptor } from "./registry.ts";

function makeDiag(
  ruleId: string,
  params: {
    readonly severity?: "error" | "warning" | "info";
    readonly mode: DoctorMode;
    readonly skill: string;
    readonly filePath: string;
    readonly line?: number;
    readonly subject?: string;
    readonly message: string;
    readonly hint?: string;
  },
): Diagnostic {
  const desc = getRuleDescriptor(ruleId);
  const def = params.mode === "repo" ? desc.defaultSeverity.repo : desc.defaultSeverity.catalog;
  const severity = params.severity ?? (def === "disabled" ? "info" : def);
  return {
    ruleId: desc.id,
    area: desc.area,
    severity,
    skill: params.skill,
    filePath: params.filePath,
    line: params.line,
    subject: params.subject,
    message: params.message,
    hint: params.hint,
    llmEvalCode: desc.llmEvalCode,
    autofix: desc.autofix,
  };
}

const SCRIPT_EXTENSIONS = new Set<string>([
  ".sh",
  ".bash",
  ".zsh",
  ".py",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".rb",
  "",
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
const SH_READ_RE = /(?:^|[;&|]\s*)read\b([^\n;&|]*)/;
const TTY_GUARD_RE = /\b(?:isatty|isTTY|--yes|--non-interactive|CI=1|\[ -t 0 \]|test -t 0)\b/;

export function readGitIndexModes(repoRoot: string): ReadonlyMap<string, string> {
  const modes = new Map<string, string>();
  try {
    const out = execFileSync("git", ["ls-files", "--stage"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    for (const line of out.split("\n")) {
      if (!line) continue;
      const tabIdx = line.indexOf("\t");
      if (tabIdx === -1) continue;
      const mode = line.slice(0, 6);
      const path = line.slice(tabIdx + 1);
      modes.set(path, mode);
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
    const ext = extname(file.relPath).toLowerCase();
    if (DATA_EXTENSIONS.has(ext) || !SCRIPT_EXTENSIONS.has(ext)) continue;
    if (!file.rawBytes) continue;

    const text = file.rawBytes.toString("utf8");
    const filePath = `${skillPrefix}${file.relPath}`;
    const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
    const hasShebang = firstLine.startsWith("#!");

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
        }),
      );
    }

    if (hasShebang) {
      const repoRelPosix =
        sep === "\\"
          ? relative(repoRoot, file.absPath).replaceAll("\\", "/")
          : relative(repoRoot, file.absPath);
      const gitMode = gitIndexModes.get(repoRelPosix);
      const isExecutable = gitMode !== undefined ? gitMode === "100755" : file.execBit;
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

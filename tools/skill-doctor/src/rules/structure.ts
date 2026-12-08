import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Diagnostic, DoctorMode, SkillArtifact, SkillFileRecord } from "../types.ts";
import { existsCaseSensitive, safeDecodeUtf8 } from "../discovery.ts";
import {
  analyzeCodeFences,
  extractLinkAndProsePaths,
  levenshtein,
  stripInlineCodeSpans,
} from "../parsers/markdown.ts";
import { makeDiag } from "./diag.ts";

function toPosix(p: string): string {
  return sep === "\\" ? p.replaceAll("\\", "/") : p;
}

const URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const PLACEHOLDER_PATH_RE = /[<>*{}$\u2026]|\.\.\./;
const POSSESSIVE_CROSS_SKILL_RE = /(?:^|[\s(])(?:its|their|(?:[a-zA-Z0-9._`-]+)(?:'|\u2019)s)\s+$/i;
const PEER_SKILL_BACKTICK_MESSAGE_SUFFIX =
  '; for peer-skill paths, prefix each with `<peer>`\'s or "its"';
const PEER_SKILL_BACKTICK_HINT =
  'For peer-skill paths, prefix each backticked path with `<peer>`\'s or "its" (e.g., `peer`\'s `references/doc.md` or its `references/doc.md`).';
const EVAL_MANIFEST_BASENAMES = new Set<string>([
  "holdout.yaml",
  "holdout.yml",
  "holdout.json",
  "holdout.toml",
]);
const EXTRANEOUS_ROOT_DOCS = new Set<string>([
  "README.md",
  "CHANGELOG.md",
  "CONTRIBUTING.md",
  "INSTALLATION_GUIDE.md",
  "QUICK_REFERENCE.md",
]);
const TODO_PLACEHOLDER_RE = /(?:^[ ]{0,3}(?:[-*+][ ]+)?(?:TODO:|FIXME:)|\[TODO:[^\]\n]*\])/i;
const WINDOWS_RESOURCE_PATH_RE = /(?:^|[\s(`"'])(references|scripts|assets)\\([a-zA-Z0-9._/\\-]+)/;
const HARDCODED_HOME_PATH_GLOBAL_RE =
  /(?:^|[\s(`"'])((?:\/Users\/|\/home\/)([a-zA-Z0-9._-]+)\/[^\s`'"()]+|[A-Z]:\\Users\\([a-zA-Z0-9._-]+)\\[^\s`'"()]+)/g;
const COUNTEREXAMPLE_LINE_RE = /\b(?:avoid|never|bad|example|don't|do not|windows:|wrong)\b/i;

// Standard container / example / CI usernames that are NOT personal developer home directories.
const GENERIC_CONTAINER_HOME_USERS = new Set<string>([
  "node",
  "runner",
  "app",
  "user",
  "username",
  "you",
  "your-user",
  "vscode",
  "ubuntu",
  "codespace",
  "dev",
  "example",
]);

function isPossessiveCrossSkillBacktickRef(
  lines: readonly string[],
  startLine: number,
  refLine: number,
  rawTarget: string,
): boolean {
  const rawLine = lines[refLine - startLine] ?? "";
  if (!rawLine) return false;
  let idx = 0;
  let matchedAny = false;
  while (idx < rawLine.length) {
    const openTick = rawLine.indexOf("`", idx);
    if (openTick === -1) break;
    const closeTick = rawLine.indexOf("`", openTick + 1);
    if (closeTick === -1) break;
    const token = rawLine.slice(openTick + 1, closeTick).trim();
    if (token === rawTarget) {
      matchedAny = true;
      const preceding = rawLine.slice(Math.max(0, openTick - 80), openTick);
      if (!POSSESSIVE_CROSS_SKILL_RE.test(preceding)) {
        return false;
      }
    }
    idx = closeTick + 1;
  }
  return matchedAny;
}

function isIgnoredTarget(target: string): boolean {
  if (!target || target.startsWith("#") || target.startsWith("/")) return true;
  if (URI_SCHEME_RE.test(target)) return true;
  if (PLACEHOLDER_PATH_RE.test(target)) return true;
  return false;
}

function decodeLinkTarget(raw: string): string {
  const withoutHash = raw.split("#")[0] ?? "";
  const withoutQuery = withoutHash.split("?")[0] ?? "";
  try {
    return decodeURIComponent(withoutQuery);
  } catch {
    return withoutQuery;
  }
}

function suggestSiblingFilename(skillDir: string, relPosix: string): string | null {
  const parentRel = dirname(relPosix);
  const targetName = basename(relPosix);
  const parentAbs = parentRel === "." ? skillDir : join(skillDir, parentRel);
  if (!existsSync(parentAbs)) return null;

  let entries: string[];
  try {
    entries = readdirSync(parentAbs);
  } catch {
    return null;
  }

  let best: string | null = null;
  let bestDist = 4;
  for (const entry of entries) {
    if (entry.toLowerCase() === targetName.toLowerCase()) {
      return parentRel === "." ? entry : `${parentRel}/${entry}`;
    }
    const dist = levenshtein(entry.toLowerCase(), targetName.toLowerCase());
    if (dist < bestDist) {
      bestDist = dist;
      best = parentRel === "." ? entry : `${parentRel}/${entry}`;
    }
  }
  return best;
}

function scanHygieneInText(params: {
  readonly text: string;
  readonly startLine: number;
  readonly skill: string;
  readonly filePath: string;
  readonly mode: DoctorMode;
  readonly out: Diagnostic[];
}): void {
  const { text, startLine, skill, filePath, mode, out } = params;
  const fences = analyzeCodeFences(text, startLine);
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");

  for (let i = 0; i < lines.length; i += 1) {
    if (fences.lineInFence[i]) continue;
    const lineText = lines[i] ?? "";
    const lineNo = startLine + i;

    const strippedLine = stripInlineCodeSpans(lineText);
    if (TODO_PLACEHOLDER_RE.test(strippedLine)) {
      out.push(
        makeDiag("structure/hygiene-and-placeholders", {
          mode,
          autofix: "never",
          skill,
          filePath,
          line: lineNo,
          subject: `todo:${lineNo}`,
          message: `Unresolved [TODO:]/FIXME placeholder on line ${lineNo}`,
          llmEvalCode: [],
        }),
      );
    }

    if (!COUNTEREXAMPLE_LINE_RE.test(lineText)) {
      const winMatch = WINDOWS_RESOURCE_PATH_RE.exec(lineText);
      if (winMatch) {
        out.push(
          makeDiag("structure/hygiene-and-placeholders", {
            mode,
            severity: "warning",
            autofix: "safe",
            skill,
            filePath,
            line: lineNo,
            subject: `win-path:${winMatch[1]}\\${winMatch[2]}`,
            message: `Windows backslash resource path "${winMatch[1]}\\${winMatch[2]}" fails on POSIX harnesses`,
            hint: "Use POSIX forward slashes (safe-fixable via --fix when target exists).",
            llmEvalCode: [],
          }),
        );
      }

      for (const homeMatch of lineText.matchAll(HARDCODED_HOME_PATH_GLOBAL_RE)) {
        const rawHomePath = homeMatch[1]?.replace(/[.,;:!?]+$/, "");
        if (!rawHomePath) continue;
        const userSegment = (homeMatch[2] ?? homeMatch[3] ?? "").toLowerCase();
        if (!GENERIC_CONTAINER_HOME_USERS.has(userSegment)) {
          out.push(
            makeDiag("structure/hygiene-and-placeholders", {
              mode,
              autofix: "never",
              skill,
              filePath,
              line: lineNo,
              subject: `hardcoded-home:${rawHomePath}`,
              message: `Hardcoded personal home directory path "${rawHomePath}" breaks for other users`,
              hint: "Use relative paths or environment variables like $HOME.",
              llmEvalCode: [],
            }),
          );
        }
      }
    }
  }
}

export function runStructureRulesOnSkill(
  skill: SkillArtifact,
  mode: DoctorMode,
): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const fences = analyzeCodeFences(skill.body, skill.bodyStartLine);
  const skillPrefix = skill.skillMdRelPath.replace(/SKILL\.md$/i, "");

  // 1. structure/empty-body
  const strippedComments = skill.body.replace(/<!--[\s\S]*?-->/g, " ");
  const words = strippedComments.trim().split(/\s+/).filter((w) => w.length > 0);
  if (words.length < 3) {
    diagnostics.push(
      makeDiag("structure/empty-body", {
        mode,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        line: skill.bodyStartLine,
        subject: "empty-body",
        message: "SKILL.md body has fewer than 3 non-comment instruction words",
        llmEvalCode: [],
      }),
    );
  }

  // 2. structure/unclosed-code-fence
  if (fences.unclosedFence) {
    diagnostics.push(
      makeDiag("structure/unclosed-code-fence", {
        mode,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        line: fences.unclosedFence.line,
        subject: `unclosed-fence:${fences.unclosedFence.line}`,
        message: `Unclosed Markdown code fence (${fences.unclosedFence.marker}) opened at line ${fences.unclosedFence.line}`,
        hint: "Close the fenced block so following instructions are not swallowed as code.",
        llmEvalCode: [],
      }),
    );
  }

  // 3. structure/broken-relative-link (Markdown links + backticked skill paths, within-skill + case-sensitive)
  const bodyLines = skill.body.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const refs = extractLinkAndProsePaths(skill.body, skill.bodyStartLine, fences);
  const directLinkedFiles = new Set<string>();
  const seenTargets = new Set<string>();

  for (const ref of refs) {
    if (
      ref.kind === "backtick-path" &&
      isPossessiveCrossSkillBacktickRef(bodyLines, skill.bodyStartLine, ref.line, ref.target)
    ) {
      continue;
    }
    const decoded = decodeLinkTarget(ref.target);
    if (isIgnoredTarget(decoded)) continue;
    if (seenTargets.has(`${ref.line}:${decoded}`)) continue;
    seenTargets.add(`${ref.line}:${decoded}`);

    const resolvedTarget = resolve(skill.skillDir, decoded);
    const relFromSkill = toPosix(relative(skill.skillDir, resolvedTarget));

    if (relFromSkill.startsWith("..") || isAbsolute(relFromSkill)) {
      diagnostics.push(
        makeDiag("structure/broken-relative-link", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: ref.line,
          subject: decoded,
          message: `Relative path "${decoded}" escapes skill directory (breaks standalone npx skills add --skill installs)`,
          hint: "Keep all referenced files self-contained inside the skill directory.",
          llmEvalCode: [],
        }),
      );
      continue;
    }

    if (!existsCaseSensitive(skill.skillDir, relFromSkill)) {
      const suggestion = suggestSiblingFilename(skill.skillDir, relFromSkill);
      const isBacktick = ref.kind === "backtick-path";
      diagnostics.push(
        makeDiag("structure/broken-relative-link", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: ref.line,
          subject: decoded,
          message: `Broken or case-mismatched relative path "${decoded}"${suggestion ? ` (did you mean "${suggestion}"?)` : ""}${isBacktick ? PEER_SKILL_BACKTICK_MESSAGE_SUFFIX : ""}`,
          ...(isBacktick ? { hint: PEER_SKILL_BACKTICK_HINT } : {}),
          llmEvalCode: [],
        }),
      );
      continue;
    }

    directLinkedFiles.add(relFromSkill);
  }

  // 4. structure/unreferenced-files (repo evals/ boundary + BFS reachability + ref depth > 1 + broken secondary links + extraneous root docs)
  if (mode === "repo") {
    const hasEvalsDir =
      existsSync(join(skill.skillDir, "evals")) ||
      skill.files.some((f) => f.relPath === "evals" || f.relPath.startsWith("evals/"));
    if (hasEvalsDir) {
      diagnostics.push(
        makeDiag("structure/unreferenced-files", {
          mode,
          severity: "error",
          skill: skill.name,
          filePath: `${skillPrefix}evals`,
          subject: "bundled-evals-dir",
          message:
            'Bundled "evals/" directory inside skill folder violates the repo authoring/eval boundary (keep eval suites and holdouts out of skills/<name>/)',
          hint: "Keep behavioral evaluation suites and holdouts in the dedicated evaluation repository (see skills/author-skill/references/llm-eval-handoff.md).",
          llmEvalCode: [],
        }),
      );
    }
    for (const file of skill.files) {
      if (file.relPath.startsWith("evals/")) continue;
      if (EVAL_MANIFEST_BASENAMES.has(basename(file.relPath).toLowerCase())) {
        diagnostics.push(
          makeDiag("structure/unreferenced-files", {
            mode,
            severity: "error",
            skill: skill.name,
            filePath: `${skillPrefix}${file.relPath}`,
            subject: `bundled-eval-manifest:${file.relPath}`,
            message: `Bundled eval holdout manifest "${file.relPath}" inside skill folder violates the repo authoring/eval boundary`,
            hint: "Move holdout manifests out of skills/<name>/ to the dedicated evaluation repository.",
            llmEvalCode: [],
          }),
        );
      }
    }
  }

  const fileByRelPath = new Map<string, SkillFileRecord>(
    skill.files.map((f) => [f.relPath, f]),
  );
  const trackedDirs = new Set(["references", "scripts", "assets"]);
  const inventory = new Set<string>();
  for (const file of skill.files) {
    if (!file.isRegularFile) continue;
    if (EXTRANEOUS_ROOT_DOCS.has(file.relPath)) {
      diagnostics.push(
        makeDiag("structure/unreferenced-files", {
          mode,
          severity: mode === "repo" ? "warning" : "info",
          skill: skill.name,
          filePath: `${skillPrefix}${file.relPath}`,
          subject: file.relPath,
          message: `Extraneous auxiliary doc "${file.relPath}" inside skill directory`,
          hint: "Move agent-needed content into SKILL.md or references/ and keep repo docs at the repository root.",
          llmEvalCode: ["SKILL_EXTRA_FILES_DROPPED"],
        }),
      );
      continue;
    }
    const topDir = file.relPath.split("/")[0] ?? "";
    if (trackedDirs.has(topDir)) {
      inventory.add(file.relPath);
    }
  }

  if (inventory.size > 0) {
    const depthMap = new Map<string, number>();
    const queue: { relPath: string; depth: number }[] = [];

    for (const inv of inventory) {
      if (directLinkedFiles.has(inv) || skill.body.includes(inv)) {
        depthMap.set(inv, 1);
        queue.push({ relPath: inv, depth: 1 });
      }
    }

    let head = 0;
    while (head < queue.length) {
      const curr = queue[head];
      head += 1;
      if (!curr || curr.depth >= 4) continue;
      if (!curr.relPath.endsWith(".md") && !curr.relPath.endsWith(".txt")) continue;
      // Consume bounded discovery records only — never bypass the 2 MiB discovery cap with raw readFileSync.
      const record = fileByRelPath.get(curr.relPath);
      if (!record || !record.isRegularFile || record.rawBytes === null) continue;
      const decodedRec = safeDecodeUtf8(record.rawBytes);
      if (decodedRec.invalid) continue;
      const text = decodedRec.text;
      const subLines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
      const subFences = analyzeCodeFences(text, 1);
      const subRefs = extractLinkAndProsePaths(text, 1, subFences);
      const currDir = dirname(record.absPath);
      const currFilePath = `${skillPrefix}${curr.relPath}`;
      const seenSubTargets = new Set<string>();

      for (const sref of subRefs) {
        if (
          sref.kind === "backtick-path" &&
          isPossessiveCrossSkillBacktickRef(subLines, 1, sref.line, sref.target)
        ) {
          continue;
        }
        const dec = decodeLinkTarget(sref.target);
        if (isIgnoredTarget(dec)) continue;
        if (seenSubTargets.has(`${sref.line}:${dec}`)) continue;
        seenSubTargets.add(`${sref.line}:${dec}`);

        // Backticked bundle paths (`references/foo.md`, `scripts/check.mjs`) are authored relative
        // to the skill root, whereas standard Markdown links `[...](...)` resolve relative to the current file.
        let resolvedSub: string;
        if (sref.kind === "backtick-path") {
          if (dec.startsWith("../")) {
            const fromCurr = resolve(currDir, dec);
            const relFromCurr = toPosix(relative(skill.skillDir, fromCurr));
            resolvedSub =
              !relFromCurr.startsWith("..") &&
              !isAbsolute(relFromCurr) &&
              existsCaseSensitive(skill.skillDir, relFromCurr)
                ? fromCurr
                : resolve(skill.skillDir, dec);
          } else {
            resolvedSub = resolve(skill.skillDir, dec);
          }
        } else {
          resolvedSub = resolve(currDir, dec);
        }
        const relFromSkill = toPosix(relative(skill.skillDir, resolvedSub));

        if (relFromSkill.startsWith("..") || isAbsolute(relFromSkill)) {
          diagnostics.push(
            makeDiag("structure/broken-relative-link", {
              mode,
              skill: skill.name,
              filePath: currFilePath,
              line: sref.line,
              subject: dec,
              message: `Relative path "${dec}" inside "${curr.relPath}" escapes skill directory`,
              llmEvalCode: [],
            }),
          );
          continue;
        }

        if (!existsCaseSensitive(skill.skillDir, relFromSkill)) {
          const suggestion = suggestSiblingFilename(skill.skillDir, relFromSkill);
          const isBacktick = sref.kind === "backtick-path";
          diagnostics.push(
            makeDiag("structure/broken-relative-link", {
              mode,
              skill: skill.name,
              filePath: currFilePath,
              line: sref.line,
              subject: dec,
              message: `Broken or case-mismatched relative path "${dec}" inside "${curr.relPath}"${suggestion ? ` (did you mean "${suggestion}"?)` : ""}${isBacktick ? PEER_SKILL_BACKTICK_MESSAGE_SUFFIX : ""}`,
              ...(isBacktick ? { hint: PEER_SKILL_BACKTICK_HINT } : {}),
              llmEvalCode: [],
            }),
          );
          continue;
        }

        if (inventory.has(relFromSkill) && !depthMap.has(relFromSkill)) {
          const nextDepth = curr.depth + 1;
          depthMap.set(relFromSkill, nextDepth);
          queue.push({ relPath: relFromSkill, depth: nextDepth });
        }
      }
    }

    for (const inv of inventory) {
      const d = depthMap.get(inv);
      if (d === undefined) {
        diagnostics.push(
          makeDiag("structure/unreferenced-files", {
            mode,
            skill: skill.name,
            filePath: skill.skillMdRelPath,
            subject: inv,
            message: `Unreferenced bundled file "${inv}" is not linked from SKILL.md`,
            hint: "Link it from SKILL.md with a clear condition for when to read it, or delete it.",
            llmEvalCode: ["SKILL_EXTRA_FILES_DROPPED"],
          }),
        );
      } else if (d > 1 && inv.startsWith("references/")) {
        diagnostics.push(
          makeDiag("structure/unreferenced-files", {
            mode,
            skill: skill.name,
            filePath: skill.skillMdRelPath,
            subject: inv,
            message: `Reference file "${inv}" is nested at reference depth ${d} (keep references one level deep from SKILL.md)`,
            llmEvalCode: [],
          }),
        );
      }
    }
  }

  // 5. structure/hygiene-and-placeholders (frontmatter, SKILL.md body, references/, and linked root markdown)
  if (
    skill.frontmatter.ok &&
    skill.frontmatter.data &&
    typeof skill.frontmatter.data["description"] === "string" &&
    /\[TODO:/i.test(skill.frontmatter.data["description"])
  ) {
    diagnostics.push(
      makeDiag("structure/hygiene-and-placeholders", {
        mode,
        autofix: "never",
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        line: skill.frontmatter.keyLines.get("description") ?? 2,
        subject: "todo-description",
        message: "Frontmatter `description` still contains an unresolved [TODO:] placeholder",
        llmEvalCode: [],
      }),
    );
  }

  scanHygieneInText({
    text: skill.body,
    startLine: skill.bodyStartLine,
    skill: skill.name,
    filePath: skill.skillMdRelPath,
    mode,
    out: diagnostics,
  });

  for (const file of skill.files) {
    if (!file.isRegularFile || !file.rawBytes || file.relPath === skill.actualSkillMdFilename) {
      continue;
    }
    const isRefFile = file.relPath.startsWith("references/");
    const isLinkedRootDoc =
      !file.relPath.includes("/") &&
      (directLinkedFiles.has(file.relPath) || skill.body.includes(file.relPath));
    if (!isRefFile && !isLinkedRootDoc) continue;
    const ext = extname(file.relPath).toLowerCase();
    if (ext !== ".md" && ext !== ".markdown" && ext !== ".txt") continue;
    const decoded = safeDecodeUtf8(file.rawBytes);
    if (decoded.invalid) continue;
    scanHygieneInText({
      text: decoded.text,
      startLine: 1,
      skill: skill.name,
      filePath: `${skillPrefix}${file.relPath}`,
      mode,
      out: diagnostics,
    });
  }

  return diagnostics;
}

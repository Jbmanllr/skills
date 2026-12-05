import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Diagnostic, DoctorMode, SkillArtifact } from "../types.ts";
import { existsCaseSensitive } from "../discovery.ts";
import {
  analyzeCodeFences,
  extractLinkAndProsePaths,
  levenshtein,
} from "../parsers/markdown.ts";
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

function toPosix(p: string): string {
  return sep === "\\" ? p.replaceAll("\\", "/") : p;
}

const URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const PLACEHOLDER_PATH_RE = /[<>*{}$]/;
const EXTRANEOUS_ROOT_DOCS = new Set<string>([
  "README.md",
  "CHANGELOG.md",
  "CONTRIBUTING.md",
  "INSTALLATION_GUIDE.md",
  "QUICK_REFERENCE.md",
]);
const TODO_STANDALONE_RE = /^[ ]{0,3}(?:[-*+][ ]+)?(?:\[TODO:[^\n]*\]|TODO:|FIXME:)/i;
const WINDOWS_RESOURCE_PATH_RE = /(?:^|[\s(`"'])(references|scripts|assets)\\([a-zA-Z0-9._/\\-]+)/;
const HARDCODED_HOME_PATH_RE =
  /(?:^|[\s(`"'])((?:\/Users\/|\/home\/)[a-zA-Z0-9._-]+\/[^\s`'"()]+|[A-Z]:\\Users\\[a-zA-Z0-9._-]+\\[^\s`'"()]+)/;
const COUNTEREXAMPLE_LINE_RE = /\b(?:avoid|never|bad|example|don't|do not|windows:|wrong)\b/i;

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

export function runStructureRulesOnSkill(
  skill: SkillArtifact,
  mode: DoctorMode,
): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const fences = analyzeCodeFences(skill.body, skill.bodyStartLine);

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
      }),
    );
  }

  // 3. structure/broken-relative-link (Markdown links + backticked prose paths, within-skill + case-sensitive)
  const refs = extractLinkAndProsePaths(skill.body, skill.bodyStartLine, fences);
  const directLinkedFiles = new Set<string>();
  const seenTargets = new Set<string>();

  for (const ref of refs) {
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
        }),
      );
      continue;
    }

    if (!existsCaseSensitive(skill.skillDir, relFromSkill)) {
      const suggestion = suggestSiblingFilename(skill.skillDir, relFromSkill);
      diagnostics.push(
        makeDiag("structure/broken-relative-link", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: ref.line,
          subject: decoded,
          message: `Broken or case-mismatched relative path "${decoded}"${suggestion ? ` (did you mean "${suggestion}"?)` : ""}`,
        }),
      );
      continue;
    }

    directLinkedFiles.add(relFromSkill);
  }

  // 4. structure/unreferenced-files (BFS reachability + ref depth > 1 + extraneous root docs)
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
          filePath: `${skill.skillMdRelPath.replace(/SKILL\.md$/i, "")}${file.relPath}`,
          subject: file.relPath,
          message: `Extraneous auxiliary doc "${file.relPath}" inside skill directory`,
          hint: "Move agent-needed content into SKILL.md or references/ and keep repo docs at the repository root.",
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

    // Also count plain text mentions of inventory paths inside SKILL.md body (case-sensitive).
    for (const inv of inventory) {
      if (directLinkedFiles.has(inv) || skill.body.includes(inv)) {
        depthMap.set(inv, 1);
        queue.push({ relPath: inv, depth: 1 });
      }
    }

    // BFS across linked text files inside the skill to find transitive depth > 1 files.
    let head = 0;
    while (head < queue.length) {
      const curr = queue[head];
      head += 1;
      if (!curr || curr.depth >= 4) continue;
      if (!curr.relPath.endsWith(".md") && !curr.relPath.endsWith(".txt")) continue;
      const abs = join(skill.skillDir, curr.relPath);
      if (!existsSync(abs)) continue;
      let text: string;
      try {
        text = readFileSync(abs, "utf8");
      } catch {
        continue;
      }
      const subFences = analyzeCodeFences(text, 1);
      const subRefs = extractLinkAndProsePaths(text, 1, subFences);
      const currDir = dirname(abs);

      for (const sref of subRefs) {
        const dec = decodeLinkTarget(sref.target);
        if (isIgnoredTarget(dec)) continue;
        const resolvedSub = resolve(currDir, dec);
        const relFromSkill = toPosix(relative(skill.skillDir, resolvedSub));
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
          }),
        );
      }
    }
  }

  // 5. structure/hygiene-and-placeholders
  if (
    skill.frontmatter.ok &&
    skill.frontmatter.data &&
    typeof skill.frontmatter.data["description"] === "string" &&
    /\[TODO:/i.test(skill.frontmatter.data["description"])
  ) {
    diagnostics.push(
      makeDiag("structure/hygiene-and-placeholders", {
        mode,
        skill: skill.name,
        filePath: skill.skillMdRelPath,
        line: skill.frontmatter.keyLines.get("description") ?? 2,
        subject: "todo-description",
        message: "Frontmatter `description` still contains an unresolved [TODO:] placeholder",
      }),
    );
  }

  const lines = skill.body.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    if (fences.lineInFence[i]) continue;
    const lineText = lines[i] ?? "";
    const lineNo = skill.bodyStartLine + i;

    if (TODO_STANDALONE_RE.test(lineText)) {
      diagnostics.push(
        makeDiag("structure/hygiene-and-placeholders", {
          mode,
          skill: skill.name,
          filePath: skill.skillMdRelPath,
          line: lineNo,
          subject: `todo:${lineNo}`,
          message: `Unresolved [TODO:]/FIXME placeholder on line ${lineNo}`,
        }),
      );
    }

    if (!COUNTEREXAMPLE_LINE_RE.test(lineText)) {
      const winMatch = WINDOWS_RESOURCE_PATH_RE.exec(lineText);
      if (winMatch) {
        diagnostics.push(
          makeDiag("structure/hygiene-and-placeholders", {
            mode,
            skill: skill.name,
            filePath: skill.skillMdRelPath,
            line: lineNo,
            subject: `win-path:${winMatch[1]}\\${winMatch[2]}`,
            message: `Windows backslash resource path "${winMatch[1]}\\${winMatch[2]}" fails on POSIX harnesses`,
            hint: "Use POSIX forward slashes (safe-fixable via --fix when target exists).",
          }),
        );
      }

      const homeMatch = HARDCODED_HOME_PATH_RE.exec(lineText);
      if (homeMatch && homeMatch[1]) {
        diagnostics.push(
          makeDiag("structure/hygiene-and-placeholders", {
            mode,
            severity: mode === "repo" ? "error" : "warning",
            skill: skill.name,
            filePath: skill.skillMdRelPath,
            line: lineNo,
            subject: `hardcoded-home:${homeMatch[1]}`,
            message: `Hardcoded personal home directory path "${homeMatch[1]}" breaks for other users`,
            hint: "Use relative paths or environment variables like $HOME.",
          }),
        );
      }
    }
  }

  return diagnostics;
}

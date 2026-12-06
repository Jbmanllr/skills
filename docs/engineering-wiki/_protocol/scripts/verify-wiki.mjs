#!/usr/bin/env node
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";

const VALID_PHASES = new Set(["bootstrap", "plan", "wave", "final"]);
const VALID_STATUSES = new Set(["pending", "drafted", "repair", "verified", "blocked", "stale"]);
const TERMINAL_STATUSES = new Set(["verified", "blocked"]);
const ALLOWED_ROOT_MD = new Set([
  "README.md",
  "CONCEPTS.md",
  "GLOSSARY.md",
  "BIBLIOGRAPHY.md",
]);

function parseArgs(argv) {
  const opts = {
    root: null,
    phase: "final",
    wave: null,
    inputs: [],
    generate: false,
    dependents: null,
    format: "text",
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--root") opts.root = argv[++i] ?? null;
    else if (a === "--phase") opts.phase = argv[++i] ?? "final";
    else if (a === "--wave") opts.wave = argv[++i] ?? null;
    else if (a === "--inputs") {
      const raw = argv[++i] ?? "";
      opts.inputs.push(...raw.split(",").map((s) => s.trim()).filter(Boolean));
    } else if (a === "--generate") opts.generate = true;
    else if (a === "--dependents") opts.dependents = argv[++i] ?? null;
    else if (a === "--format") opts.format = argv[++i] ?? "text";
    else throw new Error(`Unknown argument: ${a}`);
  }
  return opts;
}

function canonicalRealpath(p) {
  const abs = resolve(p);
  return existsSync(abs) ? realpathSync(abs) : abs;
}

function isOutside(base, target) {
  const rel = toPosix(relative(base, target));
  return rel === ".." || rel.startsWith("../") || isAbsolute(rel);
}

function pathsOverlap(a, b) {
  if (a === b) return true;
  return !isOutside(a, b) || !isOutside(b, a);
}

function toPosix(p) {
  return p.split("\\").join("/");
}

function readJsonStrict(filePath, errors, code) {
  if (!existsSync(filePath)) {
    errors.push({ code, file: filePath, message: "Missing required JSON file" });
    return null;
  }
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch (err) {
    errors.push({ code: "INVALID_JSON", file: filePath, message: String(err.message) });
    return null;
  }
}

function walkMarkdown(rootDir, currentDir = rootDir, out = []) {
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const abs = join(currentDir, entry.name);
    const rel = toPosix(relative(rootDir, abs));
    if (entry.isDirectory()) {
      if (rel === "_meta" || rel.startsWith("_meta/") || entry.name === ".git") continue;
      walkMarkdown(rootDir, abs, out);
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      out.push(rel);
    }
  }
  return out.sort();
}

function stripFencedCode(md) {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      out.push("");
      continue;
    }
    out.push(inFence ? "" : line);
  }
  return out.join("\n");
}

function stripCodeAndQuotes(md) {
  return stripFencedCode(md)
    .replace(/`[^`\n]+`/g, "")
    .replace(/"[^"\n]*"/g, "");
}

function githubSlug(headingText) {
  return headingText
    .trim()
    .toLowerCase()
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-");
}

function normalizeConceptKey(raw) {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function collectAnchors(md) {
  const clean = stripFencedCode(md);
  const anchors = new Set();
  const seen = new Map();
  for (const line of clean.split("\n")) {
    const m = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (!m) continue;
    const base = githubSlug(m[1]);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    anchors.add(count === 0 ? base : `${base}-${count}`);
  }
  return anchors;
}

function extractRelativeLinks(md) {
  const clean = stripFencedCode(md).replace(/`[^`\n]+`/g, "");
  const links = [];
  const re = /(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  for (const m of clean.matchAll(re)) {
    const target = m[1];
    if (/^(https?:|mailto:|tel:|data:|#)/i.test(target)) continue;
    links.push(target);
  }
  return links;
}

function checkEscape(rootReal, targetAbs) {
  return isOutside(rootReal, targetAbs) || resolve(rootReal, relative(rootReal, targetAbs)) !== targetAbs;
}

function splitTopSections(md) {
  const clean = stripFencedCode(md);
  const sections = new Map();
  let current = "_header";
  let buf = [];
  for (const line of clean.split("\n")) {
    const m = /^##\s+(\d+)\.\s+(.+)$/.exec(line);
    if (m) {
      sections.set(current, buf.join("\n"));
      current = m[1];
      buf = [line];
    } else {
      buf.push(line);
    }
  }
  sections.set(current, buf.join("\n"));
  return sections;
}

function parseEvidencePack(evText) {
  const cards = new Map();
  const clean = stripFencedCode(evText);
  const parts = clean.split(/^###\s+/m);
  for (let i = 1; i < parts.length; i++) {
    const block = parts[i];
    const firstLine = block.split("\n")[0] ?? "";
    const idMatch = /^\[(S\d+)\]\s*(.*)$/.exec(firstLine.trim());
    if (!idMatch) continue;
    const id = idMatch[1];
    const title = idMatch[2].trim();
    const depthMatch = /\*\*Inspection Depth:\*\*\s*`?\[(Full-Text|Partial-Text[^\]]*|Abstract-Only|Not-Retrieved)\]`?/i.exec(block);
    const depth = depthMatch ? depthMatch[1] : null;
    const hasLocator = /-\s+\*\*Locator:\*\*\s+\S+/.test(block);
    const hasQuote = /-\s+\*\*Verbatim Quote:\*\*\s+\S+/.test(block);
    const idUrlMatch = /-\s+\*\*Identifier \/ URL:\*\*\s+(.+)/.exec(block);
    const provMatch = /\*\*Provenance:\*\*\s*`?(\[[^\]]+\])`?/.exec(block);
    cards.set(id, {
      id,
      title,
      depth,
      hasLocator,
      hasQuote,
      identifier: idUrlMatch ? idUrlMatch[1].trim() : "",
      provenance: provMatch ? provMatch[1].trim() : "",
    });
  }
  return cards;
}

function extractBodyCitationIds(text) {
  const clean = stripFencedCode(text).replace(/`[^`\n]+`/g, "");
  const ids = new Set();
  for (const m of clean.matchAll(/\[(S\d+)\]/g)) ids.add(m[1]);
  return ids;
}

function extractBibliographyIds(sec9) {
  const ids = new Set();
  for (const m of sec9.matchAll(/\[(S\d+)\]/g)) ids.add(m[1]);
  return ids;
}

function collectUnverifiedLines(md) {
  const clean = stripFencedCode(md);
  const hits = [];
  for (const line of clean.split("\n")) {
    if (/^#{1,6}\s+/.test(line)) continue;
    const noCode = line.replace(/`[^`\n]+`/g, "");
    if (/\[Unverified\]/.test(noCode)) hits.push(line.trim());
  }
  return hits;
}

function checkPlaceholders(md) {
  const prose = stripCodeAndQuotes(md);
  const hits = [];
  for (const line of prose.split("\n")) {
    if (/^#{1,6}\s+/.test(line)) continue;
    if (/\b(TODO|TBD|FIXME)\b|insert citation/i.test(line)) {
      hits.push(line.trim().slice(0, 100));
    }
  }
  return hits;
}

function parseCrossLinks(metaDir, errors) {
  const p = join(metaDir, "CROSS-LINKS.tsv");
  const rows = [];
  if (!existsSync(p)) return rows;
  const lines = readFileSync(p, "utf8").replace(/\r\n/g, "\n").split("\n").filter((l) => l.trim().length > 0);
  const seen = new Map();
  for (let i = 1; i < lines.length; i++) {
    const [concept = "", owner_id = "", owner_path = "", anchor = "", notes = ""] = lines[i].split("\t");
    const norm = normalizeConceptKey(concept);
    if (!norm) continue;
    if (seen.has(norm)) {
      errors.push({
        code: "DUPLICATE_CONCEPT",
        file: "_meta/CROSS-LINKS.tsv",
        message: `Duplicate normalized concept "${concept}" collides with "${seen.get(norm)}"`,
      });
    } else {
      seen.set(norm, concept);
      rows.push({ concept, owner_id, owner_path, anchor, notes });
    }
  }
  return rows;
}

function extractSkillRows(sec8, dossierId) {
  const rows = [];
  for (const line of sec8.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) continue;
    const cells = trimmed
      .slice(1, trimmed.endsWith("|") ? -1 : undefined)
      .split("|")
      .map((c) => c.trim());
    if (cells.length < 6) continue;
    if (/^candidate skill/i.test(cells[0]) || /^-+$/.test(cells[0])) continue;
    rows.push([dossierId, ...cells.slice(0, 8)]);
  }
  return rows;
}

function findDependents(rootReal, targetId) {
  const metaDir = join(rootReal, "_meta");
  const errors = [];
  const manifest = readJsonStrict(join(metaDir, "MANIFEST.json"), errors, "MISSING_META_FILE");
  if (!manifest || !Array.isArray(manifest.dossiers)) {
    return { dependents: [], errors };
  }
  const entry = manifest.dossiers.find((d) => d.id === targetId);
  if (!entry) {
    errors.push({ code: "UNKNOWN_DOSSIER_ID", file: "_meta/MANIFEST.json", message: `Unknown dossier id: ${targetId}` });
    return { dependents: [], errors };
  }
  const targetRel = toPosix(normalize(entry.path));
  const diskMd = walkMarkdown(rootReal);
  const dependents = [];
  for (const rel of diskMd) {
    if (rel === targetRel || ALLOWED_ROOT_MD.has(rel)) continue;
    const srcAbs = resolve(rootReal, rel);
    const text = readFileSync(srcAbs, "utf8");
    const linksToTarget = extractRelativeLinks(text).some((raw) => {
      const [pathPart] = raw.split("#");
      const targetAbs = resolve(dirname(srcAbs), pathPart);
      return !checkEscape(rootReal, targetAbs) && toPosix(relative(rootReal, targetAbs)) === targetRel;
    });
    if (linksToTarget) dependents.push(rel);
  }
  return { dependents, errors };
}

function writeGeneratedArtifacts(rootReal, manifest, crossLinkRows, collected) {
  const metaDir = join(rootReal, "_meta");
  mkdirSync(metaDir, { recursive: true });

  // 1. _meta/GAPS.md
  const gapLines = ["# Unresolved Gaps & Blocked Units", "", "## Blocked Dossiers"];
  const blocked = manifest.dossiers.filter((d) => d.status === "blocked");
  if (blocked.length === 0) {
    gapLines.push("- None.");
  } else {
    for (const b of blocked) {
      gapLines.push(`- \`${b.id}\` (\`${b.path}\`): ${b.blocked_reason ?? "unspecified reason"}`);
    }
  }
  gapLines.push("", "## `[Unverified]` Claims");
  if (collected.unverified.length === 0) {
    gapLines.push("- None.");
  } else {
    for (const u of collected.unverified) {
      gapLines.push(`- \`${u.id}\` (\`${u.path}\`): ${u.line}`);
    }
  }
  writeFileSync(join(metaDir, "GAPS.md"), `${gapLines.join("\n")}\n`, "utf8");

  // 2. CONCEPTS.md
  const conceptLines = [
    "# Concept Index (Single-Owner Lookup)",
    "",
    "| Concept | Owner ID | Canonical Dossier | Notes |",
    "| --- | --- | --- | --- |",
  ];
  const sortedConcepts = [...crossLinkRows].sort((a, b) => a.concept.localeCompare(b.concept));
  for (const r of sortedConcepts) {
    const linkTarget = r.anchor ? `${r.owner_path}#${r.anchor}` : r.owner_path;
    conceptLines.push(`| ${r.concept} | \`${r.owner_id}\` | [${r.owner_path}](${linkTarget}) | ${r.notes} |`);
  }
  writeFileSync(join(rootReal, "CONCEPTS.md"), `${conceptLines.join("\n")}\n`, "utf8");

  // 3. BIBLIOGRAPHY.md
  const bibLines = ["# Consolidated Primary-Source Bibliography", ""];
  if (collected.bibEntries.length === 0) {
    bibLines.push("- No inspected evidence packs yet.");
  } else {
    for (const e of collected.bibEntries) {
      bibLines.push(
        `- \`[${e.dossierId}:${e.id}]\` ${e.title} — ${e.identifier || "no-id"} (${e.provenance || "untagged"} · ${e.depth || "unknown"})`,
      );
    }
  }
  writeFileSync(join(rootReal, "BIBLIOGRAPHY.md"), `${bibLines.join("\n")}\n`, "utf8");

  // 4. _meta/SKILLS.tsv
  const skillHeader =
    "dossier_id\tslug\ttrigger\tinvariants\tred_failure\tred_status\tbacking\tverification_gate\tnon_goal";
  const skillBody = collected.skills.map((cols) => cols.map((c) => c.replace(/\t|\r?\n/g, " ")).join("\t"));
  writeFileSync(join(metaDir, "SKILLS.tsv"), `${[skillHeader, ...skillBody].join("\n")}\n`, "utf8");
}

function validateWiki(rootReal, opts) {
  const errors = [];
  const warnings = [];
  const stats = { dossiers_checked: 0, links_checked: 0, unverified_claims: 0 };
  const collected = { unverified: [], bibEntries: [], skills: [] };
  const metaDir = join(rootReal, "_meta");
  const run = readJsonStrict(join(metaDir, "RUN.json"), errors, "MISSING_META_FILE");
  const caps = readJsonStrict(join(metaDir, "RETRIEVAL-CAPABILITIES.json"), errors, "MISSING_META_FILE");
  const manifest = readJsonStrict(join(metaDir, "MANIFEST.json"), errors, "MISSING_META_FILE");

  for (const rel of ["CROSS-LINKS.tsv", "SOURCE-ATLAS.tsv", "LOG.md"]) {
    const p = join(metaDir, rel);
    if (!existsSync(p)) {
      errors.push({ code: "MISSING_META_FILE", file: p, message: `Missing required _meta/${rel}` });
    }
  }
  if (run && !run.run_id) {
    errors.push({ code: "INVALID_RUN_META", file: "_meta/RUN.json", message: "RUN.json requires non-empty run_id" });
  }
  if (caps && caps.worker_canary_passed !== true) {
    errors.push({
      code: "CANARY_FAILED",
      file: "_meta/RETRIEVAL-CAPABILITIES.json",
      message: "worker_canary_passed must be true",
    });
  }
  if (!manifest || !Array.isArray(manifest.dossiers)) {
    if (manifest) {
      errors.push({
        code: "INVALID_MANIFEST",
        file: "_meta/MANIFEST.json",
        message: "MANIFEST.json must contain a dossiers array",
      });
    }
    return { errors, warnings, stats };
  }

  const crossLinkRows = parseCrossLinks(metaDir, errors);

  if (opts.phase === "bootstrap") {
    return { errors, warnings, stats };
  }

  const byPath = new Map();
  const pendingPaths = new Set();
  const seenIds = new Set();

  for (const d of manifest.dossiers) {
    if (!d.id || !d.path) {
      errors.push({ code: "INVALID_MANIFEST_ENTRY", file: "_meta/MANIFEST.json", message: "Dossier entry requires id and path" });
      continue;
    }
    if (seenIds.has(d.id)) {
      errors.push({ code: "DUPLICATE_DOSSIER_ID", file: "_meta/MANIFEST.json", message: `Duplicate dossier id: ${d.id}` });
    }
    seenIds.add(d.id);
    const relPath = toPosix(normalize(d.path));
    byPath.set(relPath, d);

    if (!VALID_STATUSES.has(d.status)) {
      errors.push({
        code: "INVALID_STATUS",
        file: relPath,
        message: `Illegal status "${d.status}" (allowed: ${[...VALID_STATUSES].join(", ")})`,
      });
    }
    if (d.status === "pending") pendingPaths.add(relPath);
    if (opts.phase === "final" && !TERMINAL_STATUSES.has(d.status)) {
      errors.push({
        code: "NON_TERMINAL_STATUS",
        file: relPath,
        message: `Dossier ${d.id} has non-terminal status "${d.status}" in final phase`,
      });
    }

    const dossierAbs = resolve(rootReal, relPath);
    const shouldExist = d.status !== "pending" && d.status !== "blocked";
    const fileExists = existsSync(dossierAbs);
    if (shouldExist && !fileExists) {
      errors.push({
        code: "MISSING_DOSSIER_FILE",
        file: relPath,
        message: `Dossier ${d.id} (status=${d.status}) is missing on disk`,
      });
    }

    if (fileExists) {
      stats.dossiers_checked++;
      const text = readFileSync(dossierAbs, "utf8");
      const statusMatch = /^-\s+\*\*Status:\*\*\s+`([^`]+)`/m.exec(text);
      if (!statusMatch) {
        errors.push({ code: "MISSING_HEADER_STATUS", file: relPath, message: "Missing '- **Status:** `<status>`' header" });
      } else if (statusMatch[1] !== d.status) {
        errors.push({
          code: "HEADER_STATUS_MISMATCH",
          file: relPath,
          message: `Header status "${statusMatch[1]}" != manifest status "${d.status}"`,
        });
      }

      for (const hit of checkPlaceholders(text)) {
        errors.push({ code: "PLACEHOLDER_TEXT", file: relPath, message: `Unresolved placeholder in prose: ${hit}` });
      }

      const unverifiedLines = collectUnverifiedLines(text);
      stats.unverified_claims += unverifiedLines.length;
      for (const line of unverifiedLines) {
        collected.unverified.push({ id: d.id, path: relPath, line });
      }

      const isSynthesis = d.volume === "18" || String(d.id).startsWith("18-");
      const sections = splitTopSections(text);
      if (!isSynthesis) {
        for (let s = 1; s <= 9; s++) {
          if (!sections.has(String(s))) {
            errors.push({ code: "MISSING_SECTION", file: relPath, message: `Missing required heading '## ${s}.'` });
          }
        }
        if (sections.has("8")) {
          collected.skills.push(...extractSkillRows(sections.get("8"), d.id));
        }
      }

      const evRel = d.evidence_path ? toPosix(normalize(d.evidence_path)) : `_meta/evidence/${d.id}.md`;
      const evAbs = resolve(rootReal, evRel);
      if (!isSynthesis && shouldExist) {
        if (!existsSync(evAbs)) {
          errors.push({ code: "MISSING_EVIDENCE_PACK", file: relPath, message: `Missing Evidence Pack: ${evRel}` });
        } else {
          const evCards = parseEvidencePack(readFileSync(evAbs, "utf8"));
          for (const card of evCards.values()) {
            collected.bibEntries.push({ dossierId: d.id, ...card });
            const requiresQuote = card.depth && /^(Full-Text|Partial-Text)/i.test(card.depth);
            if (requiresQuote && (!card.hasLocator || !card.hasQuote)) {
              errors.push({
                code: "MISSING_QUOTE_OR_LOCATOR",
                file: evRel,
                message: `Evidence card [${card.id}] (${card.depth}) must include both Locator and Verbatim Quote`,
              });
            }
          }

          const sec9 = sections.get("9") ?? "";
          const bibIds = extractBibliographyIds(sec9);
          const bodyOnly = [...sections.entries()]
            .filter(([k]) => k !== "9")
            .map(([, v]) => v)
            .join("\n");
          const bodyIds = extractBodyCitationIds(bodyOnly);

          for (const cid of bodyIds) {
            if (!bibIds.has(cid) || !evCards.has(cid)) {
              errors.push({
                code: "DANGLING_CITATION",
                file: relPath,
                message: `Body cites [${cid}] but it is missing from Section 9 bibliography or ${evRel}`,
              });
            }
          }
          for (const bid of bibIds) {
            if (!evCards.has(bid)) {
              errors.push({
                code: "MISSING_EVIDENCE_CARD",
                file: relPath,
                message: `Section 9 lists [${bid}] but no matching card exists in ${evRel}`,
              });
            }
          }
        }
      }
    }
  }

  const diskMd = walkMarkdown(rootReal);
  for (const rel of diskMd) {
    if (ALLOWED_ROOT_MD.has(rel)) continue;
    if (/^[^/]+\/README\.md$/.test(rel)) continue;
    if (!byPath.has(rel)) {
      errors.push({
        code: "ORPHAN_FILE",
        file: rel,
        message: `Unregistered Markdown file not in _meta/MANIFEST.json: ${rel}`,
      });
    }
  }

  const anchorCache = new Map();
  const getAnchors = (absPath) => {
    if (!anchorCache.has(absPath)) {
      anchorCache.set(absPath, collectAnchors(readFileSync(absPath, "utf8")));
    }
    return anchorCache.get(absPath);
  };

  for (const rel of diskMd) {
    const srcAbs = resolve(rootReal, rel);
    const text = readFileSync(srcAbs, "utf8");
    for (const rawTarget of extractRelativeLinks(text)) {
      stats.links_checked++;
      const [pathPart, hashPart] = rawTarget.split("#");
      const targetAbs = resolve(dirname(srcAbs), pathPart);
      if (checkEscape(rootReal, targetAbs)) {
        errors.push({ code: "LINK_ESCAPES_ROOT", file: rel, message: `Link escapes wiki root: ${rawTarget}` });
        continue;
      }
      const targetRel = toPosix(relative(rootReal, targetAbs));
      if (!existsSync(targetAbs)) {
        const isDeferredPending =
          (opts.phase === "wave" || opts.phase === "plan") && pendingPaths.has(targetRel);
        if (!isDeferredPending) {
          errors.push({ code: "BROKEN_LINK", file: rel, message: `Broken relative link: ${rawTarget} -> ${targetRel}` });
        }
        continue;
      }
      if (hashPart) {
        const anchors = getAnchors(targetAbs);
        if (!anchors.has(hashPart)) {
          errors.push({ code: "BROKEN_ANCHOR", file: rel, message: `Broken anchor "#${hashPart}" in ${targetRel}` });
        }
      }
    }
  }

  if (opts.generate && errors.length === 0) {
    writeGeneratedArtifacts(rootReal, manifest, crossLinkRows, collected);
  }

  return { errors, warnings, stats };
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`ERROR: ${err.message}\n`);
    process.exit(2);
  }

  if (opts.help) {
    process.stdout.write(
      "Usage: verify-wiki.mjs --root <dir> --phase <bootstrap|plan|wave|final> [--wave <id>] [--inputs <a,b>] [--generate] [--dependents <id>] [--format text|json]\n",
    );
    process.exit(0);
  }

  const errors = [];
  const warnings = [];
  let stats = { dossiers_checked: 0, links_checked: 0, unverified_claims: 0 };

  if (!opts.root) {
    errors.push({ code: "MISSING_ROOT", file: null, message: "--root is required" });
  }
  const rootReal = opts.root ? canonicalRealpath(opts.root) : null;
  if (rootReal && !existsSync(rootReal)) {
    errors.push({ code: "ROOT_NOT_FOUND", file: rootReal, message: "Target wiki root does not exist" });
  }

  if (opts.dependents && rootReal && existsSync(rootReal)) {
    const dep = findDependents(rootReal, opts.dependents);
    const ok = dep.errors.length === 0;
    const payload = { ok, target: opts.dependents, dependents: dep.dependents, errors: dep.errors };
    if (opts.format === "json") {
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      for (const f of dep.dependents) process.stdout.write(`${f}\n`);
    }
    process.exit(ok ? 0 : 1);
  }

  if (!VALID_PHASES.has(opts.phase)) {
    errors.push({ code: "INVALID_PHASE", file: null, message: `Invalid --phase: ${opts.phase}` });
  }

  if (rootReal && opts.inputs.length > 0) {
    for (const inp of opts.inputs) {
      const inpReal = canonicalRealpath(inp);
      if (pathsOverlap(rootReal, inpReal)) {
        errors.push({
          code: "PATH_OVERLAP",
          file: inpReal,
          message: `Input path overlaps target root (${rootReal} <-> ${inpReal})`,
        });
      }
    }
  }

  if (rootReal && existsSync(rootReal) && errors.length === 0) {
    const res = validateWiki(rootReal, opts);
    errors.push(...res.errors);
    warnings.push(...res.warnings);
    stats = res.stats;
  }

  const report = {
    ok: errors.length === 0,
    phase: opts.phase,
    root: rootReal,
    stats,
    errors,
    warnings,
  };

  if (opts.format === "json") {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(
      `verify-wiki (${opts.phase}): ${report.ok ? "PASS" : "FAIL"} (${errors.length} errors, ${warnings.length} warnings, ${stats.dossiers_checked} dossiers, ${stats.links_checked} links)\n`,
    );
    for (const e of errors) process.stdout.write(`  [ERROR ${e.code}] ${e.file ?? ""}: ${e.message}\n`);
  }
  process.exit(report.ok ? 0 : 1);
}

main();

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const validatorPath = join(here, "verify-wiki.mjs");

function runValidator(args) {
  const res = spawnSync(process.execPath, [validatorPath, ...args], {
    encoding: "utf8",
  });
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    json: (() => {
      try {
        return JSON.parse(res.stdout);
      } catch {
        return null;
      }
    })(),
  };
}

function makeTempDir(prefix = "wiki-verify-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeJson(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function writeText(filePath, text) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, text, "utf8");
}

function seedBootstrap(root, overrides = {}) {
  writeJson(join(root, "_meta/RUN.json"), {
    protocol_version: "4.0",
    run_id: "arm-a",
    mode: "build",
    scope: ["00"],
    model_id: "test-model",
    created_at: "2026-12-05",
    ...overrides.run,
  });
  writeJson(join(root, "_meta/RETRIEVAL-CAPABILITIES.json"), {
    probed_at: "2026-12-05",
    worker_canary_passed: true,
    routing_order: ["web_search", "fetch"],
    ...overrides.caps,
  });
  writeJson(
    join(root, "_meta/MANIFEST.json"),
    overrides.manifest ?? {
      protocol_version: "4.0",
      dossiers: [],
    },
  );
  writeText(
    join(root, "_meta/CROSS-LINKS.tsv"),
    overrides.crossLinks ?? "concept\towner_id\towner_path\tanchor\tnotes\n",
  );
  writeText(
    join(root, "_meta/SOURCE-ATLAS.tsv"),
    overrides.atlas ?? "source_id\ttier\ttype\tvolumes\turl_or_id\taccess\troute\tlast_verified\tnotes\n",
  );
  writeText(join(root, "_meta/LOG.md"), "# Run Log\n\n## [2026-12-05] bootstrap | init\n");
}

describe("Seam 1: path isolation, overlap rejection, and bootstrap", () => {
  it("passes --phase bootstrap on a clean initialized wiki root", () => {
    const dir = makeTempDir();
    try {
      const root = join(dir, "engineering-wiki-arm-a");
      seedBootstrap(root);
      const res = runValidator(["--root", root, "--phase", "bootstrap", "--format", "json"]);
      assert.equal(res.status, 0, res.stderr || res.stdout);
      assert.equal(res.json?.ok, true);
      assert.equal(res.json?.errors.length, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed when --root is equal to, ancestor of, descendant of, or symlink alias of --inputs", () => {
    const dir = makeTempDir();
    try {
      const parent = join(dir, "engineering-wiki");
      const armA = join(parent, "engineering-wiki-a");
      const armB = join(parent, "engineering-wiki-b");
      const canonical = join(parent, "engineering-wiki-canonical");
      seedBootstrap(parent);
      seedBootstrap(armA);
      seedBootstrap(armB);
      seedBootstrap(canonical);

      // Ancestor (parent contains inputs)
      const anc = runValidator([
        "--root", parent,
        "--inputs", `${armA},${armB}`,
        "--phase", "bootstrap",
        "--format", "json",
      ]);
      assert.equal(anc.status, 1);
      assert.ok(anc.json?.errors.some((e) => e.code === "PATH_OVERLAP"));

      // Equal
      const eq = runValidator([
        "--root", armA,
        "--inputs", armA,
        "--phase", "bootstrap",
        "--format", "json",
      ]);
      assert.equal(eq.status, 1);
      assert.ok(eq.json?.errors.some((e) => e.code === "PATH_OVERLAP"));

      // Symlink alias (junction on Windows avoids admin-privilege EPERM)
      const alias = join(dir, "canonical-alias");
      symlinkSync(armA, alias, process.platform === "win32" ? "junction" : "dir");
      const sym = runValidator([
        "--root", alias,
        "--inputs", armA,
        "--phase", "bootstrap",
        "--format", "json",
      ]);
      assert.equal(sym.status, 1);
      assert.ok(sym.json?.errors.some((e) => e.code === "PATH_OVERLAP"));

      // Disjoint sibling passes
      const ok = runValidator([
        "--root", canonical,
        "--inputs", `${armA},${armB}`,
        "--phase", "bootstrap",
        "--format", "json",
      ]);
      assert.equal(ok.status, 0, ok.stderr || ok.stdout);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function sampleDossier({
  id = "00-01",
  status = "verified",
  extraLink = "[Vol 01](../01-math/01-logic.md#foundations)",
  body = "Popper proposed falsification [S1].",
  bib = "1. `[S1]` Popper (1959) — *The Logic of Scientific Discovery*. Provenance: `[Canonical Monograph]` | Depth: `[Full-Text]`",
} = {}) {
  return `# Philosophy of Science

- **Dossier ID:** \`${id}\`
- **Volume:** [Volume 00](./README.md)
- **Status:** \`${status}\`
- **Last Verified:** \`2026-12-05\`
- **Evidence Pack:** [\`_meta/evidence/${id}.md\`](../_meta/evidence/${id}.md)
- **Exclusive Ownership:** Philosophy of science
- **Deferred / Cross-Linked Topics:** ${extraLink}

---

## 1. Core Mental Model & Governing Invariants
${body}

## 2. Foundational Principles, Formal Models & Authoritative Standards
Falsifiability [S1].

## 3. Empirical Evidence Base & Landmark Literature
N/A — philosophical foundations.

## 4. Engineering Trade-Offs, Thresholds & Decision Matrix
| Option | Optimal Regime | Costs | Verification | Ref |
| --- | --- | --- | --- | --- |
| Falsification | Hypothesis testing | Requires operational tests | Failing test | [S1] |

## 5. Canonical Failure Modes, Anti-Patterns & Debunked Folklore
Confirmation bias [S1].

## 6. Verification, Measurement & Falsification Methods
Explicit refutation tests [S1].

## 7. Contested Debates, Open Problems & [Unverified] Gaps
- No unresolved gaps.

## 8. Skill-Extraction Blueprint
| Candidate Skill Slug | Atomic Trigger | Core Invariants | Observable RED Failure | RED Status | Backing [S#] | Verification Gate | Non-Goal |
| --- | --- | --- | --- | --- | --- | --- | --- |
| hypothesis-falsification | Evaluating engineering claims | Require refutable predictions | Agent treats correlation as law | hypothesized | [S1] | Explicit counter-example check | Not statistical testing |

## 9. Primary Source Bibliography
${bib}
`;
}

function sampleEvidence(id = "00-01") {
  return `# Evidence Pack: ${id}

### [S1] Popper 1959 — The Logic of Scientific Discovery
- **Identifier / URL:** https://example.org/popper-1959
- **Provenance:** \`[Canonical Monograph]\` | **Inspection Depth:** \`[Full-Text]\`
- **Locator:** Ch. 1, Sec. 6
- **Verbatim Quote:** "It must be possible for an empirical scientific system to be refuted by experience."
- **Grounded Extracts:**
  - Falsifiability demarcates empirical statements from unfalsifiable claims.
`;
}

describe("Seam 2: state machine, header parity, orphans, and phase-aware deferred links", () => {
  it("allows deferred links to pending manifest targets during --phase wave, but fails them in --phase final", () => {
    const dir = makeTempDir();
    try {
      const root = join(dir, "wiki-a");
      seedBootstrap(root, {
        manifest: {
          protocol_version: "4.0",
          dossiers: [
            {
              id: "00-01",
              volume: "00",
              path: "00-epistemology/01-philosophy.md",
              evidence_path: "_meta/evidence/00-01.md",
              status: "verified",
              repair_count: 0,
              last_verified: "2026-12-05",
            },
            {
              id: "01-01",
              volume: "01",
              path: "01-math/01-logic.md",
              evidence_path: "_meta/evidence/01-01.md",
              status: "pending",
              repair_count: 0,
              last_verified: null,
            },
          ],
        },
      });
      writeText(join(root, "00-epistemology/README.md"), "# Volume 00\n\n- [00-01](./01-philosophy.md)\n");
      writeText(join(root, "00-epistemology/01-philosophy.md"), sampleDossier());
      writeText(join(root, "_meta/evidence/00-01.md"), sampleEvidence("00-01"));

      const wave = runValidator(["--root", root, "--phase", "wave", "--format", "json"]);
      assert.equal(wave.status, 0, wave.stderr || wave.stdout);

      const fin = runValidator(["--root", root, "--phase", "final", "--format", "json"]);
      assert.equal(fin.status, 1);
      assert.ok(fin.json?.errors.some((e) => e.code === "NON_TERMINAL_STATUS"));
      assert.ok(fin.json?.errors.some((e) => e.code === "BROKEN_LINK"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects illegal status enums, header status mismatch, missing evidence pack, broken anchor, and orphan markdown files", () => {
    const dir = makeTempDir();
    try {
      const root = join(dir, "wiki-b");
      seedBootstrap(root, {
        manifest: {
          protocol_version: "4.0",
          dossiers: [
            {
              id: "00-01",
              volume: "00",
              path: "00-epistemology/01-philosophy.md",
              evidence_path: "_meta/evidence/00-01.md",
              status: "scouting",
              repair_count: 0,
              last_verified: "2026-12-05",
            },
          ],
        },
      });
      writeText(join(root, "00-epistemology/README.md"), "# Volume 00\n");
      writeText(
        join(root, "00-epistemology/01-philosophy.md"),
        sampleDossier({ status: "verified", extraLink: "[Missing Anchor](./README.md#does-not-exist)" }),
      );
      writeText(join(root, "00-epistemology/99-orphan.md"), "# Orphan\n");

      const res = runValidator(["--root", root, "--phase", "wave", "--format", "json"]);
      assert.equal(res.status, 1);
      const codes = new Set(res.json?.errors.map((e) => e.code));
      assert.ok(codes.has("INVALID_STATUS"), `expected INVALID_STATUS in ${[...codes]}`);
      assert.ok(codes.has("HEADER_STATUS_MISMATCH"), `expected HEADER_STATUS_MISMATCH in ${[...codes]}`);
      assert.ok(codes.has("MISSING_EVIDENCE_PACK"), `expected MISSING_EVIDENCE_PACK in ${[...codes]}`);
      assert.ok(codes.has("BROKEN_ANCHOR"), `expected BROKEN_ANCHOR in ${[...codes]}`);
      assert.ok(codes.has("ORPHAN_FILE"), `expected ORPHAN_FILE in ${[...codes]}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Seam 3: citation parity, verbatim quote/locator, normalized concepts, and false-positive safety", () => {
  it("catches dangling [S#], missing bibliography/evidence parity, missing verbatim quote on Full-Text card, duplicate normalized concepts, and bare TODOs", () => {
    const dir = makeTempDir();
    try {
      const root = join(dir, "wiki-c");
      seedBootstrap(root, {
        manifest: {
          protocol_version: "4.0",
          dossiers: [
            {
              id: "00-01",
              volume: "00",
              path: "00-epistemology/01-philosophy.md",
              evidence_path: "_meta/evidence/00-01.md",
              status: "verified",
              repair_count: 0,
              last_verified: "2026-12-05",
            },
          ],
        },
        crossLinks:
          "concept\towner_id\towner_path\tanchor\tnotes\n" +
          "CAP Theorem\t08-01\t08-dist/01.md\tcap\tfirst\n" +
          "cap-theorem!\t08-02\t08-dist/02.md\tcap\tduplicate normalized\n",
      });
      writeText(join(root, "00-epistemology/README.md"), "# Volume 00\n");
      writeText(
        join(root, "00-epistemology/01-philosophy.md"),
        sampleDossier({
          extraLink: "[Vol 00](./README.md)",
          body: "Claim with valid [S1] and dangling [S3]. Also a bare TODO left in prose.",
          bib:
            "1. `[S1]` Popper (1959).\n" +
            "2. `[S2]` Missing from evidence pack.",
        }),
      );
      writeText(
        join(root, "_meta/evidence/00-01.md"),
        `# Evidence Pack: 00-01

### [S1] Popper 1959 — Logic
- **Identifier / URL:** https://example.org/popper
- **Provenance:** \`[Canonical Monograph]\` | **Inspection Depth:** \`[Full-Text]\`
- **Grounded Extracts:**
  - Missing Verbatim Quote and Locator lines on a Full-Text card!
`,
      );

      const res = runValidator(["--root", root, "--phase", "wave", "--format", "json"]);
      assert.equal(res.status, 1);
      const codes = new Set(res.json?.errors.map((e) => e.code));
      assert.ok(codes.has("DANGLING_CITATION"), `expected DANGLING_CITATION in ${[...codes]}`);
      assert.ok(codes.has("MISSING_EVIDENCE_CARD"), `expected MISSING_EVIDENCE_CARD in ${[...codes]}`);
      assert.ok(codes.has("MISSING_QUOTE_OR_LOCATOR"), `expected MISSING_QUOTE_OR_LOCATOR in ${[...codes]}`);
      assert.ok(codes.has("DUPLICATE_CONCEPT"), `expected DUPLICATE_CONCEPT in ${[...codes]}`);
      assert.ok(codes.has("PLACEHOLDER_TEXT"), `expected PLACEHOLDER_TEXT in ${[...codes]}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does NOT false-positive on TODO inside inline code or fenced blocks, nor on the Section 7 [Unverified] heading", () => {
    const dir = makeTempDir();
    try {
      const root = join(dir, "wiki-d");
      seedBootstrap(root, {
        manifest: {
          protocol_version: "4.0",
          dossiers: [
            {
              id: "00-01",
              volume: "00",
              path: "00-epistemology/01-philosophy.md",
              evidence_path: "_meta/evidence/00-01.md",
              status: "verified",
              repair_count: 0,
              last_verified: "2026-12-05",
            },
          ],
        },
      });
      writeText(join(root, "00-epistemology/README.md"), "# Volume 00\n");
      writeText(
        join(root, "00-epistemology/01-philosophy.md"),
        sampleDossier({
          extraLink: "[Vol 00](./README.md)",
          body: 'Linters detect `TODO` and `"FIXME"` markers [S1].\n\n```js\n// TBD: sample comment in fenced code\n```\n',
        }),
      );
      writeText(join(root, "_meta/evidence/00-01.md"), sampleEvidence("00-01"));

      const res = runValidator(["--root", root, "--phase", "final", "--format", "json"]);
      assert.equal(res.status, 0, res.stderr || res.stdout);
      assert.equal(res.json?.stats?.unverified_claims, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Seam 4: deterministic --generate artifacts and --dependents lookup", () => {
  it("generates GAPS.md, CONCEPTS.md, BIBLIOGRAPHY.md, and _meta/SKILLS.tsv deterministically and resolves inbound dependents", () => {
    const dir = makeTempDir();
    try {
      const root = join(dir, "wiki-gen");
      seedBootstrap(root, {
        manifest: {
          protocol_version: "4.0",
          dossiers: [
            {
              id: "00-01",
              volume: "00",
              path: "00-epistemology/01-philosophy.md",
              evidence_path: "_meta/evidence/00-01.md",
              status: "verified",
              repair_count: 0,
              last_verified: "2026-12-05",
            },
            {
              id: "08-01",
              volume: "08",
              path: "08-distributed/01-cap.md",
              evidence_path: "_meta/evidence/08-01.md",
              status: "verified",
              repair_count: 0,
              last_verified: "2026-12-05",
            },
            {
              id: "09-01",
              volume: "09",
              path: "09-sre/01-overload.md",
              evidence_path: "_meta/evidence/09-01.md",
              status: "blocked",
              repair_count: 2,
              blocked_reason: "paywalled primary spec",
              last_verified: null,
            },
          ],
        },
        crossLinks:
          "concept\towner_id\towner_path\tanchor\tnotes\n" +
          "Falsification\t00-01\t00-epistemology/01-philosophy.md\t1-core-mental-model-governing-invariants\tPopper\n" +
          "CAP Theorem\t08-01\t08-distributed/01-cap.md\t1-core-mental-model-governing-invariants\tGilbert-Lynch\n",
      });
      writeText(join(root, "00-epistemology/README.md"), "# Volume 00\n");
      writeText(join(root, "08-distributed/README.md"), "# Volume 08\n");
      writeText(
        join(root, "00-epistemology/01-philosophy.md"),
        sampleDossier({
          id: "00-01",
          extraLink: "[CAP](../08-distributed/01-cap.md)",
          body: "Popper proposed falsification [S1]. Unconfirmed rumor [Unverified].",
        }),
      );
      writeText(join(root, "_meta/evidence/00-01.md"), sampleEvidence("00-01"));
      writeText(
        join(root, "08-distributed/01-cap.md"),
        sampleDossier({
          id: "08-01",
          extraLink: "[Vol 08](./README.md)",
          body: "CAP formal proof [S1].",
        }),
      );
      writeText(join(root, "_meta/evidence/08-01.md"), sampleEvidence("08-01"));

      const gen = runValidator(["--root", root, "--phase", "final", "--generate", "--format", "json"]);
      assert.equal(gen.status, 0, gen.stderr || gen.stdout);

      const gaps = readFileSync(join(root, "_meta/GAPS.md"), "utf8");
      const concepts = readFileSync(join(root, "CONCEPTS.md"), "utf8");
      const bib = readFileSync(join(root, "BIBLIOGRAPHY.md"), "utf8");
      const skills = readFileSync(join(root, "_meta/SKILLS.tsv"), "utf8");

      assert.match(gaps, /00-01.*Unverified rumor|00-01.*Unconfirmed rumor/i);
      assert.match(gaps, /09-01.*paywalled primary spec/);
      assert.match(concepts, /CAP Theorem.*08-distributed\/01-cap\.md/);
      assert.match(concepts, /Falsification.*00-epistemology\/01-philosophy\.md/);
      assert.match(bib, /\[00-01:S1\].*Popper 1959/);
      assert.match(bib, /\[08-01:S1\].*Popper 1959/);
      assert.match(skills, /00-01\thypothesis-falsification/);

      const deps = runValidator(["--root", root, "--dependents", "08-01", "--format", "json"]);
      assert.equal(deps.status, 0, deps.stderr || deps.stdout);
      assert.deepEqual(deps.json?.dependents, ["00-epistemology/01-philosophy.md"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});




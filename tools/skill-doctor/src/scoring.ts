import type { AreaScore, Diagnostic, DoctorMode, RuleArea } from "./types.ts";

const ALL_AREAS: readonly RuleArea[] = [
  "spec",
  "portability",
  "structure",
  "catalog",
  "scripts",
  "security",
];

export interface ScoreOptions {
  readonly mode?: DoctorMode;
  readonly skillCount?: number;
}

function computeCatalogScaledScore(rawPenalty: number, skillCount: number): number {
  if (rawPenalty <= 0) return 100;
  const n = Math.max(1, skillCount);
  const scale = 100 + 10 * (n - 1);
  return Math.max(0, Math.min(99, Math.round(100 * Math.exp(-rawPenalty / scale))));
}

function computeBandScore(
  errors: number,
  warnings: number,
  infos: number,
  options?: ScoreOptions,
): number {
  const penalty = errors * 15 + warnings * 4 + Math.min(infos, 10) * 0.5;
  if (options?.mode === "catalog") {
    return computeCatalogScaledScore(penalty, options.skillCount ?? 1);
  }
  return Math.max(0, Math.round(100 - penalty));
}

export function computeScores(
  diagnostics: readonly Diagnostic[],
  options?: ScoreOptions,
): {
  readonly score: number;
  readonly areaScores: readonly AreaScore[];
} {
  const counts = new Map<RuleArea, { errors: number; warnings: number; infos: number }>();
  for (const area of ALL_AREAS) {
    counts.set(area, { errors: 0, warnings: 0, infos: 0 });
  }

  let heavyErrors = 0;
  let standardErrors = 0;
  let totalWarnings = 0;
  let totalInfos = 0;

  for (const d of diagnostics) {
    const bucket = counts.get(d.area);
    if (!bucket) continue;
    if (d.severity === "error") {
      bucket.errors += 1;
      if (d.area === "security" || d.area === "spec") {
        heavyErrors += 1;
      } else {
        standardErrors += 1;
      }
    } else if (d.severity === "warning") {
      bucket.warnings += 1;
      totalWarnings += 1;
    } else {
      bucket.infos += 1;
      totalInfos += 1;
    }
  }

  const areaScores: AreaScore[] = ALL_AREAS.map((area) => {
    const bucket = counts.get(area) ?? { errors: 0, warnings: 0, infos: 0 };
    return {
      area,
      score: computeBandScore(bucket.errors, bucket.warnings, bucket.infos, options),
      errors: bucket.errors,
      warnings: bucket.warnings,
      infos: bucket.infos,
    };
  });

  // Overall score weights security & spec errors slightly heavier (15 vs 12) while staying 0..100 transparent.
  // In --mode catalog, normalize penalties smoothly against catalog size so large installed rosters show a real gradient.
  const overallPenalty =
    heavyErrors * 15 + standardErrors * 12 + totalWarnings * 3 + Math.min(totalInfos, 10) * 0.5;
  const score =
    options?.mode === "catalog"
      ? computeCatalogScaledScore(overallPenalty, options.skillCount ?? 1)
      : Math.max(0, Math.round(100 - overallPenalty));

  return { score, areaScores };
}

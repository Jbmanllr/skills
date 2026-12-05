import type { AreaScore, Diagnostic, RuleArea } from "./types.ts";

const ALL_AREAS: readonly RuleArea[] = [
  "spec",
  "portability",
  "structure",
  "catalog",
  "scripts",
  "security",
];

function computeBandScore(errors: number, warnings: number, infos: number): number {
  const penalty = errors * 15 + warnings * 4 + Math.min(infos, 10) * 0.5;
  return Math.max(0, Math.round(100 - penalty));
}

export function computeScores(diagnostics: readonly Diagnostic[]): {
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
      score: computeBandScore(bucket.errors, bucket.warnings, bucket.infos),
      errors: bucket.errors,
      warnings: bucket.warnings,
      infos: bucket.infos,
    };
  });

  // Overall score weights security & spec errors slightly heavier (15 vs 12) while staying 0..100 transparent.
  const overallPenalty =
    heavyErrors * 15 + standardErrors * 12 + totalWarnings * 3 + Math.min(totalInfos, 10) * 0.5;
  const score = Math.max(0, Math.round(100 - overallPenalty));

  return { score, areaScores };
}

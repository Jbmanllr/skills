import type { DoctorResult } from "../types.ts";

export function formatJsonReport(result: DoctorResult): string {
  return JSON.stringify(result, null, 2) + "\n";
}

export interface ScoreInput {
  critical: number;
  high: number;
  medium: number;
  low: number;
}

export interface HeuristicScore {
  label: string;
  score: number;
  deductions: { severity: string; count: number; points: number; cap: number }[];
  disclaimer: string;
}

export const SCORE_DISCLAIMER =
  "Heuristic issue load for this crawl only. It is not a search engine ranking, visibility, index coverage, or quality score. A higher number means fewer weighted rule hits in the fetched set, nothing more.";

export function heuristicScore(input: ScoreInput): HeuristicScore {
  const deductions = [
    { severity: "critical", count: input.critical, points: Math.min(40, input.critical * 12), cap: 40 },
    { severity: "high", count: input.high, points: Math.min(30, input.high * 6), cap: 30 },
    { severity: "medium", count: input.medium, points: Math.min(15, input.medium * 3), cap: 15 },
    { severity: "low", count: input.low, points: Math.min(8, input.low * 1), cap: 8 },
  ];
  const spent = deductions.reduce((sum, item) => sum + item.points, 0);
  return {
    label: "Heuristic issue load",
    score: Math.max(0, 100 - spent),
    deductions,
    disclaimer: SCORE_DISCLAIMER,
  };
}

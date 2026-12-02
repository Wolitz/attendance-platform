// Engagement: weekly streaks and visit milestones. Pure functions over local dates ("YYYY-MM-DD"),
// so the server and the phone agree.
export type Gamification = { streaks: boolean; milestones: number[] };
export const DEFAULT_GAMIFICATION: Gamification = { streaks: true, milestones: [1, 5, 10, 25, 50, 100] };

/** Monday of the week that contains the date, as "YYYY-MM-DD". */
export function weekOf(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
const prevWeek = (monday: string) => { const d = new Date(`${monday}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 7); return d.toISOString().slice(0, 10); };

/**
 * Weeks in a row with at least one visit. The current streak still counts if the last visit was last week
 * (this week is not over yet); it is broken once a whole week passed without a visit.
 */
export function streaks(visitDates: string[], today: string): { current: number; best: number } {
  const weeks = new Set(visitDates.map(weekOf));
  if (!weeks.size) return { current: 0, best: 0 };
  const sorted = [...weeks].sort();
  let best = 1, run = 1;
  for (let i = 1; i < sorted.length; i++) { run = prevWeek(sorted[i]) === sorted[i - 1] ? run + 1 : 1; best = Math.max(best, run); }
  let w = weekOf(today);
  if (!weeks.has(w)) w = prevWeek(w);
  let current = 0;
  while (weeks.has(w)) { current++; w = prevWeek(w); }
  return { current, best: Math.max(best, current) };
}

/** Milestones reached and the next one, for a number of visits. */
export function milestones(visits: number, steps: number[]) {
  const list = [...new Set(steps.filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  return { reached: list.filter((n) => visits >= n), next: list.find((n) => visits < n) ?? null, all: list };
}
export const validGamification = (g: Gamification): string | null =>
  g.milestones.length > 12 || g.milestones.some((n) => !Number.isInteger(n) || n < 1 || n > 100_000) ? 'Milestones are whole numbers from 1 to 100000, at most 12 of them.' : null;

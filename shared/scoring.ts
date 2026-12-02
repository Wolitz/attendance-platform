import { HOUR } from './time.ts';

/** points[i] = points for i+1 completed hours; the last entry is "and more". */
export type Scale = { points: number[]; dailyCap: number };

// Default table: 1h=50 … 9h=250, 10h+=300.
export const DEFAULT_SCALE: Scale = {
  points: [50, 60, 80, 100, 120, 150, 180, 210, 250, 300],
  dailyCap: 300,
};

/** Only completed hours count; under one hour earns nothing. */
export function pointsFor(durationMs: number, scale: Scale): number {
  if (!Number.isFinite(durationMs) || durationMs < HOUR) return 0;
  const hours = Math.floor(durationMs / HOUR);
  const raw = scale.points[Math.min(hours, scale.points.length) - 1] ?? 0;
  return Math.min(raw, scale.dailyCap);
}

export function validScale(s: Scale): string | null {
  if (!Array.isArray(s.points) || s.points.length < 1 || s.points.length > 24) return 'The scale must have 1 to 24 steps.';
  for (const [i, v] of s.points.entries()) {
    if (!Number.isInteger(v) || v < 0 || v > 10_000) return 'Points must be whole numbers from 0 to 10000.';
    if (i > 0 && v < s.points[i - 1]) return 'More hours must not earn fewer points.';
  }
  if (!Number.isInteger(s.dailyCap) || s.dailyCap < 1 || s.dailyCap > 10_000) return 'The daily maximum is not valid.';
  return null;
}

export type Tier = { name: string; from: number };
export const DEFAULT_TIERS: Tier[] = [
  { name: 'Bronze', from: 0 },
  { name: 'Silver', from: 600 },
  { name: 'Gold', from: 2400 },
  { name: 'Platinum', from: 6000 },
];
export function tierOf(points: number, tiers: Tier[]) {
  let i = 0;
  for (let k = 0; k < tiers.length; k++) if (points >= tiers[k].from) i = k;
  const next = tiers[i + 1] ?? null;
  return { current: tiers[i], next, missing: next ? next.from - points : 0 };
}

// Terminology presets. Instead of keeping one catalog per wording, a preset is a small transformation:
// English words do not change form, so "session" → "workshop" is a safe substitution there.
// Serbian words do change form, so substitutions list every case form explicitly.
// The Serbian catalog (sr.json) is written in the words of the first customer (constellation workshops); "generic" softens the niche ones.

const KONSTELATOR: [RegExp, string][] = [
  [/konstelatorom/g, 'voditeljem'], [/Konstelatorom/g, 'Voditeljem'],
  [/konstelatorima/g, 'voditeljima'], [/Konstelatorima/g, 'Voditeljima'],
  [/konstelatora/g, 'voditelja'], [/Konstelatora/g, 'Voditelja'],
  [/konstelatoru/g, 'voditelju'], [/Konstelatoru/g, 'Voditelju'],
  [/konstelatori/g, 'voditelji'], [/Konstelatori/g, 'Voditelji'],
  [/konstelator/g, 'voditelj'], [/Konstelator/g, 'Voditelj'],
  // "Licenca" (the original word for a staff right) → "uloga" (role); both feminine, so adjectives still agree.
  [/licencom/g, 'ulogom'], [/licencu/g, 'ulogu'], [/licence/g, 'uloge'], [/licenca/g, 'uloga'],
  [/Licencom/g, 'Ulogom'], [/Licencu/g, 'Ulogu'], [/Licence/g, 'Uloge'], [/Licenca/g, 'Uloga'],
];
const swap = (pairs: [RegExp, string][]) => (s: string) => pairs.reduce((x, [r, v]) => x.replace(r, v), s);
/** Serbian with "voditelj" (facilitator) instead of "konstelator" (constellation facilitator). */
export const genericSr = swap(KONSTELATOR);
const WORKSHOP: [RegExp, string][] = [[/\bsessions\b/g, 'workshops'], [/\bSessions\b/g, 'Workshops'], [/\bsession\b/g, 'workshop'], [/\bSession\b/g, 'Workshop']];
const workshopEn = (key: string) => (/\bsessions?\b/i.test(key) ? swap(WORKSHOP)(key) : undefined);

export type Preset = {
  /** Shown in the admin panel. */
  label: string;
  /** English text for a key, if this preset words it differently. */
  en?: (key: string) => string | undefined;
  /** Turns the Serbian catalog text into this preset's wording. */
  sr?: (text: string) => string;
};
export const PRESETS: Record<string, Preset> = {
  generic: { label: 'Sessions and facilitators (radionice i voditelji)', sr: genericSr },
  workshop: { label: 'Workshops and facilitators (radionice i voditelji)', en: workshopEn, sr: genericSr },
  constellation: { label: 'Constellation workshops: constellators, personal work (radionice, konstelatori, Lični rad)', en: workshopEn },
};

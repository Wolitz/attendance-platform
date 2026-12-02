export type Country = { code: string; name: string; dial: string };
export const COUNTRIES: Country[] = [
  { code: 'RS', name: 'Srbija', dial: '+381' },
  { code: 'HR', name: 'Hrvatska', dial: '+385' },
  { code: 'SI', name: 'Slovenija', dial: '+386' },
  { code: 'BA', name: 'Bosna i Hercegovina', dial: '+387' },
  { code: 'ME', name: 'Crna Gora', dial: '+382' },
  { code: 'MK', name: 'Severna Makedonija', dial: '+389' },
  { code: 'AT', name: 'Austrija', dial: '+43' },
  { code: 'DE', name: 'Nemačka', dial: '+49' },
  { code: 'CH', name: 'Švajcarska', dial: '+41' },
  { code: 'IT', name: 'Italija', dial: '+39' },
  { code: 'HU', name: 'Mađarska', dial: '+36' },
];
export const SOURCES = ['Instagram', 'Preporuka', 'Facebook/Web', 'Drugo'] as const;
export type Source = (typeof SOURCES)[number];
export const countryByDial = (dial: string) => COUNTRIES.find((c) => c.dial === dial);
/** Longest dial code first, so +38x prefixes resolve correctly. */
export const countryOfPhone = (phone: string) =>
  [...COUNTRIES].sort((a, b) => b.dial.length - a.dial.length).find((c) => phone.startsWith(c.dial));
export function normalizePhone(dial: string, local: string): string | null {
  const digits = local.replace(/[^\d]/g, '').replace(/^0+/, '');
  const full = dial + digits;
  return /^\+\d{8,15}$/.test(full) ? full : null;
}

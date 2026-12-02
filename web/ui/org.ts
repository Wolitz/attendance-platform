// Applies the organization to this device: time zone, language, colour, logo and the browser tab icon.
import { setLocaleProvider, setZoneProvider } from '../../shared/time.ts';
import { INTL } from '../../shared/i18n/index.ts';
import type { OrgPublic } from '../../shared/types.ts';
import { learnOrgLanguage, t } from './i18n.ts';

let applied = '';
let logo: string | null = null;
/** The address of the organization's logo, or null for the built-in mark. */
export const orgLogo = () => logo;
export function applyOrg(org: OrgPublic | undefined) {
  if (!org) return;
  const key = JSON.stringify(org);
  if (key === applied) return;
  applied = key;
  setZoneProvider(() => org.timezone);
  // Dates are written in the interface language; the organization only decides the zone.
  setLocaleProvider(() => INTL[t.locale] ?? 'en-GB');
  learnOrgLanguage({ locale: org.locale, preset: org.preset ?? 'generic', terms: org.terms ?? {} });
  if (typeof document === 'undefined') return;
  if (org.color) document.documentElement.style.setProperty('--accent', org.color);
  logo = org.logo ? `/api/org/logo?v=${org.logo}` : null;
  const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (icon && logo) { icon.href = logo; icon.type = ''; }
  if (org.name) document.title = org.name;
}

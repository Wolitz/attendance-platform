// The language menu: the same on the sign-in screen, the profile and the admin panel.
import { type Locale, LOCALE_NAMES, LOCALES } from '../../shared/i18n/index.ts';
import { chooseLocale, tr } from './i18n.ts';

export function LanguagePicker({ className = '' }: { className?: string }) {
  return (
    <select className={`lang ${className}`} aria-label={tr('Language')} value={tr.locale} onChange={(e) => chooseLocale(e.target.value as Locale)}>
      {LOCALES.map((l) => <option key={l} value={l} lang={l}>{LOCALE_NAMES[l]}</option>)}
    </select>
  );
}

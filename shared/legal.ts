// Default legal texts (DRAFTS: have a lawyer approve them before launch). Organizations replace them in
// Administration → Organization. English source; translations live in the catalogs like any other text.
export type LegalKind = 'gdpr' | 'waiver';
export type LegalDoc = { version: string; title: string; items: string[]; enabled: boolean };
export type LegalTexts = Record<LegalKind, LegalDoc>;

export const DEFAULT_LEGAL: LegalTexts = {
  gdpr: {
    // Same version as the texts the first version shipped with, so consents given there stay valid.
    version: '2026-11-1', enabled: true,
    title: 'Consent to data processing',
    items: [
      'We use your data (name, email, phone, city and attendance records) only to organize sessions, record attendance and points, and arrange assignments.',
      'Only authorized organizers and administrators see the data. We do not sell it or give it to third parties for marketing.',
      'Assignment topics are stored encrypted and are seen only by the organizer of the session where the assignment is planned and by administrators.',
      'You can download your data or delete your account at any time in your profile settings.',
    ],
  },
  waiver: {
    version: '2026-11-1', enabled: true,
    title: 'Statement of participation at my own responsibility',
    items: [
      'I take part voluntarily and at my own responsibility.',
      'I understand that an assignment is not a substitute for medical, psychiatric or psychotherapeutic treatment, and I will not stop prescribed therapy without agreement with my doctor.',
      'Before the assignment I will tell the organizer about health circumstances that may matter for my participation.',
      'I understand that I can stop at any time.',
      'I will respect the privacy of other participants and will not record or retell their assignments.',
    ],
  },
};
// Kept for code that only needs the default versions.
export const GDPR_VERSION = DEFAULT_LEGAL.gdpr.version;
export const WAIVER_VERSION = DEFAULT_LEGAL.waiver.version;

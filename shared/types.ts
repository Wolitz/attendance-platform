import type { Scale, Tier } from './scoring.ts';
import type { Verifier } from './code.ts';

/** A question the organization adds to the participant profile. */
export type CustomField = { id: string; label: string; type: 'text' | 'select' | 'checkbox'; options?: string[]; required: boolean; ask: 'signup' | 'profile' };
export type OrgSettings = {
  name: string; timezone: string; locale: import('./i18n/index.ts').Locale; color: string;
  /** Terminology preset and per-key overrides (see docs/ARCHITECTURE.md, section 4). */
  preset: string; terms: Record<string, string>;
  /** One line under the name on the sign-in screen; empty = the default text. */
  tagline: string;
};
/** What every screen needs to know about the organization. */
export type OrgPublic = Pick<OrgSettings, 'name' | 'timezone' | 'locale' | 'color' | 'preset' | 'terms' | 'tagline'> & {
  /** Version of the uploaded logo (for the image address), or null for the built-in mark. */
  logo: string | null;
};

export type Workshop = {
  id: string; groupId: string | null; title: string; city: string; venue: string; address: string; note: string;
  startsAt: number; endsAt: number; constellatorId: string; constellator: string; status: 'published' | 'cancelled';
  /** The code changes every 30 seconds; a phone cannot check it offline, the server checks it at sync. */
  rotating: boolean;
  programId: string | null; program: string | null; programColor: string | null; seriesId: string | null;
};
export type Program = { id: string; name: string; description: string; color: string; archived: boolean };
/** What phones keep to work offline. `exit` is null when one code serves both. */
export type ActiveWorkshop = Workshop & { entry: Verifier; exit: Verifier | null };

export type Review = 'ok' | 'pending' | 'rejected';
export type Attendance = {
  id: string; workshopId: string | null; title: string; city: string; checkIn: number; checkOut: number | null;
  points: number; review: Review; claim: number | null; imported: boolean;
};
export type WorkStatus = 'waiting' | 'planned' | 'done' | 'cancelled';
export type Work = {
  id: string; ordinal: number; status: WorkStatus;
  workshopId: string | null; workshopTitle: string | null; workshopCity: string | null; date: number | null; topic: string | null;
};
export type Me = {
  id: string; firstName: string; lastName: string; email: string | null; phone: string | null; city: string | null;
  country: string | null; source: string | null; memberNo: string; onboarded: boolean; gdpr: boolean; waiver: boolean; gdprCurrent: boolean;
  custom: Record<string, string | boolean>;
};
export type Rules = {
  selfReportExit: boolean; offlineReview: boolean;
  dupWindowMin: number; earlyCheckInMin: number; lateCheckOutMin: number;
};
export const DEFAULT_RULES: Rules = {
  selfReportExit: true, offlineReview: false, dupWindowMin: 5, earlyCheckInMin: 120, lateCheckOutMin: 360,
};
/** A certificate of attended hours, as its holder and administrators see it in the app. */
export type Certificate = { id: string; code: string; title: string; program: string | null; from: string; to: string; minutes: number; sessions: number; issuedAt: number; revoked: boolean };

export type Snapshot = {
  serverNow: number; org: OrgPublic; me: Me; legal: import('./legal.ts').LegalTexts; fields: CustomField[]; totalPoints: number; visits: number;
  workshops: ActiveWorkshop[]; constellators: { id: string; name: string }[]; following: string[];
  attendance: Attendance[]; works: Work[]; certificates: Certificate[]; scale: Scale; tiers: Tier[];
  /** Weekly streaks and visit milestones; null when the organization switched them off. */
  engagement: { streak: { current: number; best: number } | null; milestones: { reached: number[]; next: number | null; all: number[] } | null };
  organizer: { name: string; kind: import('./roles.ts').StaffKind; elevatedUntil: number; hasPasskey: boolean; hasPassword: boolean; passkeyIds: string[] } | null;
  rules: Rules; pushKey: string | null; demo: boolean;
};

export type ClockStamp = {
  /** The phone's own clock when the person tapped the button. */
  deviceTime: number;
  /** serverClock − phoneClock measured at the last contact with the server; null if never. */
  offset: number | null;
  /** Monotonic per-device counter; exposes clocks turned back between two events. */
  seq: number;
  /** The phone noticed its clock is earlier than a time it has already seen. */
  back?: boolean;
};
type Base = { id: string } & ClockStamp;
export type SyncEvent =
  | (Base & { type: 'checkin' | 'checkout'; workshopId: string | null; code: string })
  | (Base & { type: 'claim'; workshopId: string; time: string })
  | (Base & { type: 'org_in' | 'org_out'; workshopId: string; personId: string })
  | (Base & { type: 'org_out_at'; workshopId: string; personId: string; time: string })
  | (Base & { type: 'walkin'; workshopId: string; personId: string; firstName: string; lastName: string; phone: string | null;
      email: string | null; city: string | null; gdprPaper: boolean; waiverPaper: boolean });

export type SyncStatus = 'accepted' | 'review' | 'duplicate' | 'rejected' | 'retry';
export type SyncResult = { id: string; status: SyncStatus; message: string };
export type SyncReply = { serverNow: number; results: SyncResult[] };

export type RosterPerson = { id: string; name: string; memberNo: string; blocked: boolean; waiver: boolean; gdpr: boolean };
export type LiveRow = {
  attendanceId: string; personId: string; name: string; memberNo: string; checkIn: number; checkOut: number | null;
  points: number; review: Review; reasons: string[]; claim: number | null; inMethod: string;
};
export type TodayWork = {
  id: string; personId: string; name: string; ordinal: number; topic: string | null; arrived: boolean; waiver: boolean; status: WorkStatus;
};
/** `rotateKey`: the secret behind a rotating code, so the organizer's phone can show it offline. */
export type OrgWorkshop = ActiveWorkshop & { code: string; exitCode: string | null; rotateKey: string | null; staff: string[] };
export type OrgSnapshot = {
  serverNow: number; licenseId: string; name: string; kind: import('./roles.ts').StaffKind; workshops: OrgWorkshop[]; programs?: { id: string; name: string; color: string }[]; roster: RosterPerson[]; rosterVersion: string;
  live: Record<string, { rows: LiveRow[]; works: TodayWork[] }>;
  constellators: { id: string; name: string }[]; team: { id: string; name: string }[]; scale: Scale;
};
/** The door list is large, so it is left out (null) when the phone already has this version. */
export type OrgReply = Omit<OrgSnapshot, 'roster'> & { roster: RosterPerson[] | null };

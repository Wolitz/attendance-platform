// Staff roles and what each may do. The server checks every action against this table;
// the apps use the same table only to hide buttons people cannot use.
export const STAFF_KINDS = ['manager', 'facilitator', 'organizer', 'checkin'] as const;
export type StaffKind = (typeof STAFF_KINDS)[number];

export type Action =
  | 'session.create'   // publish new sessions
  | 'session.edit'     // edit, cancel, change codes of sessions they may run
  | 'session.lead'     // can be named as the person leading a session
  | 'session.all'      // run every session in the organization, not only their own
  | 'door';            // live view, door, check-in/out, walk-ins, personal work status

const PERMS: Record<StaffKind, Action[]> = {
  manager: ['session.create', 'session.edit', 'session.lead', 'session.all', 'door'],
  facilitator: ['session.create', 'session.edit', 'session.lead', 'door'],
  organizer: ['session.create', 'session.edit', 'door'],
  checkin: ['door'],
};
export const can = (kind: string | null | undefined, action: Action): boolean => !!kind && (PERMS[kind as StaffKind] ?? []).includes(action);
export const isStaffKind = (s: unknown): s is StaffKind => typeof s === 'string' && (STAFF_KINDS as readonly string[]).includes(s);
/** Kinds that may lead a session (shown in the "led by" list). */
export const LEAD_KINDS = STAFF_KINDS.filter((k) => can(k, 'session.lead'));
/** Names used before roles existed (the first version of the app). */
export const LEGACY_KINDS: Record<string, StaffKind> = { konstelator: 'facilitator', organizator: 'organizer' };
export const toStaffKind = (s: string): StaffKind | null => (isStaffKind(s) ? s : LEGACY_KINDS[s] ?? null);

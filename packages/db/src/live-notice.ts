/**
 * The notice every recorded event sends when its transaction commits. It carries ids only: a
 * listener learns that something changed for a business, never what a person wrote.
 */
export const EVENT_CHANNEL = 'handy_events';

export interface LiveNotice {
  businessId: string;
  type: string;
  jobId: string | null;
  partyId: string | null;
}

export function noticePayload(notice: LiveNotice): string {
  return JSON.stringify({ b: notice.businessId, t: notice.type, j: notice.jobId, p: notice.partyId });
}

/** The notice a payload carries, or null for anything that is not one. */
export function parseNotice(payload: string | undefined): LiveNotice | null {
  if (!payload) return null;
  try {
    const raw = JSON.parse(payload) as { b?: unknown; t?: unknown; j?: unknown; p?: unknown };
    if (typeof raw.b !== 'string' || typeof raw.t !== 'string') return null;
    return {
      businessId: raw.b,
      type: raw.t,
      jobId: typeof raw.j === 'string' ? raw.j : null,
      partyId: typeof raw.p === 'string' ? raw.p : null,
    };
  } catch {
    return null;
  }
}

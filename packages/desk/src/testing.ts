/**
 * Test fixtures for the conversation record: a drama customer and a conversation opened as the
 * channel layer would open one. No real person, ever: the numbers are in Ofcom's drama ranges and
 * the email is under `.invalid`.
 */
import { randomUUID } from 'node:crypto';
import { appendTurn, open, type CaseFile, type CaseFileDeps, type Turn, type TurnMedia } from './case-file';
import { canonical, type ChannelKind, type ResolveResult, type Role } from './identity';

/** The drama customer's mobile, in the Ofcom drama range (no subscriber exists, ever). */
export const DRAMA_PHONE = '+447700900942';
/** A second drama mobile, for a second party or a second number of the same person. */
export const DRAMA_SECOND_PHONE = '+447700900943';
/** The drama customer's email address, under the reserved `.invalid` domain. */
export const DRAMA_EMAIL = 'sandbox-customer@example.invalid';

export interface DramaParty {
  /** The party's id; a fresh uuid by default. */
  personId?: string;
  address?: string;
  role?: Role;
  name?: string | null;
  customerId?: string | null;
}

/** A turn's address resolved to one person, as the channel layer hands it over. */
export function resolved(party: DramaParty = {}): Extract<ResolveResult, { ok: true }> {
  const key = canonical(party.address ?? DRAMA_PHONE);
  if (!key) throw new Error(`${party.address} is neither an E.164 number nor an email address`);
  return {
    ok: true,
    personId: party.personId ?? randomUUID(),
    customerId: party.customerId ?? null,
    role: party.role ?? 'new_person',
    isNew: true,
    canonical: key,
    propertyId: null,
    landlordId: null,
    name: party.name ?? null,
  };
}

export interface FirstMessage extends DramaParty {
  channel?: ChannelKind;
  text: string;
  at?: string;
  media?: TurnMedia[];
  kind?: Turn['kind'];
}

/** A conversation opened by one customer message, with that message as its first turn. */
export function openConversation(
  first: FirstMessage,
  deps: CaseFileDeps = {},
): { file: CaseFile; turn: Turn } {
  const channel = first.channel ?? 'whatsapp';
  const at = first.at ?? (deps.now?.() ?? new Date()).toISOString();
  const opened = open(
    {
      identity: resolved(first),
      channel,
      address: first.address ?? DRAMA_PHONE,
      firstTurn: {
        at,
        channel,
        kind: first.kind ?? (first.media?.length ? 'media' : 'text'),
        body: first.text,
        media: first.media ?? [],
      },
    },
    deps,
  );
  if (!opened.ok) throw new Error(`the conversation did not open: ${opened.reason}`);
  const turn = opened.value.turns[0];
  if (!turn) throw new Error('the conversation opened with no turn');
  return { file: opened.value, turn };
}

/** A further customer message on a conversation, from its first party. */
export function customerSays(
  file: CaseFile,
  text: string,
  opts: { at?: string; channel?: ChannelKind; media?: TurnMedia[]; kind?: Turn['kind'] } = {},
  deps: CaseFileDeps = {},
): Turn {
  const party = file.parties[0];
  if (!party) throw new Error('the conversation has no party');
  const last = file.turns[file.turns.length - 1];
  const at =
    opts.at ??
    new Date(
      Math.max((deps.now?.() ?? new Date()).getTime(), last ? Date.parse(last.at) + 1000 : 0),
    ).toISOString();
  const added = appendTurn(
    file,
    {
      at,
      channel: opts.channel ?? last?.channel ?? 'whatsapp',
      direction: 'inbound',
      partyId: party.personId,
      kind: opts.kind ?? (opts.media?.length ? 'media' : 'text'),
      body: text,
      media: opts.media ?? [],
      runId: null,
      approver: null,
    },
    deps,
  );
  if (!added.ok) throw new Error(`the turn was refused: ${added.reason}`);
  return added.value;
}

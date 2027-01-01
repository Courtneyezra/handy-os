/**
 * Test fixtures for the conversation record: a drama customer, a conversation opened as the channel
 * layer would open one, and the insurance entry approved under the golden scenarios' policy. No real
 * person, ever: the numbers are in Ofcom's drama ranges and the email is under `.invalid`.
 */
import { randomUUID } from 'node:crypto';
import { systemActor, type MoneySettingValue } from '@handy-os/contracts';
import { withBusiness, writeSetting, type BusinessContext, type Database } from '@handy-os/db';
import { appendTurn, open, type CaseFile, type CaseFileDeps, type Turn, type TurnMedia } from './case-file';
import { canonical, type ChannelKind, type ResolveResult, type Role } from './identity';
import { approveKnowledgeEntry, listKnowledgeBase, markKnowledgeFactChecked } from './knowledge-base';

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

/** The insurance policy golden scenarios 116 and 162 replay: AXA, 1 January to 31 December 2026. */
export const GOLDEN_INSURANCE_POLICY: MoneySettingValue<'insurance.policy'> = {
  insurer: 'AXA',
  validFrom: '2026-01-01',
  validUntil: '2026-12-31',
  limits: ['£2 million public liability'],
};

/** The seeded insurance entry's approved words under `GOLDEN_INSURANCE_POLICY`. */
export const GOLDEN_INSURANCE_WORDS =
  "Yes, we're fully insured: £2 million public liability, underwritten by AXA, and everyone we send is DBS checked.";

/**
 * Sets the insurance policy and approves the seeded insurance entry, as Ben does. An agent is shown
 * the entry only on a day inside the policy, which is how a test sees a reader on the wrong clock.
 * The entry's fact check is marked once, so this runs once per business in a database.
 */
export async function approveInsurance(
  db: Database,
  context: BusinessContext,
  policy: MoneySettingValue<'insurance.policy'>,
  at: Date,
): Promise<void> {
  const by = systemActor('test');
  await withBusiness(db, context, async (scope) => {
    await writeSetting(scope, { key: 'insurance.policy', value: policy, by, at });
    const insurance = (await listKnowledgeBase(scope)).find((entry) => entry.key === 'insurance');
    if (!insurance?.draft) throw new Error('the seed holds no insurance draft to approve');
    await markKnowledgeFactChecked(scope, insurance.id, by, at);
    await approveKnowledgeEntry(scope, insurance.id, insurance.draft, by, () => true, at);
  });
}

/**
 * What Handy sends a landlord and their tenants: a new tenant's welcome, the landlord's private link,
 * and the reply to a landlord's join message. All leave through the one outbound gate.
 */
import {
  greetingFirstName,
  LANDLORD_JOIN_LATE_WORDS,
  LANDLORD_JOINED_WORDS,
  LANDLORD_LINK_WORDS,
  PORTAL_LINK_WORDS,
  landlordJoinCodeOf,
  landlordFormPath,
  handyHomeLinkPath,
  PROPOSED_TEMPLATES,
  systemActor,
  TENANT_WELCOME_TEMPLATE,
} from '@handy-os/contracts';
import {
  appendEvent,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { addressLine, closeLandlordConfirmation, confirmLandlordCode } from '@handy-os/identity';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { resolveApprovedTemplate } from './approved-templates';
import { customerWhatsappWindowEnds, sendMessage, type GateDeps, type SendResult } from './gate';
import { originOf } from './handyman-notice';
import { customerInputSequence } from './inbound-currentness';

const { tenancies, landlords, parties, partyIdentifiers, properties, turns } = schema;

const filled = (words: string, variables: Record<string, string>) =>
  words.replace(/\{\{(\d+)\}\}/g, (_, slot: string) => variables[slot]!);

const WELCOME = systemActor('tenant_welcome');

/** The welcome's template with what fills it. */
function welcomeRef(firstName: string | null, landlord: string, home: string) {
  return { id: TENANT_WELCOME_TEMPLATE, variables: { '1': firstName ?? '', '2': landlord, '3': home } };
}

/** Whether the welcome can be sent here: Meta has approved its words and they are configured. */
export async function tenantWelcomeReady(scope: BusinessScope): Promise<boolean> {
  return !!(await resolveApprovedTemplate(scope, welcomeRef(null, 'your landlord', 'your home')));
}

async function waitingWelcomes(scope: BusinessScope) {
  // Until the template is approved nothing is tried: a refused send would stand against the tenancy.
  if (!(await tenantWelcomeReady(scope))) return [];
  const rows = await scope.tx
    .select({
      tenancyId: tenancies.id,
      partyId: tenancies.tenantPartyId,
      givenName: tenancies.givenName,
      landlordName: parties.displayName,
      address: properties.address,
      postcode: properties.postcode,
    })
    .from(tenancies)
    .innerJoin(
      landlords,
      and(eq(landlords.businessId, tenancies.businessId), eq(landlords.id, tenancies.landlordId)),
    )
    .innerJoin(parties, and(eq(parties.businessId, landlords.businessId), eq(parties.id, landlords.partyId)))
    .innerJoin(
      properties,
      and(eq(properties.businessId, tenancies.businessId), eq(properties.id, tenancies.propertyId)),
    )
    .where(
      and(
        eq(tenancies.businessId, scope.businessId),
        isNull(tenancies.welcomedAt),
        isNull(tenancies.endedAt),
        isNull(tenancies.redactedAt),
      ),
    )
    .orderBy(asc(tenancies.startedAt), asc(tenancies.id));
  const waiting = [];
  for (const row of rows)
    waiting.push({ ...row, preparedThrough: await customerInputSequence(scope, row.partyId) });
  return waiting;
}

/**
 * Send every welcome still waiting: each tenancy's once. A tenant added before the template was
 * approved gets it once it is. One the gate refused stays unsent, and the landlord's page says so.
 */
export async function sendTenantWelcomes(
  db: Database,
  context: BusinessContext,
  deps: GateDeps,
): Promise<number> {
  const waiting = await withBusiness(db, context, waitingWelcomes);
  let sent = 0;
  for (const tenancy of waiting) {
    const variables = welcomeRef(
      greetingFirstName(tenancy.givenName),
      tenancy.landlordName,
      addressLine(tenancy.address, tenancy.postcode),
    );
    const result = await sendMessage(
      db,
      context,
      {
        sender: 'system.tenant_welcome',
        approver: WELCOME,
        toPartyId: tenancy.partyId,
        channel: 'whatsapp',
        body: filled(PROPOSED_TEMPLATES[TENANT_WELCOME_TEMPLATE]!.body, {
          ...variables.variables,
          '1': variables.variables['1'] || 'there',
        }),
        closedWindowTemplate: variables,
        preparedThrough: tenancy.preparedThrough,
        // A welcome overtaken by the tenant's own message is tried again after it.
        idempotencyKey: `tenant_welcome:${tenancy.tenancyId}:${tenancy.preparedThrough}`,
      },
      deps,
    );
    if (result.outcome !== 'sent') continue;
    await withBusiness(db, context, async (scope) => {
      const [marked] = await scope.tx
        .update(tenancies)
        .set({ welcomedAt: (deps.now ?? (() => new Date()))() })
        .where(
          and(
            eq(tenancies.businessId, scope.businessId),
            eq(tenancies.id, tenancy.tenancyId),
            isNull(tenancies.welcomedAt),
          ),
        )
        .returning({ id: tenancies.id });
      if (!marked) return;
      await appendEvent(scope, {
        type: 'tenancy.welcomed',
        actor: WELCOME,
        subjectId: marked.id,
        payload: {},
        idempotencyKey: `tenancy.welcomed:${marked.id}`,
        partyId: tenancy.partyId,
      });
    });
    sent++;
  }
  return sent;
}

/** The address of a landlord's private link, or null while no public origin is known to build it from. */
export async function landlordFormUrl(
  scope: BusinessScope,
  token: string,
  publicSiteOrigin?: string | null,
): Promise<string | null> {
  const origin = (await originOf(scope)) ?? publicSiteOrigin?.replace(/\/+$/, '') ?? null;
  return origin ? `${origin}${landlordFormPath(token)}` : null;
}

/** The link that opens a homeowner's Handy Home page, or null where the business has no address to build it on. */
export async function handyHomeUrl(
  scope: BusinessScope,
  token: string,
  publicSiteOrigin?: string | null,
): Promise<string | null> {
  const origin = (await originOf(scope)) ?? publicSiteOrigin?.replace(/\/+$/, '') ?? null;
  return origin ? `${origin}${handyHomeLinkPath(token)}` : null;
}

/**
 * Send a landlord the link to their page: by text, or with `whatsappInWindow` on WhatsApp while their
 * window is open (their words, so no template is needed). A refusal does not throw: the link stands.
 */
export async function sendLandlordLink(
  db: Database,
  context: BusinessContext,
  link: {
    partyId: string;
    url: string;
    /** A homeowner's link to Your homes, in its own words. */ homeowner?: boolean;
    /** The one number it may go to: the one the person asked from or booked with. */
    toPhone?: string;
  },
  deps: GateDeps & { whatsappInWindow?: boolean },
): Promise<SendResult> {
  const now = deps.now?.() ?? new Date();
  const prepared = await withBusiness(db, context, async (scope) => {
    const [party] = await scope.tx
      .select({ name: parties.displayName })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, link.partyId)));
    return {
      firstName: greetingFirstName(party?.name),
      preparedThrough: await customerInputSequence(scope, link.partyId),
      windowEnds: deps.whatsappInWindow
        ? await customerWhatsappWindowEnds(scope, link.partyId, link.toPhone)
        : null,
    };
  });
  const open = !!prepared.windowEnds && prepared.windowEnds.getTime() > now.getTime();
  return sendMessage(
    db,
    context,
    {
      sender: 'system.landlord_link',
      approver: systemActor('landlord_link'),
      toPartyId: link.partyId,
      ...(link.toPhone ? { toPhone: link.toPhone } : {}),
      channel: open ? 'whatsapp' : 'sms',
      body: filled(link.homeowner ? PORTAL_LINK_WORDS : LANDLORD_LINK_WORDS, {
        '1': prepared.firstName || 'there',
        '2': link.url,
      }),
      preparedThrough: prepared.preparedThrough,
      // The tail of the path is the token's: a page tab in the query must not change what is one send.
      idempotencyKey: `landlord_link:${link.url.split('?')[0]!.slice(-22)}`,
    },
    deps,
  );
}

const JOIN = systemActor('landlord_link');

/**
 * Answer a landlord's join message, which arrived from the number it speaks for. Where its code is
 * that landlord's live one, the number is confirmed, the waiting browser opens their page and the
 * reply carries a private link; otherwise the reply says the code no longer works.
 */
export async function answerLandlordJoin(
  db: Database,
  context: BusinessContext,
  turnId: string,
  deps: GateDeps & { publicSiteOrigin?: string | null },
): Promise<void> {
  const now = deps.now?.() ?? new Date();
  const reply = await withBusiness(db, context, async (scope) => {
    const [from] = await scope.tx
      .select({
        body: turns.body,
        at: turns.occurredAt,
        partyId: partyIdentifiers.partyId,
        name: parties.displayName,
      })
      .from(turns)
      .innerJoin(
        partyIdentifiers,
        and(
          eq(partyIdentifiers.businessId, turns.businessId),
          eq(partyIdentifiers.id, turns.partyIdentifierId),
        ),
      )
      .innerJoin(
        parties,
        and(eq(parties.businessId, partyIdentifiers.businessId), eq(parties.id, partyIdentifiers.partyId)),
      )
      .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
    const code = from ? landlordJoinCodeOf(from.body) : null;
    if (!from || !code) return null;
    // The code is judged when the message arrived, however long this work then waited.
    const confirmed = await confirmLandlordCode(scope, {
      partyId: from.partyId,
      code,
      by: JOIN,
      now: from.at,
    });
    let url: string | null = null;
    if (confirmed) {
      url = await landlordFormUrl(scope, confirmed.token, deps.publicSiteOrigin);
      // Rolls the confirmation back, to be tried again once there is an address to send.
      if (!url) throw new Error('landlord.join has no public address for the link');
    }
    return {
      partyId: from.partyId,
      landlordId: confirmed?.landlordId ?? null,
      body: url
        ? filled(LANDLORD_JOINED_WORDS, { '1': greetingFirstName(from.name) || 'there', '2': url })
        : LANDLORD_JOIN_LATE_WORDS,
      key: url ? `landlord_join:${turnId}:${url.slice(-22)}` : `landlord_join:${turnId}`,
      preparedThrough: await customerInputSequence(scope, from.partyId),
    };
  });
  if (!reply) return;
  await sendMessage(
    db,
    context,
    {
      sender: 'system.landlord_link',
      approver: JOIN,
      toPartyId: reply.partyId,
      channel: 'whatsapp',
      body: reply.body,
      preparedThrough: reply.preparedThrough,
      idempotencyKey: reply.key,
    },
    { ...deps, now: () => now },
  );
  const { landlordId } = reply;
  if (landlordId)
    await withBusiness(db, context, (scope) => closeLandlordConfirmation(scope, { landlordId, by: JOIN }));
}

/**
 * Ben's knowledge base (rulings 11, 168, 182, 267): every entry with its approved words, the draft
 * waiting and its history, written, checked, approved and retired on the desk. The store is
 * @handy-os/desk's (`knowledge-base.ts`); the route asks `can` for the capability, and an approval
 * asks it again for the entry's own topic (`kbApproveCapability`), so only Ben signs a reserved topic.
 * Proved by apps/api/src/ops/knowledge.test.ts.
 */
import {
  isUuid,
  kbApproveCapability,
  partyActor,
  type KnowledgeApproveRequest,
  type KnowledgeCreateRequest,
  type KnowledgeEditRequest,
  type KnowledgeEntryView,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import {
  approveKnowledgeEntry,
  createKnowledgeEntry,
  editKnowledgeEntry,
  KnowledgeBaseRefusedError,
  listKnowledgeBase,
  markKnowledgeFactChecked,
  retireKnowledgeEntry,
  type KnowledgeEntry,
  type KnowledgeVersion,
} from '@handy-os/desk';
import { can } from '@handy-os/identity';
import { eq } from 'drizzle-orm';
import { OpsRefusal, opsRead, opsWrite, type OpsContext } from './serve';

const STATUS: Record<KnowledgeBaseRefusedError['code'], 403 | 404 | 409 | 422> = {
  not_found: 404,
  key_taken: 409,
  no_draft: 409,
  stale_draft: 409,
  not_signer: 403,
  topic_fixed: 409,
  already_retired: 409,
  needs_fact_check: 409,
  not_for_fact_check: 409,
  unknown_token: 422,
};

async function refused<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof KnowledgeBaseRefusedError) throw new OpsRefusal(STATUS[error.code], error.code);
    throw error;
  }
}

/** Who wrote or approved a version, as the page shows it: a person's name, or the repository. */
async function namesOf(scope: BusinessScope): Promise<(actor: string) => string> {
  const parties = await scope.tx
    .select({ id: schema.parties.id, name: schema.parties.displayName })
    .from(schema.parties)
    .where(eq(schema.parties.businessId, scope.businessId));
  const names = new Map<string, string>(parties.map((p) => [partyActor(p.id), p.name]));
  return (actor) =>
    names.get(actor) ?? (actor.startsWith('system:') ? 'Repository seed' : actor.replace(/^\w+:/, ''));
}

function viewOf(entry: KnowledgeEntry, name: (actor: string) => string): KnowledgeEntryView {
  const version = (v: KnowledgeVersion) => ({
    versionId: v.versionId,
    version: v.version,
    status: v.status,
    question: v.question,
    words: v.words,
    writtenBy: name(v.writtenBy),
    writtenAt: v.writtenAt.toISOString(),
    approvedBy: v.approvedBy ? name(v.approvedBy) : null,
    approvedAt: v.approvedAt?.toISOString() ?? null,
  });
  return {
    id: entry.id,
    key: entry.key,
    topic: entry.topic,
    question: entry.question,
    status: entry.status,
    signs: entry.signs,
    source: entry.source,
    factCheck: entry.factCheck,
    factCheckNote: entry.factCheckNote,
    approved: entry.approved ? version(entry.approved) : null,
    draft: entry.draft ? version(entry.draft) : null,
    history: entry.history.map(version),
    tokens: entry.tokens,
  };
}

const entryId = (params: Record<string, string>) => {
  if (!isUuid(params.entryId)) throw new OpsRefusal(404, 'not_found');
  return params.entryId!;
};

export function mountKnowledge(ctx: OpsContext): void {
  opsRead(ctx, 'deskKnowledge', async ({ scope, now }) => {
    const name = await namesOf(scope);
    return { entries: (await listKnowledgeBase(scope, now)).map((e) => viewOf(e, name)) };
  });

  opsWrite(ctx, 'deskKnowledgeCreate', async ({ scope, principal, now, body }) => {
    const create = body as KnowledgeCreateRequest;
    const entry = await refused(() =>
      createKnowledgeEntry(scope, create, partyActor(principal.partyId), now),
    );
    return viewOf(entry, await namesOf(scope));
  });

  opsWrite(ctx, 'deskKnowledgeEdit', async ({ scope, principal, now, params, body }) => {
    const id = entryId(params);
    const entry = await refused(() =>
      editKnowledgeEntry(scope, id, body as KnowledgeEditRequest, partyActor(principal.partyId), now),
    );
    return viewOf(entry, await namesOf(scope));
  });

  opsWrite(ctx, 'deskKnowledgeApprove', async ({ scope, principal, now, params, body }) => {
    const id = entryId(params);
    const reviewed = body as KnowledgeApproveRequest;
    const entry = await refused(() =>
      approveKnowledgeEntry(
        scope,
        id,
        reviewed,
        partyActor(principal.partyId),
        (_signs, topic, key) => can(principal, kbApproveCapability(topic, key)),
        now,
      ),
    );
    return viewOf(entry, await namesOf(scope));
  });

  opsWrite(ctx, 'deskKnowledgeFactCheck', async ({ scope, principal, now, params }) => {
    const id = entryId(params);
    const entry = await refused(() =>
      markKnowledgeFactChecked(scope, id, partyActor(principal.partyId), now),
    );
    return viewOf(entry, await namesOf(scope));
  });

  opsWrite(ctx, 'deskKnowledgeRetire', async ({ scope, principal, now, params }) => {
    const id = entryId(params);
    const entry = await refused(() => retireKnowledgeEntry(scope, id, partyActor(principal.partyId), now));
    return viewOf(entry, await namesOf(scope));
  });
}

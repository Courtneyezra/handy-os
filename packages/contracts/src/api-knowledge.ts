/**
 * The knowledge base on Ben's desk (rulings 11, 168, 182, 267): every entry with its approved words,
 * the draft waiting beside them and its history, read by anyone at the desk; written and retired by
 * `knowledge.edit`; approved by whoever signs its topic (`kbApproveCapability`), which the route asks
 * for either signer and the store asks of the entry's own topic.
 *
 * Spread into `API_ROUTES` (./api). This file imports only types from ./api, never values, so the
 * two do not import each other at run time.
 */
import { z } from 'zod';
import type { ApiRoute } from './api';
import {
  KB_ENTRY_STATUSES,
  KB_FACT_CHECKS,
  KB_QUESTION_MAX,
  KB_SIGNERS,
  KB_TOPICS,
  KB_VERSION_STATUSES,
  KB_WORDS_MAX,
  KbKey,
} from './knowledge-base';

const id = z.uuid();
const at = z.iso.datetime();
const question = z.string().trim().min(1).max(KB_QUESTION_MAX);
const words = z.string().trim().min(1).max(KB_WORDS_MAX);

/** One version of an entry's words, with who wrote it and who approved it (a person's name, or where a repository seed came from). */
export const KnowledgeVersionView = z.object({
  versionId: id,
  version: z.number().int().min(1),
  status: z.enum(KB_VERSION_STATUSES),
  question: z.string(),
  words: z.string(),
  writtenBy: z.string(),
  writtenAt: at,
  approvedBy: z.string().nullable(),
  approvedAt: at.nullable(),
});
export type KnowledgeVersionView = z.infer<typeof KnowledgeVersionView>;

export const KnowledgeEntryView = z.object({
  id,
  key: z.string(),
  topic: z.enum(KB_TOPICS),
  question: z.string(),
  status: z.enum(KB_ENTRY_STATUSES),
  /** Who signs an entry on its topic. */
  signs: z.enum(KB_SIGNERS),
  /** Where it came from: the rulings, the website, or the desk. */
  source: z.string(),
  /** `needed`: a seeded draft, approved only once a person has checked its facts. */
  factCheck: z.enum(KB_FACT_CHECKS),
  factCheckNote: z.string().nullable(),
  /** The words the agents read; null until a draft is first approved. */
  approved: KnowledgeVersionView.nullable(),
  /** The draft waiting for approval; the agents never read it. */
  draft: KnowledgeVersionView.nullable(),
  /** Every version, newest first. */
  history: z.array(KnowledgeVersionView),
  /** Each `{token}` the words name, with the value it is filled with now; null: none yet, so the agents do not say it. */
  tokens: z.record(z.string(), z.string().nullable()),
});
export type KnowledgeEntryView = z.infer<typeof KnowledgeEntryView>;

export const KnowledgeBaseView = z.object({ entries: z.array(KnowledgeEntryView) });
export type KnowledgeBaseView = z.infer<typeof KnowledgeBaseView>;

export const KnowledgeCreateRequest = z.strictObject({
  topic: z.enum(KB_TOPICS),
  question,
  words,
  /** The id the agents cite. Absent, one is made from the question. */
  key: KbKey.optional(),
});
export type KnowledgeCreateRequest = z.infer<typeof KnowledgeCreateRequest>;

/** An edit: new words make or rewrite the draft; a new question joins the draft; a topic changes the entry itself. */
export const KnowledgeEditRequest = z
  .strictObject({
    topic: z.enum(KB_TOPICS).optional(),
    question: question.optional(),
    words: words.optional(),
  })
  .refine((edit) => edit.topic !== undefined || edit.question !== undefined || edit.words !== undefined, {
    message: 'an edit changes something',
  });
export type KnowledgeEditRequest = z.infer<typeof KnowledgeEditRequest>;

/** The draft being approved, so a draft rewritten since the page was read is not approved unseen. */
export const KnowledgeApproveRequest = z.strictObject({
  versionId: id,
  question: z.string(),
  words: z.string(),
});
export type KnowledgeApproveRequest = z.infer<typeof KnowledgeApproveRequest>;

export const KNOWLEDGE_ROUTES = {
  deskKnowledge: { path: '/v1/desk/knowledge', anyOf: ['desk.view_all'], response: KnowledgeBaseView },
  deskKnowledgeCreate: {
    path: '/v1/desk/knowledge',
    method: 'POST',
    anyOf: ['knowledge.edit'],
    body: KnowledgeCreateRequest,
    response: KnowledgeEntryView,
  },
  deskKnowledgeEdit: {
    path: '/v1/desk/knowledge/:entryId/edit',
    method: 'POST',
    anyOf: ['knowledge.edit'],
    body: KnowledgeEditRequest,
    response: KnowledgeEntryView,
  },
  deskKnowledgeApprove: {
    path: '/v1/desk/knowledge/:entryId/approve',
    method: 'POST',
    anyOf: ['knowledge.approve', 'knowledge.approve_reserved'],
    body: KnowledgeApproveRequest,
    response: KnowledgeEntryView,
  },
  /** A person checked a seeded draft's facts, so it may be approved. */
  deskKnowledgeFactCheck: {
    path: '/v1/desk/knowledge/:entryId/fact-checked',
    method: 'POST',
    anyOf: ['knowledge.edit'],
    body: z.strictObject({}),
    response: KnowledgeEntryView,
  },
  deskKnowledgeRetire: {
    path: '/v1/desk/knowledge/:entryId/retire',
    method: 'POST',
    anyOf: ['knowledge.edit'],
    body: z.strictObject({}),
    response: KnowledgeEntryView,
  },
} as const satisfies Record<string, ApiRoute>;

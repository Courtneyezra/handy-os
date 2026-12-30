/**
 * The autonomy ladder and Ben's after-the-fact review (WP9, PRD 27, EVALS.md section 8).
 *
 * The ladder is read by anyone at the desk and moved only by the founder (`business.manage`): one
 * rung up when promotion holds over the decision log, one rung down at any time, never above
 * `never` for an action that is never agentic. Ben's review writes a verdict on one decision, with
 * a high-severity flag and tags from the closed vocabulary; a regression demotes on its own.
 *
 * Spread into `API_ROUTES` (./api). This file imports only types from ./api, never values, so the
 * two do not import each other at run time.
 */
import { z } from 'zod';
import { AGENT_TOOLS, AUTONOMY_LEVELS, DECISION_VERDICTS, REVIEW_TAGS } from './agent-tools';
import type { ApiRoute } from './api';
import { SkuAutoSendPolicy } from './settings';
import { AGENT_NAMES } from './vocabulary';

const id = z.uuid();
const at = z.iso.datetime();
const count = z.number().int().nonnegative();
const rate = z.number().min(0).max(1).nullable();
const segment = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/)
  .nullable();
const action = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)*$/);

/** One action in one segment (null: every segment) on the ladder. */
export const LadderRungView = z.object({
  action: z.string(),
  segment: z.string().nullable(),
  segmentLabel: z.string().optional(),
  level: z.enum(AUTONOMY_LEVELS),
  launchLevel: z.enum(AUTONOMY_LEVELS),
  /**
   * Where the effective level comes from, and the reviewed cases counted toward promotion. Both
   * are optional so a newer web build still reads an older API's response during a rollout.
   */
  levelSource: z.enum(['category', 'pooled', 'business_wide', 'launch']).optional(),
  toward: z
    .object({
      reviewed: count,
      of: z.number().int().positive(),
      scope: z.enum(['category', 'pooled', 'catalogue_item']),
    })
    .optional(),
  decisions: count,
  reviewed: count,
  agreementRate: rate,
  uneditedRate: rate,
  editRate: rate,
  rejectRate: rate,
  approvalMinutesMedian: z.number().nonnegative().nullable(),
  highSeverityFailures: count,
  promotion: z.object({ holds: z.boolean(), reason: z.string() }),
  canPromote: z.boolean(),
  canDemote: z.boolean(),
  /** The level is fixed by design and nothing here moves it: the growth skill's tools. */
  fixed: z.boolean().optional(),
});
export type LadderRungView = z.infer<typeof LadderRungView>;

export const LadderView = z.object({
  rungs: z.array(LadderRungView),
  skuAutoSend: SkuAutoSendPolicy.optional(),
});
export type LadderView = z.infer<typeof LadderView>;

export const LadderChangeRequest = z.strictObject({
  action,
  segment,
  direction: z.enum(['promote', 'demote']),
});
export type LadderChangeRequest = z.infer<typeof LadderChangeRequest>;

export const LadderChangeResult = z.object({
  action: z.string(),
  segment: z.string().nullable(),
  from: z.enum(AUTONOMY_LEVELS),
  to: z.enum(AUTONOMY_LEVELS),
});
export type LadderChangeResult = z.infer<typeof LadderChangeResult>;

/** One thread in Ben's sample of the first 50. */
export const ReviewThreadView = z.object({
  caseFileId: id,
  jobId: id.nullable(),
  firstDecidedAt: at,
  decisions: count,
  reviewed: count,
  failures: count,
  segment: z.string().nullable(),
});
export type ReviewThreadView = z.infer<typeof ReviewThreadView>;

export const ReviewSampleView = z.object({ sample: count, threads: z.array(ReviewThreadView) });
export type ReviewSampleView = z.infer<typeof ReviewSampleView>;

/** One decision on a thread, with its rationale (null once erased) and its latest verdict. */
export const ReviewDecisionView = z.object({
  eventId: id,
  agent: z.enum(AGENT_NAMES),
  action: z.string(),
  tool: z.enum(AGENT_TOOLS).nullable(),
  rationale: z.string().nullable(),
  autonomyLevel: z.enum(AUTONOMY_LEVELS),
  decidedAt: at,
  verdict: z.enum(DECISION_VERDICTS),
  reviewedAt: at.nullable(),
  highSeverity: z.boolean(),
  tags: z.array(z.enum(REVIEW_TAGS)),
});
export type ReviewDecisionView = z.infer<typeof ReviewDecisionView>;

export const ReviewCaseView = z.object({
  caseFileId: id,
  conversationId: id,
  jobId: id.nullable(),
  decisions: z.array(ReviewDecisionView),
});
export type ReviewCaseView = z.infer<typeof ReviewCaseView>;

export const ReviewDecisionRequest = z.strictObject({
  operationId: id,
  verdict: z.enum(['approved', 'edited', 'rejected']),
  highSeverity: z.boolean().default(false),
  tags: z.array(z.enum(REVIEW_TAGS)).max(REVIEW_TAGS.length).default([]),
});
export type ReviewDecisionRequest = z.infer<typeof ReviewDecisionRequest>;

export const ReviewDecisionResult = z.object({ reviewEventId: id, demoted: z.boolean() });
export type ReviewDecisionResult = z.infer<typeof ReviewDecisionResult>;

export const OPS_LADDER_ROUTES = {
  opsSkuAutoSendPolicyChange: {
    path: '/v1/ops/ladder/sku-auto-send',
    method: 'POST',
    anyOf: ['business.manage'],
    body: SkuAutoSendPolicy,
    response: SkuAutoSendPolicy,
  },
  opsLadder: { path: '/v1/ops/ladder', anyOf: ['desk.view_all'], response: LadderView },
  opsLadderChange: {
    path: '/v1/ops/ladder/change',
    method: 'POST',
    anyOf: ['business.manage'],
    body: LadderChangeRequest,
    response: LadderChangeResult,
  },
  opsReview: { path: '/v1/ops/review', anyOf: ['approvals.decide'], response: ReviewSampleView },
  opsReviewAction: {
    path: '/v1/ops/review/action/:action',
    anyOf: ['approvals.decide'],
    response: ReviewSampleView,
  },
  opsReviewCase: {
    path: '/v1/ops/review/:caseFileId',
    anyOf: ['approvals.decide'],
    response: ReviewCaseView,
  },
  opsReviewDecision: {
    path: '/v1/ops/review/decisions/:eventId',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: ReviewDecisionRequest,
    response: ReviewDecisionResult,
  },
} as const satisfies Record<string, ApiRoute>;

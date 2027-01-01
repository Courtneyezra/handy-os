/**
 * THE TEAM SKILL: the one Handy agent keeping the record of the people who do the work (HAO-1113
 * piece 6). The clock wakes it and it uses the four tools of its register entry (`SKILLS.team`), each
 * starting at approve and acting at approve or auto alike, with Ben reviewing afterwards; at never a
 * tool stands down, which is how the founder stops it:
 *
 *   keep_paperwork_status  a working handyman's insurance, Gas Safe card, tax profile and CIS check as
 *                          one status (`paperworkOf`), written when it changes.
 *   ask_for_paperwork      a paper he can send that has ended or is about to: one fixed line, again
 *                          only after `askAgainAfterDays`.
 *   score_handyman         his quality score from the customers' sign-offs, the complaints passed to
 *                          him and the completion checks of his last 90 days, once he has three jobs.
 *   give_feedback          one fixed line of those counts, when something new has come in and a week
 *                          has passed.
 *
 * Both lines go as free text inside his open WhatsApp window and, once it has shut, only as their
 * approved template (`TEAM_TEMPLATE_COPY`), which carries the same words.
 *
 * Code decides each step (`nextPaperworkStep`, `nextQualityStep`) and the words are fixed lines. It
 * never decides who works: vetting and matching read the profile as they always did, a score feeds no
 * matcher and changes no pay. Every action is a `team.*` event under one actor, which the decision
 * record reads as the skill's with its reason. The skill asks for no card: a status and a score are
 * for Oversee and the 8am brief.
 */
import {
  customerInputSequence,
  customerWhatsappWindowOpen,
  resolveApprovedTemplate,
  sendMessage,
  type GateDeps,
} from '@handy-os/comms';
import {
  feedbackVariables,
  feedbackWords,
  nextPaperworkStep,
  nextQualityStep,
  paperworkAskVariables,
  paperworkAskWords,
  paperworkOf,
  qualityOf,
  TEAM_FEEDBACK_TEMPLATE,
  TEAM_PAPERWORK_ASK_TEMPLATE,
  type AgentTool,
  type AutonomyLevel,
} from '@handy-os/contracts';
import {
  appendEvent,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { autonomyLevel, lockAutonomy } from '@handy-os/desk';
import {
  readPaperworkFacts,
  readPaperworkHistory,
  readQualityFacts,
  readQualityHistory,
  TEAM_ACTOR,
  teamFirstName,
  teamMembers,
} from '@handy-os/orchestration';
import { ukDay } from '@handy-os/scheduling';

/** How often the worker runs the team skill. */
export const TEAM_INTERVAL_MS = 60 * 60_000;

type Tool = Extract<
  AgentTool,
  'keep_paperwork_status' | 'ask_for_paperwork' | 'score_handyman' | 'give_feedback' | 'take_returned_paper'
>;

/** The level a tool stands at, read under the ladder's own lock; null when it stands at never. */
export async function standing(scope: BusinessScope, tool: Tool): Promise<AutonomyLevel | null> {
  await lockAutonomy(scope, tool, null);
  const level = await autonomyLevel(scope, tool, null);
  return level === 'never' ? null : level;
}

export type TeamActed = 'status_kept' | 'asked' | 'scored' | 'feedback_given';

interface Line {
  body: string;
  /** The approved template for a shut window; a line without one goes only inside his open window. */
  template?: { id: string; variables: Record<string, string> };
}

/**
 * Whether the line can reach him now: his window is open, or its template is approved. A shut window
 * with no approved template is not tried, because the gate would refuse and keep that refusal under
 * the day's key, and the line could not go later that day once he writes in.
 */
async function reachable(scope: BusinessScope, partyId: string, line: Line, now: Date): Promise<boolean> {
  if (await customerWhatsappWindowOpen(scope, partyId, now)) return true;
  return !!line.template && !!(await resolveApprovedTemplate(scope, line.template, partyId));
}

export async function send(
  db: Database,
  context: BusinessContext,
  deps: { gate: GateDeps },
  partyId: string,
  line: Line,
  key: string,
  preparedThrough: number,
  now: Date,
): Promise<boolean> {
  const sent = await sendMessage(
    db,
    context,
    {
      sender: 'system.team',
      approver: TEAM_ACTOR,
      preparedThrough,
      toPartyId: partyId,
      channel: 'whatsapp',
      body: line.body,
      ...(line.template ? { closedWindowTemplate: line.template } : {}),
      idempotencyKey: key,
    },
    { ...deps.gate, now: () => now },
  );
  return sent.outcome === 'sent';
}

export async function keepPaperwork(
  db: Database,
  context: BusinessContext,
  deps: { gate: GateDeps },
  partyId: string,
  now: Date,
): Promise<TeamActed[]> {
  const acted: TeamActed[] = [];
  const today = ukDay(now);
  // A kept status can lead straight to the ask, so the step is read again after it.
  for (let pass = 0; pass < 2; pass++) {
    const read = await withBusiness(db, context, async (scope) => {
      const reading = paperworkOf(await readPaperworkFacts(scope, partyId), today);
      const history = await readPaperworkHistory(scope, partyId);
      return { reading, history, step: nextPaperworkStep(reading, history, now) };
    });
    if (!read.step) return acted;
    if (read.step.step === 'keep_status') {
      const kept = await withBusiness(db, context, async (scope) => {
        if (!(await standing(scope, 'keep_paperwork_status'))) return false;
        await appendEvent(scope, {
          type: 'team.paperwork_status',
          actor: TEAM_ACTOR,
          subjectId: partyId,
          partyId,
          payload: {
            status: read.reading.status,
            items: read.reading.items.map(({ item, state }) => ({ item, state })),
          },
          idempotencyKey: `team.paperwork_status:${partyId}:${read.history.keptStatus ?? 'none'}>${read.reading.status}:${today}`,
          occurredAt: now,
        });
        return true;
      });
      if (!kept) return acted;
      acted.push('status_kept');
      continue;
    }
    const items = read.step.items;
    const ready = await withBusiness(db, context, async (scope) => {
      if (!(await standing(scope, 'ask_for_paperwork'))) return null;
      const firstName = await teamFirstName(scope, partyId);
      const line: Line = {
        body: paperworkAskWords(firstName, items),
        template: { id: TEAM_PAPERWORK_ASK_TEMPLATE, variables: paperworkAskVariables(firstName, items) },
      };
      if (!(await reachable(scope, partyId, line, now))) return null;
      return { line, preparedThrough: await customerInputSequence(scope, partyId) };
    });
    if (!ready) return acted;
    const gone = await send(
      db,
      context,
      deps,
      partyId,
      ready.line,
      `team:paperwork_ask:${partyId}:${today}`,
      ready.preparedThrough,
      now,
    );
    if (!gone) return acted;
    await withBusiness(db, context, (scope) =>
      appendEvent(scope, {
        type: 'team.paperwork_asked',
        actor: TEAM_ACTOR,
        subjectId: partyId,
        partyId,
        payload: { items },
        idempotencyKey: `team.paperwork_asked:${partyId}:${today}`,
        occurredAt: now,
      }),
    );
    acted.push('asked');
    return acted;
  }
  return acted;
}

async function keepQuality(
  db: Database,
  context: BusinessContext,
  deps: { gate: GateDeps },
  partyId: string,
  now: Date,
): Promise<TeamActed[]> {
  const acted: TeamActed[] = [];
  const today = ukDay(now);
  // A new score can lead straight to the feedback, so the step is read again after it.
  for (let pass = 0; pass < 2; pass++) {
    const read = await withBusiness(db, context, async (scope) => {
      const facts = await readQualityFacts(scope, partyId, now);
      const reading = qualityOf(facts);
      return {
        facts,
        reading,
        step: nextQualityStep(reading, await readQualityHistory(scope, partyId), now),
      };
    });
    if (!read.step || read.reading.score === null || read.reading.band === null) return acted;
    const { score, band } = read.reading;
    if (read.step.step === 'score') {
      const scored = await withBusiness(db, context, async (scope) => {
        if (!(await standing(scope, 'score_handyman'))) return false;
        await appendEvent(scope, {
          type: 'team.quality_scored',
          actor: TEAM_ACTOR,
          subjectId: partyId,
          partyId,
          payload: { score, band, jobs: read.facts.jobs },
          idempotencyKey: `team.quality_scored:${partyId}:${score}:${today}`,
          occurredAt: now,
        });
        return true;
      });
      if (!scored) return acted;
      acted.push('scored');
      continue;
    }
    const ready = await withBusiness(db, context, async (scope) => {
      if (!(await standing(scope, 'give_feedback'))) return null;
      const firstName = await teamFirstName(scope, partyId);
      const line: Line = {
        body: feedbackWords(firstName, read.facts),
        template: { id: TEAM_FEEDBACK_TEMPLATE, variables: feedbackVariables(firstName, read.facts) },
      };
      if (!(await reachable(scope, partyId, line, now))) return null;
      return { line, preparedThrough: await customerInputSequence(scope, partyId) };
    });
    if (!ready) return acted;
    const gone = await send(
      db,
      context,
      deps,
      partyId,
      ready.line,
      `team:feedback:${partyId}:${today}`,
      ready.preparedThrough,
      now,
    );
    if (!gone) return acted;
    await withBusiness(db, context, (scope) =>
      appendEvent(scope, {
        type: 'team.feedback_given',
        actor: TEAM_ACTOR,
        subjectId: partyId,
        partyId,
        payload: { score },
        idempotencyKey: `team.feedback_given:${partyId}:${today}`,
        occurredAt: now,
      }),
    );
    acted.push('feedback_given');
    return acted;
  }
  return acted;
}

export interface TeamPass {
  members: number;
  statusKept: number;
  asked: number;
  scored: number;
  feedbackGiven: number;
  failed: number;
}

export async function runTeam(
  db: Database,
  context: BusinessContext,
  deps: { gate: GateDeps },
  {
    now = new Date(),
    onError,
    draining = () => false,
  }: { now?: Date; onError?: (error: unknown) => void; draining?: () => boolean } = {},
): Promise<TeamPass> {
  const pass: TeamPass = { members: 0, statusKept: 0, asked: 0, scored: 0, feedbackGiven: 0, failed: 0 };
  const members = await withBusiness(db, context, (scope) => teamMembers(scope));
  pass.members = members.length;
  for (const { partyId } of members) {
    if (draining()) break;
    try {
      const acted = [
        ...(await keepPaperwork(db, context, deps, partyId, now)),
        ...(await keepQuality(db, context, deps, partyId, now)),
      ];
      pass.statusKept += acted.filter((a) => a === 'status_kept').length;
      pass.asked += acted.filter((a) => a === 'asked').length;
      pass.scored += acted.filter((a) => a === 'scored').length;
      pass.feedbackGiven += acted.filter((a) => a === 'feedback_given').length;
    } catch (error) {
      pass.failed += 1;
      onError?.(error);
    }
  }
  return pass;
}

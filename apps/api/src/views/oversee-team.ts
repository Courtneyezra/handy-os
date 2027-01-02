/**
 * Oversee's team read: each working handyman's paperwork status and quality score as the team skill
 * last kept them (see `OverseeTeam` in @handy-os/contracts), and the one Team record on Work by skill
 * that opens it. It writes nothing and sends nothing.
 */
import { createHash } from 'node:crypto';
import { OverseeTeam, SKILLS, scoreStands, type AgentTool, type OverseeWorkItem } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { autonomyLevel } from '@handy-os/desk';
import { keptTeamRecords } from '@handy-os/orchestration';
import { and, eq, sql } from 'drizzle-orm';

const { events } = schema;

const WHEN = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const TOOLS = Object.keys(SKILLS.team.tools) as AgentTool[];

async function toolLevels(scope: BusinessScope): Promise<OverseeTeam['tools']> {
  const levels: OverseeTeam['tools'] = [];
  for (const tool of TOOLS) levels.push({ tool, level: await autonomyLevel(scope, tool, null) });
  return levels;
}

export async function overseeTeam(scope: BusinessScope, now: Date): Promise<OverseeTeam> {
  const records = await keptTeamRecords(scope);
  return OverseeTeam.parse({
    business: scope.businessId,
    tools: await toolLevels(scope),
    members: records.map(({ partyId, name, paperwork, quality }) => ({
      partyId,
      name,
      paperwork: paperwork ? { ...paperwork, keptAt: paperwork.keptAt.toISOString() } : null,
      quality: quality
        ? {
            ...quality,
            scoredAt: quality.scoredAt.toISOString(),
            stands: scoreStands(quality.scoredAt, now),
          }
        : null,
    })),
  });
}

/**
 * The Team record's id: a name-based uuid of the business, the same on every read so the chosen record
 * is found again, and never the business's own id, which the outreach record has.
 */
function teamRecordId(businessId: string): string {
  const h = createHash('sha256').update(`oversee-team:${businessId}`).digest('hex');
  const variant = '89ab'[parseInt(h[16]!, 16) % 4]!;
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** The team skill's one record on Work by skill, once it has kept anything: running unless every tool stands at never. */
export async function teamRunItem(scope: BusinessScope): Promise<OverseeWorkItem | null> {
  const [seen] = await scope.tx
    .select({ last: sql<Date | null>`max(${events.occurredAt})` })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), sql`${events.type} like 'team.%'`));
  if (!seen?.last) return null;
  const running = (await toolLevels(scope)).some((tool) => tool.level !== 'never');
  const last = new Date(seen.last);
  return {
    id: teamRecordId(scope.businessId),
    kind: 'team',
    title: 'Team record',
    person: null,
    place: null,
    skill: running ? 'team' : null,
    state: running ? 'running' : 'stopped',
    lastUpdate: last.toISOString(),
    nextStep: running
      ? 'Handy checks every handyman’s paperwork and score each hour'
      : 'Nothing: every team tool stands at never',
    dueLabel: null,
    closes: 'Nothing: the record is kept for as long as handymen work',
    doneBy: `Handy recorded its latest team step, ${WHEN.format(last)}`,
    nextHolder: running ? 'Handy · team' : null,
    steps: [],
    lead: null,
    receipt: null,
  };
}

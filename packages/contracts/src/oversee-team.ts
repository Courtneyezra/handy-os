/**
 * Oversee's team read (HAO-2038): each working handyman's paperwork status and quality score as the
 * team skill last kept them, its `team.paperwork_status` and `team.quality_scored` events, and where
 * the skill's tools stand. It decides nothing and stores nothing. A status carries each paper's state,
 * never a document or a date on it; a score carries its number and how many jobs it read. The route
 * is the desk's alone (`desk.view_all`), the staff who manage handymen.
 */
import { z } from 'zod';
import { AGENT_TOOLS, AUTONOMY_LEVELS } from './agent-tools';
import { PAPERWORK_ITEMS, PAPERWORK_STATES, QUALITY_BANDS } from './team';

const text = z.string().min(1);
const iso = z.iso.datetime({ offset: true });

export const OverseeTeamMember = z.strictObject({
  partyId: z.uuid(),
  name: text,
  /** The status last kept, or null while the skill has not checked him. */
  paperwork: z
    .strictObject({
      status: z.enum(PAPERWORK_STATES),
      items: z.array(z.strictObject({ item: z.enum(PAPERWORK_ITEMS), state: z.enum(PAPERWORK_STATES) })),
      keptAt: iso,
    })
    .nullable(),
  /**
   * The score last kept, or null while he has had none. `stands` is false once the skill no longer
   * keeps it (`scoreStands`): it is then his last score, not his score now.
   */
  quality: z
    .strictObject({
      score: z.number().int().min(0).max(100),
      band: z.enum(QUALITY_BANDS),
      jobs: z.number().int().min(0),
      scoredAt: iso,
      stands: z.boolean(),
    })
    .nullable(),
});
export type OverseeTeamMember = z.infer<typeof OverseeTeamMember>;

export const OverseeTeam = z.strictObject({
  business: z.uuid(),
  /** Each of the team skill's tools and its level: `never` stands it down. */
  tools: z.array(z.strictObject({ tool: z.enum(AGENT_TOOLS), level: z.enum(AUTONOMY_LEVELS) })),
  /** Every working handyman, by name. */
  members: z.array(OverseeTeamMember),
});
export type OverseeTeam = z.infer<typeof OverseeTeam>;

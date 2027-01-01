/**
 * The team skill's record of the fixture handymen, written as the skill writes it: its actor, its
 * events and payloads from its own `paperworkOf` and `qualityOf`, over invented facts. Every working
 * handyman has a status, two of them not clear, and three have a score, so Oversee's Team record has a
 * whole team to show.
 */
import { paperworkOf, qualityOf, type PaperworkFacts, type QualityFacts } from '@handy-os/contracts';
import { appendEvent, withBusiness, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { TEAM_ACTOR, teamMembers } from '@handy-os/orchestration';

const IN_ORDER: PaperworkFacts = { insuredUntil: '2027-10-01', gasCard: null, taxProfile: true, cis: true };

export async function seedTeamFixtures(
  db: Database,
  business: SeededBusiness,
  handymen: { sam: string; robin: string; diary: string },
  now: Date,
) {
  const today = now.toISOString().slice(0, 10);
  const papers = new Map<string, PaperworkFacts>([
    [handymen.robin, { ...IN_ORDER, insuredUntil: '2026-10-20' }],
    [handymen.diary, { ...IN_ORDER, cis: false }],
  ]);
  const scores = new Map<string, QualityFacts>([
    [handymen.sam, { jobs: 12, happy: 11, notHappy: 0, complaints: 0, failedChecks: 1 }],
    [handymen.robin, { jobs: 5, happy: 4, notHappy: 1, complaints: 0, failedChecks: 0 }],
    [handymen.diary, { jobs: 4, happy: 2, notHappy: 1, complaints: 1, failedChecks: 0 }],
  ]);
  await withBusiness(db, business, async (scope) => {
    for (const { partyId } of await teamMembers(scope)) {
      const reading = paperworkOf(papers.get(partyId) ?? IN_ORDER, today);
      await appendEvent(scope, {
        type: 'team.paperwork_status',
        actor: TEAM_ACTOR,
        subjectId: partyId,
        partyId,
        payload: { status: reading.status, items: reading.items.map(({ item, state }) => ({ item, state })) },
        idempotencyKey: `e2e:team:status:${partyId}`,
        occurredAt: now,
      });
      const facts = scores.get(partyId);
      const quality = facts && qualityOf(facts);
      if (!facts || quality?.score == null || !quality.band) continue;
      await appendEvent(scope, {
        type: 'team.quality_scored',
        actor: TEAM_ACTOR,
        subjectId: partyId,
        partyId,
        payload: { score: quality.score, band: quality.band, jobs: facts.jobs },
        idempotencyKey: `e2e:team:score:${partyId}`,
        occurredAt: now,
      });
    }
  });
}

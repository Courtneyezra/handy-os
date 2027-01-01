/**
 * The team skill's two signed journeys, played from the files under packages/evals/journeys as written
 * by the team fixture's door: the worker's own clock and the real gate, with fake providers. The door
 * reads what the skill recorded and what the provider sent the handyman; the models play no part.
 *
 * Intent: HAO-1113's team skill (piece 6) and HAO-1128's ticked feedback and quality score: a signed
 * journey for each thing the skill does with no person.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFakeProviders } from '@handy-os/comms/testing';
import { createTestDatabase, seedTestBusinesses, type TestDatabase } from '@handy-os/db/testing';
import { loadJourneys, playJourney, type BeatObservation, type JourneyDoor } from '@handy-os/evals';
import { runTeam } from './team';
import { teamFixtures } from './team-fixtures';

const DAY = 24 * 60 * 60_000;
const TOOL_OF_EVENT = {
  'team.paperwork_status': 'keep_paperwork_status',
  'team.paperwork_asked': 'ask_for_paperwork',
  'team.quality_scored': 'score_handyman',
  'team.feedback_given': 'give_feedback',
} as const;

const { journeys } = loadJourneys();
const team = ['team-paperwork-kept', 'team-quality-feedback'].map((id) =>
  journeys.find((journey) => journey.id === id)!,
);

describe('the team skill’s signed journeys', () => {
  it('are in the catalogue', () => {
    expect(team.every(Boolean)).toBe(true);
  });

  describe.each(team.map((journey) => [journey.id, journey] as const))('%s', (_id, journey) => {
    let t: TestDatabase;
    beforeAll(async () => {
      t = await createTestDatabase();
    }, 120_000);
    afterAll(() => t.close());

    it('plays as signed', async () => {
      const business = (await seedTestBusinesses(t.db)).first;
      const providers = createFakeProviders();
      let clock = new Date('2027-03-01T10:00:00Z');
      const fixtures = teamFixtures(t, business, () => clock);
      const lastOf = async (type: string) =>
        (
          await t.admin<{ payload: Record<string, unknown> }>(
            `select payload from events where business_id = $1 and type = $2 and actor = 'system:team' order by seq desc limit 1`,
            [business.businessId, type],
          )
        )[0]?.payload;

      const door: JourneyDoor = {
        prepare: async () => undefined,
        play: async (beat) => {
          if (beat.do === 'team_insurance_ends')
            await fixtures.insuredUntil(
              new Date(clock.getTime() + beat.days * DAY).toISOString().slice(0, 10),
            );
          if (beat.do === 'team_handyman_writes') {
            clock = new Date(clock.getTime() + (beat.daysLater ?? 0) * DAY);
            await fixtures.handymanWrites(clock);
          }
          if (beat.do === 'team_jobs_completed') {
            // Spread over the last 90 days, newest first, so every one is inside the window.
            let ago = 5;
            for (let i = 0; i < beat.happy; i++, ago += 10)
              await fixtures.completed(ago, { verdict: 'happy', byCustomer: true });
            for (let i = 0; i < beat.notHappy; i++, ago += 10)
              await fixtures.completed(ago, { verdict: 'not_happy', byCustomer: true });
            for (let i = 0; i < beat.complaints; i++) await fixtures.complaintPassed(2);
          }
          if (beat.do === 'team_wake') {
            clock = new Date(clock.getTime() + (beat.daysLater ?? 0) * DAY);
            const pass = await runTeam(t.db, business, { gate: { providers } }, { now: clock });
            expect(pass.failed).toBe(0);
          }
          const acted = await t.admin<{ type: keyof typeof TOOL_OF_EVENT }>(
            `select distinct type from events where business_id = $1 and actor = 'system:team'`,
            [business.businessId],
          );
          const score = await lastOf('team.quality_scored');
          return {
            received: [],
            channel: null,
            template: null,
            teamActed:
              acted
                .flatMap((row) => TOOL_OF_EVENT[row.type] ?? [])
                .sort()
                .join(',') || 'none',
            paperworkStatus:
              ((await lastOf('team.paperwork_status')) as { status?: string })?.status ?? 'none',
            qualityScore: (score as { score?: number } | undefined)?.score ?? null,
            handymanSends: providers.messaging.sent.filter((m) => m.to.includes(business.contractorPhone))
              .length,
          } as unknown as BeatObservation;
        },
      };
      const report = await playJourney(door, journey);
      expect(report.failures).toEqual([]);
    }, 180_000);
  });
});

/**
 * Intent: HAO-1300's growth drafter words what code chose. A provider failure comes back from the model
 * layer as a result, and it must reach the queue as an error so the week is retried; a refusal is no
 * draft this week; and the prompt carries labelled numbers, never the job ids behind them.
 */
import { describe, expect, it } from 'vitest';
import {
  GROWTH_TRADE_JOBS,
  OFFER_NAME_WORDS,
  type GrowthCampaignBrief,
  type GrowthOfferBrief,
  type GrowthPageBrief,
} from '@handy-os/contracts';
import { modelGrowthDrafter } from './growth-drafter';
import { FakeModelClient } from './models/clients';

const JOB = '3f1c0e57-6a5e-4f55-9d3b-0d3c3a1f9e11';
const brief: GrowthPageBrief = {
  trade: 'plumbing',
  jobs: [...GROWTH_TRADE_JOBS.plumbing!],
  city: 'Nottingham',
  places: ['Beeston'],
  figures: [{ source: 'paid_jobs_by_page', label: 'Paid jobs from plumbing pages', value: 3, jobIds: [JOB] }],
  turnedDown: ['The founder turned down the page for painting in Derby'],
};
const words = { lead: ['blocked sinks and basins', 'dripping and leaking taps'] };

describe('the growth drafter', () => {
  it('throws on a provider failure so the queue retries the week', async () => {
    const client = new FakeModelClient({ specialist: () => ({ error: 'provider down', status: 503 }) });
    await expect(modelGrowthDrafter(client).draftPage(brief)).rejects.toThrow(/provider failed/);
  });

  it('writes nothing, without an error, when the model declines', async () => {
    const client = new FakeModelClient({ specialist: () => ({ refused: true }) });
    expect(await modelGrowthDrafter(client).draftPage(brief)).toBeNull();
  });

  it('chooses what the page leads with from the trade’s reviewed work, and sends the model no job id', async () => {
    const client = new FakeModelClient({ specialist: () => words });
    const page = await modelGrowthDrafter(client).draftPage(brief);
    expect(page).toEqual(words);
    expect(client.calls[0]!.user).toContain('dripping and leaking taps');
    expect(client.calls[0]!.user).not.toContain(JOB);
    expect(client.calls[0]!.user).toContain('Paid jobs from plumbing pages');
  });

  it('asks the model only for an offer’s name, from the words an offer name may use, and sends no earlier name', async () => {
    const offerBrief: GrowthOfferBrief = {
      startDay: '2027-01-04',
      endDay: '2027-01-17',
      figures: [
        { source: 'diary_room', label: 'Free handyman days on the offer’s dates', value: 9, jobIds: [] },
      ],
      turnedDown: [],
    };
    const client = new FakeModelClient({ specialist: () => ({ name: 'Frosty catch-up jobs' }) });
    const offer = await modelGrowthDrafter(client).draftOffer(offerBrief);
    // Only a name comes back: the words around it, the dates and the gift are code's.
    expect(offer).toEqual({ name: 'Frosty catch-up jobs' });
    const sent = JSON.parse(client.calls[0]!.user) as Record<string, unknown>;
    expect(Object.keys(sent).sort()).toEqual(['endDay', 'figures', 'nameWords', 'startDay', 'turnedDown']);
    expect(sent.nameWords).toEqual(OFFER_NAME_WORDS);
  });

  // HAO-2138: the campaign brief's words come from the model, and the prompt carries no job id.
  describe('a campaign brief', () => {
    const campaign: GrowthCampaignBrief = {
      month: '2027-02',
      angles: [
        {
          source: 'paid_jobs_by_trade',
          trade: 'plumbing',
          work: ['dripping and leaking taps'],
          figure: { label: 'Paid jobs for plumbing', value: 4 },
        },
        {
          source: 'diary_room',
          trade: 'painting',
          work: ['painting walls and ceilings'],
          figure: { label: 'Free painting days', value: 6 },
        },
        {
          source: 'live_offer',
          trade: null,
          work: [],
          figure: { label: 'Days left of the live offer', value: 14 },
        },
      ],
      rivals: [{ advertiser: 'Castle Handyman Services', words: 'Odd jobs sorted this week.' }],
      turnedDown: [],
    };
    const wording = {
      angles: [
        {
          headline: 'Taps fixed this week',
          lines: ['A vetted plumber comes to you.', 'Tell us what drips.'],
        },
        { headline: 'Walls freshened up', lines: ['Rooms painted tidily.', 'Tell us which rooms.'] },
        { headline: 'One small job on us', lines: ['Book a job over {minimum}.', 'Ends soon.'] },
      ],
    };

    it('sends the angles, the rivals’ words and what was turned down, and returns the model’s words', async () => {
      const client = new FakeModelClient({ specialist: () => wording });
      expect(await modelGrowthDrafter(client).draftCampaign!(campaign)).toEqual(wording);
      const sent = JSON.parse(client.calls[0]!.user) as { angles: unknown[]; rivals: unknown[] };
      expect(sent.angles).toHaveLength(3);
      expect(client.calls[0]!.user).toContain('Odd jobs sorted this week.');
    });

    it('throws on a provider failure and writes nothing, without an error, when the model declines', async () => {
      const down = new FakeModelClient({ specialist: () => ({ error: 'provider down', status: 503 }) });
      await expect(modelGrowthDrafter(down).draftCampaign!(campaign)).rejects.toThrow(/provider failed/);
      const refused = new FakeModelClient({ specialist: () => ({ refused: true }) });
      expect(await modelGrowthDrafter(refused).draftCampaign!(campaign)).toBeNull();
    });
  });
});

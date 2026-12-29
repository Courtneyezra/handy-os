/**
 * Intent: HAO-1300's growth drafter words what code chose. A provider failure comes back from the model
 * layer as a result, and it must reach the queue as an error so the week is retried; a refusal is no
 * draft this week; and the prompt carries labelled numbers, never the job ids behind them.
 */
import { describe, expect, it } from 'vitest';
import { OFFER_NAME_WORDS, type GrowthOfferBrief, type GrowthPageBrief } from '@handy-os/contracts';
import { modelGrowthDrafter } from './growth-drafter';
import { FakeModelClient } from './models/clients';

const JOB = '3f1c0e57-6a5e-4f55-9d3b-0d3c3a1f9e11';
const brief: GrowthPageBrief = {
  trade: 'plumbing',
  city: 'Nottingham',
  places: ['Beeston'],
  figures: [{ source: 'paid_jobs_by_page', label: 'Paid jobs from plumbing pages', value: 3, jobIds: [JOB] }],
  turnedDown: ['The founder turned down the page for painting in Derby'],
};
const words = {
  title: 'Plumbing repairs in Nottingham',
  metaDescription: 'Tidy repairs by a vetted handyman, quoted for the job and covered by {guarantee}.',
  intro: 'We put right plumbing faults in Nottingham homes, with the right parts for the job.',
  benefits: ['A vetted handyman', 'A tidy finish', 'Covered by {guarantee}'],
  sections: [{ heading: 'How a visit goes', body: 'We look, fix and clear up before we leave.' }],
  faq: [
    { q: 'Do you bring parts?', a: 'Yes, for the job you have.' },
    { q: 'How is a price given?', a: 'Each job is quoted for its own work.' },
    { q: 'Who does the work?', a: 'A handyman we have vetted.' },
  ],
};

describe('the growth drafter', () => {
  it('throws on a provider failure so the queue retries the week', async () => {
    const client = new FakeModelClient({ specialist: () => ({ error: 'provider down', status: 503 }) });
    await expect(modelGrowthDrafter(client).draftPage(brief)).rejects.toThrow(/provider failed/);
  });

  it('writes nothing, without an error, when the model declines', async () => {
    const client = new FakeModelClient({ specialist: () => ({ refused: true }) });
    expect(await modelGrowthDrafter(client).draftPage(brief)).toBeNull();
  });

  it('words the page for the trade and place code gave it, and sends the model no job id', async () => {
    const client = new FakeModelClient({ specialist: () => words });
    const page = await modelGrowthDrafter(client).draftPage(brief);
    expect(page).toMatchObject({ trade: 'plumbing', city: 'Nottingham', suburb: null, title: words.title });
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
});

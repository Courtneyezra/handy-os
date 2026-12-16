/**
 * Intent: HAO-1285, the 14 days to cancel are told to a homeowner or a customer nothing is known
 * about, and never to a landlord's page, whatever the quote's fears say.
 */
import { CANCELLATION_PERIOD_WORDS } from '@handy-os/contracts';
import { describe, expect, it } from 'vitest';
import { cancellationWordsFor } from './Sections';
import { EXPRESS_VIEW } from './express/fixtures';

const withFears = (fears: 'home' | 'neutral' | 'letting' | 'business', landlord?: object) =>
  ({
    ...EXPRESS_VIEW,
    landlord,
    quote: { ...EXPRESS_VIEW.quote!, presentation: { ...EXPRESS_VIEW.quote!.presentation, fears } },
  }) as unknown as Parameters<typeof cancellationWordsFor>[0];

describe('cancellationWordsFor', () => {
  it.each(['home', 'neutral'] as const)('gives the words on a %s page', (fears) => {
    expect(cancellationWordsFor(withFears(fears))).toBe(CANCELLATION_PERIOD_WORDS);
  });

  it.each(['letting', 'business'] as const)('gives nothing on a %s page', (fears) => {
    expect(cancellationWordsFor(withFears(fears))).toBeNull();
  });

  it('gives nothing on a landlord’s page even where the quote’s fears are a homeowner’s', () => {
    expect(cancellationWordsFor(withFears('home', { name: 'A landlord' }))).toBeNull();
  });
});

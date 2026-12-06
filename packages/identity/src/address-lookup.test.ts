/**
 * The Google Places adapter. Intent: piece 3 of the approved checkout plan. Typing lists up to five UK
 * addresses near the job, a pick gives the form's parts, Google is asked with the business's key from
 * the server, and a failure is one the page can fall back from that carries nothing typed. The answers
 * below are in Google's documented shape, with invented places.
 */
import { describe, expect, it } from 'vitest';
import { addressOfComponents, AddressLookupError, createGooglePlacesLookup } from './address-lookup';

const KEY = 'invented-maps-key';
const SESSION = '0b9d6a4e-3f0e-4d1a-9a47-6f1f2a6f9c11';
const TYPED = '7 Fiction R';

const prediction = (id: string, main: string, secondary: string) => ({
  placePrediction: {
    place: `places/${id}`,
    placeId: id,
    text: { text: `${main}, ${secondary}`, matches: [{ endOffset: 3 }] },
    structuredFormat: { mainText: { text: main }, secondaryText: { text: secondary } },
    types: ['street_address', 'geocode'],
  },
});
const component = (type: string, longText: string) => ({
  longText,
  shortText: longText,
  types: type === 'locality' ? ['locality', 'political'] : [type],
  languageCode: 'en-GB',
});

function google(answer: () => Response | Promise<Response>) {
  const asked: { url: string; init: RequestInit }[] = [];
  const lookup = createGooglePlacesLookup({
    apiKey: KEY,
    fetch: async (url, init) => {
      asked.push({ url: String(url), init: init! });
      return answer();
    },
  });
  return { asked, lookup };
}

describe('asking Google for suggestions', () => {
  it('asks for UK addresses near the job with the key in a header, and lists at most five', async () => {
    const { asked, lookup } = google(() =>
      Response.json({
        suggestions: [
          { queryPrediction: { text: { text: 'fiction near me' } } },
          ...[1, 2, 3, 4, 5, 6].map((n) => prediction(`place-${n}`, `${n} Fiction Row`, 'Nottingham, UK')),
        ],
      }),
    );
    const found = await lookup.suggest({
      input: TYPED,
      session: SESSION,
      near: { latitude: 52.95, longitude: -1.15 },
    });
    expect(found).toHaveLength(5);
    expect(found[0]).toEqual({ id: 'place-1', main: '1 Fiction Row', secondary: 'Nottingham, UK' });
    expect(asked[0]!.url).toBe('https://places.googleapis.com/v1/places:autocomplete');
    expect(asked[0]!.url).not.toContain(KEY);
    expect(new Headers(asked[0]!.init.headers).get('x-goog-api-key')).toBe(KEY);
    expect(JSON.parse(asked[0]!.init.body as string)).toMatchObject({
      input: TYPED,
      sessionToken: SESSION,
      includedRegionCodes: ['gb'],
      locationBias: { circle: { center: { latitude: 52.95, longitude: -1.15 }, radius: 5000 } },
    });
  });

  it('favours nowhere when the job has no place, and lists nothing when Google finds nothing', async () => {
    const { asked, lookup } = google(() => Response.json({}));
    expect(await lookup.suggest({ input: TYPED, session: SESSION, near: null })).toEqual([]);
    expect(JSON.parse(asked[0]!.init.body as string)).not.toHaveProperty('locationBias');
  });

  it.each([
    ['status 403', () => Response.json({ error: { message: `bad key ${KEY}` } }, { status: 403 })],
    ['not JSON', () => new Response('<html>', { status: 200 })],
    [
      'unreachable',
      () => {
        throw new TypeError(`fetch failed for ${TYPED}`);
      },
    ],
  ])('fails with only the step and "%s", nothing typed and no key', async (reason, answer) => {
    const { lookup } = google(answer);
    const failure = await lookup
      .suggest({ input: TYPED, session: SESSION, near: null })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AddressLookupError);
    expect((failure as Error).message).toBe(`the address provider did not answer suggest: ${reason}`);
    expect((failure as Error).cause).toBeUndefined();
  });

  it('gives up on an answer that does not come', async () => {
    const lookup = createGooglePlacesLookup({
      apiKey: KEY,
      timeoutMs: 20,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason));
        }),
    });
    await expect(lookup.suggest({ input: TYPED, session: SESSION, near: null })).rejects.toThrow(
      'did not answer suggest: unreachable',
    );
  });
});

describe('a picked suggestion', () => {
  it('is asked for its address components only, in the same session', async () => {
    const { asked, lookup } = google(() =>
      Response.json({
        addressComponents: [
          component('street_number', '7'),
          component('route', 'Fiction Row'),
          component('postal_town', 'Nottingham'),
          component('postal_code', 'NG1 1AA'),
          component('country', 'United Kingdom'),
        ],
      }),
    );
    expect(await lookup.address({ id: 'place-1', session: SESSION })).toEqual({
      line1: '7 Fiction Row',
      line2: '',
      town: 'Nottingham',
      postcode: 'NG1 1AA',
    });
    const url = new URL(asked[0]!.url);
    expect(url.pathname).toBe('/v1/places/place-1');
    expect(url.searchParams.get('sessionToken')).toBe(SESSION);
    expect(new Headers(asked[0]!.init.headers).get('x-goog-fieldmask')).toBe('addressComponents');
  });

  it('puts a flat above its street and a village above its post town, and takes no partial postcode', () => {
    expect(
      addressOfComponents([
        component('subpremise', 'Flat 2'),
        component('premise', 'Invented House'),
        component('street_number', '7'),
        component('route', 'Fiction Row'),
        component('locality', 'Little Sample'),
        component('postal_town', 'Nottingham'),
        component('postal_code_prefix', 'NG1'),
      ]),
    ).toEqual({
      line1: 'Flat 2, Invented House',
      line2: '7 Fiction Row, Little Sample',
      town: 'Nottingham',
      postcode: '',
    });
  });

  it('is no address when it names no street or building', () => {
    expect(addressOfComponents([component('postal_town', 'Nottingham')])).toBeNull();
    expect(addressOfComponents(undefined)).toBeNull();
  });
});

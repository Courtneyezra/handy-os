/**
 * ADDRESS LOOKUP: what a customer types, turned into addresses to pick from, and a pick turned into
 * the parts of an address. The provider is Google's Places API (New), asked from the server with the
 * business's own key: the key never reaches a page, and the provider never sees the customer's browser.
 *
 * Nothing here is kept or logged. A failure carries a status and the step, never what was typed, the
 * answer or the key.
 */
export interface AddressSuggestion {
  /** The provider's id for the place: what a pick names. */
  id: string;
  /** The first line as the provider words it, and where it is. */
  main: string;
  secondary: string;
}

/** An address in the parts the quote page's form takes. A part the provider does not hold is empty. */
export interface FoundAddress {
  line1: string;
  line2: string;
  town: string;
  postcode: string;
}

export interface AddressLookup {
  /** Up to five UK addresses matching what was typed, those nearest `near` favoured. */
  suggest(search: {
    input: string;
    session: string;
    near: { latitude: number; longitude: number } | null;
  }): Promise<AddressSuggestion[]>;
  /** The picked place's address, which ends the session. Null when what is held there is not one. */
  address(pick: { id: string; session: string }): Promise<FoundAddress | null>;
}

export class AddressLookupError extends Error {
  constructor(step: 'suggest' | 'address', reason: string) {
    super(`the address provider did not answer ${step}: ${reason}`);
    this.name = 'AddressLookupError';
  }
}

const PLACES = 'https://places.googleapis.com/v1';
/** Metres round the job: wide enough for a district, close enough that its streets come first. */
const NEAR_RADIUS_METRES = 5_000;
const MOST_SUGGESTIONS = 5;
/** The customer is typing: an answer later than this is no use to them. */
const TIMEOUT_MS = 4_000;

type Json = Record<string, unknown>;
const record = (value: unknown): Json => (value && typeof value === 'object' ? (value as Json) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function suggestionOf(value: unknown): AddressSuggestion | null {
  const prediction = record(record(value).placePrediction);
  const id = text(prediction.placeId);
  const format = record(prediction.structuredFormat);
  const main = text(record(format.mainText).text) || text(record(prediction.text).text);
  return id && main ? { id, main, secondary: text(record(format.secondaryText).text) } : null;
}

/**
 * Google's address components as a UK address is written: a flat or building name above the street, a
 * village above its post town. Null when it names no street or building.
 */
export function addressOfComponents(components: unknown): FoundAddress | null {
  const parts = list(components).map(record);
  const part = (type: string) => text(parts.find((p) => list(p.types).includes(type))?.longText);
  const building = [part('subpremise'), part('premise')].filter(Boolean).join(', ');
  const street = [part('street_number'), part('route')].filter(Boolean).join(' ');
  const line1 = building || street;
  if (!line1) return null;
  const town = part('postal_town') || part('locality');
  const locality = part('locality');
  const below = building ? street : '';
  const village = locality && locality !== town ? locality : '';
  const fit = (value: string, most: number) => value.slice(0, most).trim();
  return {
    line1: fit(line1, 120),
    line2: fit([below, village].filter(Boolean).join(', '), 120),
    town: fit(town, 80),
    // A partial postcode is only a `postal_code_prefix`, which is not read: she types it in full.
    postcode: fit(part('postal_code'), 10),
  };
}

export function createGooglePlacesLookup({
  apiKey,
  fetch: request = fetch,
  timeoutMs = TIMEOUT_MS,
}: {
  apiKey: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}): AddressLookup {
  const ask = async (step: 'suggest' | 'address', url: string, init: RequestInit): Promise<Json> => {
    let response: Response;
    try {
      response = await request(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw new AddressLookupError(step, 'unreachable');
    }
    if (!response.ok) throw new AddressLookupError(step, `status ${response.status}`);
    try {
      return record(await response.json());
    } catch {
      throw new AddressLookupError(step, 'not JSON');
    }
  };
  return {
    async suggest({ input, session, near }) {
      const answer = await ask('suggest', `${PLACES}/places:autocomplete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          input,
          sessionToken: session,
          includedRegionCodes: ['gb'],
          includedPrimaryTypes: ['street_address', 'premise', 'subpremise', 'route'],
          languageCode: 'en-GB',
          regionCode: 'gb',
          ...(near ? { locationBias: { circle: { center: near, radius: NEAR_RADIUS_METRES } } } : {}),
        }),
      });
      return list(answer.suggestions)
        .map(suggestionOf)
        .filter((found): found is AddressSuggestion => found !== null)
        .slice(0, MOST_SUGGESTIONS);
    },
    async address({ id, session }) {
      const query = new URLSearchParams({ sessionToken: session, languageCode: 'en-GB', regionCode: 'gb' });
      const answer = await ask('address', `${PLACES}/places/${encodeURIComponent(id)}?${query}`, {
        // Only the components: what the session is billed by, and all the form takes.
        headers: { 'x-goog-api-key': apiKey, 'x-goog-fieldmask': 'addressComponents' },
      });
      return addressOfComponents(answer.addressComponents);
    },
  };
}

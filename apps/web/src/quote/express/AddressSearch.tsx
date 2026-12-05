/**
 * The address form's search: what she types lists addresses near the job, asked through our own API
 * (the page loads nothing of Google's), and a pick fills the form for her to check. It saves nothing.
 *
 * Google's terms ask for the words "Google Maps" with its suggestions, untranslated.
 */
import {
  QUOTE_ADDRESS_SEARCH_MAX,
  QUOTE_ADDRESS_SEARCH_MIN,
  type QuoteAddressPicked,
  type QuoteAddressSuggestions,
} from '@handy-os/contracts';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { QuoteClient } from '../api';

type Suggestion = QuoteAddressSuggestions['suggestions'][number];

/** How long she has to stop typing before it is asked: each ask is paid for. */
export const SEARCH_PAUSE_MS = 300;

export function AddressSearch({
  client,
  near,
  autoFocus,
  onQuery,
  onNothing,
  onPicked,
  onUnfilled,
  onUnavailable,
}: {
  client: Required<Pick<QuoteClient, 'addressSearch' | 'addressPick'>>;
  /** The postcode held for the job, or null. */
  near: string | null;
  autoFocus: boolean;
  /** What is in the box, so that typing by hand can start from it. */
  onQuery: (query: string) => void;
  /** Whether the last search found nothing: the typed form then shows beneath. */
  onNothing: (nothing: boolean) => void;
  onPicked: (address: QuoteAddressPicked) => void;
  /** A suggestion was picked and its parts could not be fetched. */
  onUnfilled: (suggestion: Suggestion) => void;
  /** The search is not answering: the typed form takes over. */
  onUnavailable: () => void;
}) {
  const ids = useId();
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Suggestion[] | null>(null);
  const [active, setActive] = useState(-1);
  const [picking, setPicking] = useState(false);
  // One session per address entry: it starts with the first search and a pick ends it.
  const session = useRef('');
  const input = useRef<HTMLInputElement>(null);
  const handlers = useRef({ client, onNothing, onUnavailable });
  handlers.current = { client, onNothing, onUnavailable };

  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);

  const asked = query.trim();
  useEffect(() => {
    if (asked.length < QUOTE_ADDRESS_SEARCH_MIN) {
      setFound(null);
      handlers.current.onNothing(false);
      return;
    }
    let stale = false;
    const timer = setTimeout(() => {
      session.current ||= crypto.randomUUID();
      handlers.current.client.addressSearch({ input: asked, session: session.current }).then(
        ({ suggestions }) => {
          if (stale) return;
          setFound(suggestions);
          setActive(-1);
          handlers.current.onNothing(suggestions.length === 0);
        },
        () => {
          if (!stale) handlers.current.onUnavailable();
        },
      );
    }, SEARCH_PAUSE_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [asked]);

  const open = Boolean(found?.length) && !picking;
  const pick = async (suggestion: Suggestion) => {
    if (picking) return;
    setPicking(true);
    try {
      const address = await client.addressPick({ id: suggestion.id, session: session.current });
      onPicked(address);
    } catch {
      onUnfilled(suggestion);
    }
  };

  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    // Enter never submits the form from here: nothing has been picked yet.
    if (event.key === 'Enter') event.preventDefault();
    if (!open) return;
    const count = found!.length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((was) => (was < 0 ? (step > 0 ? 0 : count - 1) : (was + step + count) % count));
    } else if (event.key === 'Enter') {
      if (active < 0) setActive(0);
      else void pick(found![active]!);
    } else if (event.key === 'Escape') {
      // The list closes; the sheet around it, which also closes on Escape, stays.
      event.stopPropagation();
      setFound(null);
    }
  };

  const option = (index: number) => `${ids}-option-${index}`;
  return (
    <div className="ex-search">
      <div className="ex-field">
        <label htmlFor={`${ids}-input`}>{near ? `Search near ${near}` : 'Search for the address'}</label>
        <input
          ref={input}
          id={`${ids}-input`}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={`${ids}-list`}
          aria-autocomplete="list"
          aria-activedescendant={open && active >= 0 ? option(active) : undefined}
          autoComplete="off"
          spellCheck={false}
          maxLength={QUOTE_ADDRESS_SEARCH_MAX}
          placeholder="Start typing the address"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            onQuery(event.target.value);
          }}
          onKeyDown={onKey}
        />
      </div>
      <div className="ex-suggestions" hidden={!open}>
        <ul id={`${ids}-list`} role="listbox" aria-label="Addresses">
          {open &&
            found!.map((suggestion, index) => (
              <li
                key={suggestion.id}
                id={option(index)}
                role="option"
                aria-selected={index === active}
                // The box keeps the focus, so the phone's keyboard does not drop before the tap lands.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void pick(suggestion)}
              >
                <b>{suggestion.main}</b>
                {suggestion.secondary && <span>{suggestion.secondary}</span>}
              </li>
            ))}
        </ul>
        <p className="ex-google" translate="no">
          Google Maps
        </p>
      </div>
      <p className="ex-search-status" role="status">
        {picking ? 'Getting that address…' : found?.length === 0 ? 'No address found. Type it below.' : ''}
      </p>
    </div>
  );
}

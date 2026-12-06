/**
 * A home's file as the landlord and Ben edit it: where the stopcock, meters, fuse box, boiler and
 * alarms are, and an inventory. The two pages differ only in which routes carry the writes.
 */
import {
  HOME_PLACE_KINDS,
  HOME_PLACE_WORDS,
  itemWords,
  type HomeFileView,
  type HomePlaceKind,
} from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useApiClient } from '../api/hooks';

type Routes = {
  place: 'myHomeSetPlace' | 'deskHomeSetPlace';
  add: 'myHomeAddItem' | 'deskHomeAddItem';
  remove: 'myHomeRemoveItem' | 'deskHomeRemoveItem';
};

const NOT_SAVED = 'That was not saved. Try again.';

function PlaceRow({
  kind,
  file,
  save,
}: {
  kind: HomePlaceKind;
  file: HomeFileView;
  save: (kind: HomePlaceKind, where: string) => Promise<void>;
}) {
  const held = file.places.find((place) => place.kind === kind);
  const [where, setWhere] = useState(held?.where ?? '');
  const label = HOME_PLACE_WORDS[kind];
  return (
    <li className="hs-row" style={{ flexWrap: 'wrap', gap: 8 }}>
      <label style={{ flex: '1 1 14rem' }}>
        <span className="hs-tiny">{label}</span>
        <input
          className="hs-input"
          value={where}
          maxLength={300}
          placeholder="Not on file yet"
          onChange={(event) => setWhere(event.target.value)}
        />
      </label>
      <Button
        variant="ghost"
        size="sm"
        block={false}
        disabled={!where.trim() || where.trim() === (held?.where ?? '')}
        onClick={() => void save(kind, where.trim())}
        aria-label={`Save ${label}`}
      >
        Save
      </Button>
    </li>
  );
}

export function HomeFileEditor({
  file,
  params,
  routes,
  changes,
}: {
  file: HomeFileView;
  params: Record<string, string>;
  routes: Routes;
  changes: readonly ('myLandlord' | 'deskLandlord' | 'deskLandlords')[];
}) {
  const client = useApiClient();
  const queries = useQueryClient();
  const [said, setSaid] = useState<string | null>(null);
  const [item, setItem] = useState({ item: '', make: '', model: '', year: '' });
  const done = async (write: Promise<unknown>) => {
    setSaid(null);
    try {
      await write;
      await Promise.all(changes.map((key) => queries.invalidateQueries({ queryKey: [key] })));
    } catch {
      setSaid(NOT_SAVED);
    }
  };
  const year = item.year.trim() ? Number(item.year) : null;
  const yearOk = year === null || (Number.isInteger(year) && year >= 1900 && year <= 2100);
  return (
    <div className="hs-stack" aria-label="Home file">
      <ul className="hs-stack">
        {HOME_PLACE_KINDS.map((kind) => (
          <PlaceRow
            key={`${kind}:${file.places.find((place) => place.kind === kind)?.updatedAt ?? ''}`}
            kind={kind}
            file={file}
            save={(placeKind, where) => done(client.post(routes.place, params, { kind: placeKind, where }))}
          />
        ))}
      </ul>
      <h3 className="hs-tiny">Inventory</h3>
      {file.inventory.length > 0 ? (
        <ul className="hs-stack">
          {file.inventory.map((each) => (
            <li key={each.itemId} className="hs-row" style={{ gap: 8 }}>
              <span>{itemWords(each)}</span>
              <span style={{ marginLeft: 'auto' }}>
                <Button
                  variant="ghost"
                  size="sm"
                  block={false}
                  aria-label={`Remove ${each.item}`}
                  onClick={() =>
                    void done(client.post(routes.remove, { ...params, itemId: each.itemId }, {}))
                  }
                >
                  Remove
                </Button>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hs-tiny">Nothing listed yet.</p>
      )}
      <form
        className="hs-row"
        style={{ flexWrap: 'wrap', gap: 8 }}
        onSubmit={(event) => {
          event.preventDefault();
          if (!item.item.trim() || !yearOk) return;
          void done(
            client.post(routes.add, params, {
              item: item.item.trim(),
              make: item.make.trim(),
              model: item.model.trim(),
              year,
            }),
          ).then(() => setItem({ item: '', make: '', model: '', year: '' }));
        }}
      >
        {(['item', 'make', 'model', 'year'] as const).map((field) => (
          <label key={field} style={{ flex: field === 'year' ? '0 1 6rem' : '1 1 8rem' }}>
            <span className="hs-tiny">
              {field === 'item' ? 'Item' : field[0]!.toUpperCase() + field.slice(1)}
            </span>
            <input
              className="hs-input"
              value={item[field]}
              inputMode={field === 'year' ? 'numeric' : undefined}
              onChange={(event) => setItem({ ...item, [field]: event.target.value })}
            />
          </label>
        ))}
        <Button type="submit" size="sm" block={false} disabled={!item.item.trim() || !yearOk}>
          Add to inventory
        </Button>
      </form>
      {said && <p role="alert">{said}</p>}
    </div>
  );
}

/**
 * A home's file as the landlord and Ben edit it: where the stopcock, meters, fuse box, boiler and
 * alarms are, and an inventory with a photo of each item. The two pages differ only in which routes
 * carry the writes.
 */
import {
  HOME_ITEM_PHOTO_MAX_BYTES,
  HOME_ITEM_PHOTO_TYPES,
  HOME_PLACE_KINDS,
  HOME_PLACE_WORDS,
  itemWords,
  type HomeFileView,
  type HomePlaceKind,
} from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useState } from 'react';
import { useApiClient, usePost } from '../api/hooks';
import { uploadItemPhoto } from '../lib/files';

type Routes = {
  place: 'myHomeSetPlace' | 'deskHomeSetPlace';
  add: 'myHomeAddItem' | 'deskHomeAddItem';
  remove: 'myHomeRemoveItem' | 'deskHomeRemoveItem';
  photo: 'myHomePrepareItemPhoto' | 'deskHomePrepareItemPhoto';
};
type Changes = readonly ('myLandlord' | 'deskLandlord' | 'deskLandlords')[];

const NOT_SAVED = 'That was not saved. Try again.';

function PlaceRow({
  kind,
  file,
  params,
  route,
  changes,
}: {
  kind: HomePlaceKind;
  file: HomeFileView;
  params: Record<string, string>;
  route: Routes['place'];
  changes: Changes;
}) {
  const held = file.places.find((place) => place.kind === kind);
  const [where, setWhere] = useState(held?.where ?? '');
  const [note, setNote] = useState(held?.note ?? '');
  const save = usePost(route, params, changes);
  const label = HOME_PLACE_WORDS[kind];
  const unchanged = where.trim() === (held?.where ?? '') && note.trim() === (held?.note ?? '');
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
      <label style={{ flex: '1 1 10rem' }}>
        <span className="hs-tiny">Note on {label.toLowerCase()}</span>
        <input
          className="hs-input"
          value={note}
          maxLength={300}
          placeholder="For example, key in the meter box"
          onChange={(event) => setNote(event.target.value)}
        />
      </label>
      <Button
        variant="ghost"
        size="sm"
        block={false}
        disabled={!where.trim() || unchanged || save.isPending}
        onClick={() => save.mutate({ kind, where: where.trim(), note: note.trim() })}
        aria-label={`Save ${label}`}
      >
        Save
      </Button>
      {save.isError && <p role="alert">{NOT_SAVED}</p>}
    </li>
  );
}

function RemoveButton({
  itemId,
  item,
  params,
  route,
  changes,
}: {
  itemId: string;
  item: string;
  params: Record<string, string>;
  route: Routes['remove'];
  changes: Changes;
}) {
  const remove = usePost(route, { ...params, itemId }, changes);
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        block={false}
        disabled={remove.isPending}
        aria-label={`Remove ${item}`}
        onClick={() => remove.mutate({})}
      >
        Remove
      </Button>
      {remove.isError && <p role="alert">{NOT_SAVED}</p>}
    </>
  );
}

const BLANK = { item: '', make: '', model: '', year: '' };

function AddItem({
  params,
  routes,
  changes,
}: {
  params: Record<string, string>;
  routes: Routes;
  changes: Changes;
}) {
  const client = useApiClient();
  const add = usePost(routes.add, params, changes);
  const [item, setItem] = useState(BLANK);
  const [photo, setPhoto] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState(0);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const year = item.year.trim() ? Number(item.year) : null;
  const yearOk = year === null || (Number.isInteger(year) && year >= 1900 && year <= 2100);
  const photoOk =
    photo === null ||
    ((HOME_ITEM_PHOTO_TYPES as readonly string[]).includes(photo.type.toLowerCase()) &&
      photo.size <= HOME_ITEM_PHOTO_MAX_BYTES);
  const submit = async () => {
    if (!item.item.trim() || !yearOk || !photoOk || sending) return;
    setSending(true);
    setFailed(false);
    try {
      const photoDocumentId = photo ? await uploadItemPhoto(client, routes.photo, params, photo) : null;
      await add.mutateAsync({
        item: item.item.trim(),
        make: item.make.trim(),
        model: item.model.trim(),
        year,
        photoDocumentId,
      });
      setItem(BLANK);
      setPhoto(null);
      setFileKey((key) => key + 1);
    } catch {
      setFailed(true);
    } finally {
      setSending(false);
    }
  };
  return (
    <form
      className="hs-row"
      style={{ flexWrap: 'wrap', gap: 8 }}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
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
      <label style={{ flex: '1 1 12rem' }}>
        <span className="hs-tiny">Photo (optional)</span>
        <input
          key={fileKey}
          className="hs-input"
          type="file"
          accept={HOME_ITEM_PHOTO_TYPES.join(',')}
          onChange={(event) => setPhoto(event.target.files?.[0] ?? null)}
        />
      </label>
      <Button
        type="submit"
        size="sm"
        block={false}
        disabled={!item.item.trim() || !yearOk || !photoOk || sending}
      >
        {sending ? 'Adding' : 'Add to inventory'}
      </Button>
      {!photoOk && <p role="alert">Use a JPEG, PNG or WebP photo under 10 MB.</p>}
      {failed && <p role="alert">{NOT_SAVED}</p>}
    </form>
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
  changes: Changes;
}) {
  return (
    <div className="hs-stack" aria-label="Home file">
      <ul className="hs-stack">
        {HOME_PLACE_KINDS.map((kind) => (
          <PlaceRow
            key={`${kind}:${file.places.find((place) => place.kind === kind)?.updatedAt ?? ''}`}
            kind={kind}
            file={file}
            params={params}
            route={routes.place}
            changes={changes}
          />
        ))}
      </ul>
      <h3 className="hs-tiny">Inventory</h3>
      {file.inventory.length > 0 ? (
        <ul className="hs-stack">
          {file.inventory.map((each) => (
            <li key={each.itemId} className="hs-row" style={{ gap: 8 }}>
              {each.photoUrl && (
                <img src={each.photoUrl} alt={`Photo of ${each.item}`} width={48} height={48} />
              )}
              <span>{itemWords(each)}</span>
              <span style={{ marginLeft: 'auto' }}>
                <RemoveButton
                  itemId={each.itemId}
                  item={each.item}
                  params={params}
                  route={routes.remove}
                  changes={changes}
                />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hs-tiny">Nothing listed yet.</p>
      )}
      <AddItem params={params} routes={routes} changes={changes} />
    </div>
  );
}

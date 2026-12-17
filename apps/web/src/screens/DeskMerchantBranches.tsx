/**
 * Ben's list of merchant branches: where a job's parts are collected. A branch with its postcode, the
 * hour it opens and whether it counts; the nearest open one to a handyman's way is chosen for each
 * list. Changing one does not touch lists already made.
 */
import { MATERIAL_SUPPLIERS, MATERIAL_SUPPLIER_NAMES, type MerchantBranchView } from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useState } from 'react';
import { refusalOf, usePost, useRoute } from '../api/hooks';
import { Muted, PageTitle, Section } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';

const REFUSALS: Record<string, string> = {
  unplaced: 'That postcode is not one we can place. Give its latitude and longitude too.',
  duplicate: 'This merchant already has a branch with that name.',
};

function BranchForm({ branch, onDone }: { branch: MerchantBranchView | null; onDone: () => void }) {
  const save = usePost('deskMerchantBranchSave', {}, ['deskMerchantBranches']);
  const [merchant, setMerchant] = useState<MerchantBranchView['merchant']>(branch?.merchant ?? 'screwfix');
  const [name, setName] = useState(branch?.name ?? '');
  const [postcode, setPostcode] = useState(branch?.postcode ?? '');
  const [opensAt, setOpensAt] = useState(branch?.opensAt ?? '07:00');
  const [active, setActive] = useState(branch?.active ?? true);
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  const point =
    latitude.trim() && longitude.trim()
      ? { latitude: Number(latitude), longitude: Number(longitude) }
      : undefined;
  return (
    <form
      className="hs-stack"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate(
          { ...(branch ? { id: branch.id } : {}), merchant, name, postcode, opensAt, active, point },
          { onSuccess: onDone },
        );
      }}
    >
      <label>
        Merchant
        <select value={merchant} onChange={(event) => setMerchant(event.target.value as typeof merchant)}>
          {MATERIAL_SUPPLIERS.map((supplier) => (
            <option key={supplier} value={supplier}>
              {MATERIAL_SUPPLIER_NAMES[supplier]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Branch name
        <input value={name} onChange={(event) => setName(event.target.value)} required />
      </label>
      <label>
        Postcode
        <input value={postcode} onChange={(event) => setPostcode(event.target.value)} required />
      </label>
      <label>
        Opens at
        <input
          value={opensAt}
          onChange={(event) => setOpensAt(event.target.value)}
          pattern="[0-2][0-9]:[0-5][0-9]"
          required
        />
      </label>
      <label>
        Latitude (only if the postcode is not placed)
        <input value={latitude} onChange={(event) => setLatitude(event.target.value)} inputMode="decimal" />
      </label>
      <label>
        Longitude
        <input value={longitude} onChange={(event) => setLongitude(event.target.value)} inputMode="decimal" />
      </label>
      <label>
        <input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} />{' '}
        Counts when choosing a branch
      </label>
      {save.isError && (
        <p role="alert">{REFUSALS[refusalOf(save.error) ?? ''] ?? 'That did not save. Try again.'}</p>
      )}
      <div className="hs-row">
        <Button block={false} size="sm" type="submit" disabled={save.isPending}>
          Save branch
        </Button>
        <Button block={false} size="sm" variant="ghost" type="button" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function DeskMerchantBranches() {
  const branches = useRoute('deskMerchantBranches');
  const [editing, setEditing] = useState<MerchantBranchView | 'new' | null>(null);
  return (
    <>
      <PageTitle
        title="Merchant branches"
        about="Where each merchant's parts are collected. A job's list names the nearest branch open by the handyman's start."
      />
      <Section title="Branches">
        {branches.isPending ? (
          <Loading label="Loading the branches" />
        ) : branches.isError ? (
          <Failed what="the branches" onRetry={() => void branches.refetch()} />
        ) : (
          <ul className="hs-stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {branches.data.branches.map((branch) => (
              <li
                key={branch.id}
                className="hs-card hs-stack"
                aria-label={`${branch.merchantName} ${branch.name}`}
              >
                <b>
                  {branch.merchantName}, {branch.name}
                </b>
                <Muted>
                  {branch.postcode} · opens {branch.opensAt}
                  {branch.active ? '' : ' · not counted'}
                </Muted>
                <div>
                  <Button block={false} size="sm" variant="ghost" onClick={() => setEditing(branch)}>
                    Change
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {editing ? (
          <BranchForm
            key={editing === 'new' ? 'new' : editing.id}
            branch={editing === 'new' ? null : editing}
            onDone={() => setEditing(null)}
          />
        ) : (
          <Button block={false} size="sm" onClick={() => setEditing('new')}>
            Add a branch
          </Button>
        )}
      </Section>
    </>
  );
}

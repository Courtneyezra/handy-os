/**
 * One landlord: their homes, who rents each and its visits, the repairs there, Ben's notes, and the link to
 * their own form. A tenant moving out is recorded here; they are then an ordinary customer.
 */
import type { LandlordHome, LandlordLinkView, LandlordView } from '@handy-os/contracts';
import { Button, Chip } from '@handy-os/ui';
import { useState } from 'react';
import { Link } from 'wouter';
import { refusalOf, usePost, useRoute } from '../api/hooks';
import { AddHomeForm, PasteHomesForm, PersonFields, refusalWords } from '../landlord/HomeForms';
import { STAGE_LABELS } from '../lib/format';
import { Muted, PageTitle, Section } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { DeskHomeVisits } from './DeskHomeVisits';
import { DeskTabs } from './DeskTabs';
import { phoneWords } from './DeskHandymen';
import { dayOf, lastSpokeWords, ringWords } from './landlordWords';

const CHANGES = ['deskLandlord', 'deskLandlords'] as const;
const NOT_SAVED = 'That was not saved. Try again.';
const wordsFor = (error: unknown) => refusalWords(refusalOf(error), NOT_SAVED);

type Tenant = LandlordHome['tenants'][number];

function TenantRow({ tenant }: { tenant: Tenant }) {
  const out = usePost('deskMoveOut', { tenancyId: tenant.tenancyId }, CHANGES);
  const [sure, setSure] = useState(false);
  return (
    <li className="hs-stack">
      <div className="hs-row" style={{ flexWrap: 'wrap' }}>
        <b>{tenant.name}</b>
        {tenant.mobile && <span className="hs-tiny">{phoneWords(tenant.mobile)}</span>}
        <Chip tone={tenant.welcomedAt ? 'g' : 's'}>
          {tenant.welcomedAt ? `Welcomed ${dayOf(tenant.welcomedAt)}` : 'Welcome not sent yet'}
        </Chip>
        <span style={{ marginLeft: 'auto' }}>
          <Button
            variant={sure ? 'red' : 'ghost'}
            size="sm"
            block={false}
            busy={out.isPending}
            onClick={() => (sure ? out.mutate({}) : setSure(true))}
          >
            {sure ? `Yes, ${tenant.name} has moved out` : 'Moved out'}
          </Button>
        </span>
      </div>
      {out.isError && <p role="alert">{NOT_SAVED}</p>}
    </li>
  );
}

function AddTenant({ landlordId, home }: { landlordId: string; home: LandlordHome }) {
  const add = usePost('deskAddTenant', { landlordId, propertyId: home.propertyId }, CHANGES);
  const [who, setWho] = useState({ name: '', mobile: '' });
  const [said, setSaid] = useState<string | null>(null);
  const submit = () => {
    if (!who.name.trim() || !who.mobile.trim()) return setSaid("Give the tenant's name and phone number.");
    setSaid(null);
    void add
      .mutateAsync({ name: who.name.trim(), mobile: who.mobile.trim() })
      .then(() => {
        setSaid(`${who.name.trim()} added.`);
        setWho({ name: '', mobile: '' });
      })
      .catch((error: unknown) => setSaid(wordsFor(error)));
  };
  return (
    <details>
      <summary>Add a tenant</summary>
      <form
        className="hs-stack"
        noValidate
        aria-label={`Add a tenant to ${home.address}`}
        onSubmit={(event) => {
          event.preventDefault();
          if (!add.isPending) submit();
        }}
      >
        <PersonFields nameLabel="Tenant's name" phoneLabel="Tenant's phone" row={who} onChange={setWho} />
        <Button variant="dark" type="submit" busy={add.isPending}>
          Save tenant
        </Button>
        {said && <p role="status">{said}</p>}
      </form>
    </details>
  );
}

function Home({ view, home, canManage }: { view: LandlordView; home: LandlordHome; canManage: boolean }) {
  return (
    <li className="hs-card hs-stack">
      <b>{home.address}</b>
      {home.ownerName && <p className="hs-tiny">Owner: {home.ownerName}</p>}
      {home.tenants.length ? (
        <ul aria-label={`Tenants at ${home.address}`} className="hs-stack">
          {home.tenants.map((tenant) =>
            canManage ? (
              <TenantRow key={tenant.tenancyId} tenant={tenant} />
            ) : (
              <li key={tenant.tenancyId}>{tenant.name}</li>
            ),
          )}
        </ul>
      ) : (
        <Muted>No tenant now</Muted>
      )}
      {home.movedOut.length > 0 && (
        <details>
          <summary>Moved out</summary>
          {home.movedOut.map((gone) => (
            <p key={gone.tenancyId} className="hs-tiny hs-mut">
              {gone.name}, {dayOf(gone.endedAt)}
            </p>
          ))}
        </details>
      )}
      {canManage && <AddTenant landlordId={view.landlordId} home={home} />}
      <DeskHomeVisits visits={home.visits} address={home.address} canManage={canManage} />
    </li>
  );
}

function AddHomes({ view }: { view: LandlordView }) {
  const params = { landlordId: view.landlordId };
  const home = usePost('deskAddHome', params, CHANGES);
  const list = usePost('deskAddHomeList', params, CHANGES);
  const manager = view.kind === 'manager';
  return (
    <>
      <details className="hs-card">
        <summary>Add a home</summary>
        <AddHomeForm
          manager={manager}
          primary="dark"
          secondary="ghost"
          pending={home.isPending}
          onSave={(request) =>
            home.mutateAsync(request).then(
              () => ({ saved: true, said: 'Home saved.' }),
              (error: unknown) => ({ saved: false, said: wordsFor(error) }),
            )
          }
        />
      </details>
      <details className="hs-card">
        <summary>Paste a list of homes</summary>
        <PasteHomesForm
          manager={manager}
          primary="dark"
          pending={list.isPending}
          onSave={(text) => list.mutateAsync({ text }).catch(wordsFor)}
        />
      </details>
    </>
  );
}

function FormLink({ view }: { view: LandlordView }) {
  const make = usePost('deskLandlordLink', { landlordId: view.landlordId }, CHANGES);
  const [link, setLink] = useState<LandlordLinkView | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const ask = (send: boolean) => {
    setSaid(null);
    void make
      .mutateAsync({ send })
      .then(setLink)
      .catch((error: unknown) =>
        setSaid(
          refusalOf(error) === 'no_app_address'
            ? 'This system has no web address set up, so no link can be made.'
            : 'No link was made. Try again.',
        ),
      );
  };
  return (
    <Section title="Their own form">
      <div className="hs-card hs-stack">
        <Muted>
          A link where {view.name} adds homes and tenants themselves.{' '}
          {view.linkExpiresAt
            ? `One is open until ${dayOf(view.linkExpiresAt)}; making another closes it.`
            : 'None is open now.'}
        </Muted>
        <div className="hs-stack">
          <Button variant="dark" busy={make.isPending} onClick={() => ask(true)}>
            Text them a new link
          </Button>
          <Button variant="ghost" disabled={make.isPending} onClick={() => ask(false)}>
            Just show a new link
          </Button>
        </div>
        {link && (
          <div className="hs-stack" role="status">
            <p>
              {link.sent === null
                ? 'Copy this link to them.'
                : link.sent
                  ? 'Texted to them. It is also here to copy.'
                  : 'The text did not go. Copy this link to them.'}
            </p>
            <input
              className="hs-field"
              readOnly
              aria-label="Link to their form"
              value={link.url}
              onFocus={(event) => event.target.select()}
            />
          </div>
        )}
        {said && <p role="alert">{said}</p>}
      </div>
    </Section>
  );
}

function Notes({ view, canManage }: { view: LandlordView; canManage: boolean }) {
  const save = usePost('deskLandlordNote', { landlordId: view.landlordId }, CHANGES);
  const [text, setText] = useState('');
  const [spoke, setSpoke] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const submit = () => {
    if (!text.trim()) return setSaid('Write the note first.');
    setSaid(null);
    void save
      .mutateAsync({ text: text.trim(), spoke })
      .then(() => {
        setText('');
        setSpoke(false);
      })
      .catch(() => setSaid(NOT_SAVED));
  };
  return (
    <Section title="Your notes">
      {canManage && (
        <form
          className="hs-card hs-stack"
          noValidate
          aria-label="Add a note"
          onSubmit={(event) => {
            event.preventDefault();
            if (!save.isPending) submit();
          }}
        >
          <label className="hs-stack">
            Note
            <textarea
              className="hs-field"
              rows={3}
              maxLength={2000}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          <label className="hs-row">
            <input type="checkbox" checked={spoke} onChange={(event) => setSpoke(event.target.checked)} />I
            spoke to them
          </label>
          <Button variant="dark" type="submit" busy={save.isPending}>
            Save note
          </Button>
          {said && <p role="status">{said}</p>}
        </form>
      )}
      {view.notes.length > 0 && (
        <ul aria-label="Notes" className="hs-stack">
          {view.notes.map((note) => (
            <li key={note.noteId} className="hs-card hs-stack">
              <p>{note.text}</p>
              <p className="hs-tiny hs-mut">
                {dayOf(note.at)}
                {note.spoke && ' · spoke to them'}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function DeskLandlord({ landlordId, canManage }: { landlordId: string; canManage: boolean }) {
  const read = useRoute('deskLandlord', { landlordId });

  if (read.isPending) return <Loading label="Loading the landlord" />;
  if (read.isError) return <Failed what="this landlord" onRetry={() => void read.refetch()} />;
  const view = read.data;

  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <Link href="/desk/landlords">All landlords</Link>
      <PageTitle
        title={view.name}
        about={[
          view.kind === 'manager' ? 'Manager' : 'Landlord',
          view.mobile ? phoneWords(view.mobile) : null,
          `joined ${dayOf(view.joinedAt)}`,
        ]
          .filter(Boolean)
          .join(' · ')}
      />
      <p role="status" className="hs-row" style={{ flexWrap: 'wrap' }}>
        <Chip tone={view.ring.due ? 'a' : 's'}>{ringWords(view.ring)}</Chip>
        <span className="hs-tiny">{lastSpokeWords(view.lastSpokeAt)}</span>
      </p>
      <Section title="Homes" count={view.homes.length}>
        {!view.welcomeReady && (
          <Muted>
            Welcome messages wait until WhatsApp has approved their wording. Tenants added now get theirs
            then.
          </Muted>
        )}
        {view.homes.length ? (
          <ul aria-label="Homes" className="hs-stack">
            {view.homes.map((home) => (
              <Home key={home.propertyId} view={view} home={home} canManage={canManage} />
            ))}
          </ul>
        ) : (
          <Empty title="No homes yet" />
        )}
        {canManage && <AddHomes view={view} />}
      </Section>
      <Section title="Repairs" count={view.repairs.length}>
        {view.repairs.length ? (
          <ul aria-label="Repairs" className="hs-stack">
            {view.repairs.map((repair) => (
              <li key={repair.jobId} className="hs-card hs-stack">
                <span className="hs-row" style={{ flexWrap: 'wrap' }}>
                  <b>{repair.title}</b>
                  <Chip tone={repair.open ? 'a' : 's'}>{STAGE_LABELS[repair.stage]}</Chip>
                </span>
                <span className="hs-tiny hs-mut">
                  {repair.address} · reported {dayOf(repair.reportedAt)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <Muted>No repairs at their homes yet.</Muted>
        )}
      </Section>
      {canManage && <FormLink view={view} />}
      <Notes view={view} canManage={canManage} />
    </div>
  );
}

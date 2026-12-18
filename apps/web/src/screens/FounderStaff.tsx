/**
 * The founder's staff page: who runs the business with which role and where their sign-in stands,
 * an invitation by email or phone with one role, and taking a role or every login away. Handymen,
 * landlords and tenants are not here: they come in by their own flows.
 */
import { STAFF_ROLES, type StaffMemberView, type StaffRole, type StaffView } from '@handy-os/contracts';
import { Button, Chip } from '@handy-os/ui';
import { useState } from 'react';
import { Link } from 'wouter';
import { refusalOf, useRoute, usePost } from '../api/hooks';
import { dayTimeLabel } from '../lib/format';
import { Muted, PageTitle } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';

const ROLE_LABEL: Record<StaffRole, string> = { owner: 'Owner', admin: 'Admin', operator: 'Operator' };
const LOGIN_LABEL: Record<StaffMemberView['login'], string> = {
  signed_in: 'Signed in',
  invited: 'Invited',
  expired: 'Invitation expired',
  none: 'No login',
};

const REFUSALS: Record<string, string> = {
  contact_invalid: 'That is not a usable email address or phone number.',
  not_allowed_in_staging: 'That contact is not on the staging list.',
  last_owner: 'The business must keep an owner who can sign in. Invite another owner first.',
  contact_needed:
    'They have no login to sign in with. Give the email address or phone number to send the invitation to.',
  contact_taken: 'That email address or phone number belongs to someone else.',
  not_staff: 'That person holds no staff role here.',
};
const said = (error: unknown): string =>
  REFUSALS[refusalOf(error) ?? ''] ?? 'That did not go through. Try again.';

function InviteForm() {
  const invite = usePost('founderStaffInvite', {}, ['founderStaff']);
  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  const [role, setRole] = useState<StaffRole>('admin');
  const [result, setResult] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  return (
    <form
      className="hs-stack"
      noValidate
      aria-label="Invite a person"
      onSubmit={(event) => {
        event.preventDefault();
        if (invite.isPending) return;
        setResult(null);
        setLink(null);
        const typed = contact.trim();
        void invite
          .mutateAsync({ name, role, ...(typed.includes('@') ? { email: typed } : { phone: typed }) })
          .then((made) => {
            setLink(made.joinPath ? `${window.location.origin}${made.joinPath}` : null);
            setResult(
              made.sent
                ? `Invitation sent to ${typed}.`
                : `Invitation made for ${name.trim()}, but it could not be sent. Give them this link. It works once.`,
            );
            setName('');
            setContact('');
          })
          .catch((error: unknown) => setResult(said(error)));
      }}
    >
      <label className="hs-stack">
        Name
        <input
          className="hs-field"
          autoComplete="off"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="hs-stack">
        Email or phone
        <input
          className="hs-field"
          autoComplete="off"
          value={contact}
          onChange={(e) => setContact(e.target.value)}
        />
      </label>
      <label className="hs-stack">
        Role
        <select className="hs-field" value={role} onChange={(e) => setRole(e.target.value as StaffRole)}>
          {STAFF_ROLES.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABEL[r]}
            </option>
          ))}
        </select>
      </label>
      <Button variant="dark" type="submit" disabled={invite.isPending || !name.trim() || !contact.trim()}>
        Invite
      </Button>
      {result && <p role="status">{result}</p>}
      {link && <input className="hs-field" readOnly aria-label="Invitation link" value={link} />}
    </form>
  );
}

function Member({ member }: { member: StaffMemberView }) {
  const revoke = usePost('founderStaffRevoke', { partyId: member.partyId }, ['founderStaff']);
  const invite = usePost('founderStaffInvite', {}, ['founderStaff']);
  const [again, setAgain] = useState<StaffRole>(member.roles[0] ?? member.invitedAs ?? 'admin');
  const [sendTo, setSendTo] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const send = () => {
    setNote(null);
    const typed = sendTo.trim();
    void invite
      .mutateAsync({
        partyId: member.partyId,
        role: again,
        ...(typed ? (typed.includes('@') ? { email: typed } : { phone: typed }) : {}),
      })
      .then((made) =>
        setNote(
          made.sent
            ? `Invitation sent to ${member.name}.`
            : `It could not be sent. Give ${member.name} this link: ${window.location.origin}${made.joinPath ?? ''}`,
        ),
      )
      .catch((error: unknown) => setNote(said(error)));
  };
  const act = (body: unknown) => {
    setNote(null);
    void revoke.mutateAsync(body).catch((error: unknown) => setNote(said(error)));
  };
  return (
    <li>
      <div className="fp-setting-head">
        <div>
          <b>{member.name}</b>
          {member.contact && <p className="hs-tiny hs-mut">{member.contact}</p>}
        </div>
        <div className="fp-setting-state">
          {member.roles.map((role) => (
            <Chip key={role} tone="g">
              {ROLE_LABEL[role]}
            </Chip>
          ))}
          {member.invitedAs && <Chip tone="a">Invited as {ROLE_LABEL[member.invitedAs]}</Chip>}
          <Chip tone="s">{LOGIN_LABEL[member.login]}</Chip>
          {member.inviteExpiresAt && (
            <span className="hs-tiny hs-mut">until {dayTimeLabel(member.inviteExpiresAt)}</span>
          )}
        </div>
      </div>
      <div className="hs-row">
        {member.roles.map((role) => (
          <Button
            key={role}
            variant="slate"
            size="sm"
            block={false}
            disabled={revoke.isPending}
            onClick={() => act({ what: 'role', role })}
          >
            Remove {ROLE_LABEL[role].toLowerCase()} role from {member.name}
          </Button>
        ))}
        {member.invitedAs && (
          <Button
            variant="slate"
            size="sm"
            block={false}
            disabled={revoke.isPending}
            onClick={() => act({ what: 'invitation', invitationId: member.invitationId })}
          >
            Cancel {member.name}’s invitation as {ROLE_LABEL[member.invitedAs].toLowerCase()}
          </Button>
        )}
        <Button
          variant="slate"
          size="sm"
          block={false}
          disabled={revoke.isPending}
          onClick={() => act({ what: 'logins' })}
        >
          Sign {member.name} out everywhere
        </Button>
      </div>
      <div className="hs-row">
        <select
          className="hs-field"
          aria-label={`Role to invite ${member.name} as`}
          value={again}
          onChange={(e) => setAgain(e.target.value as StaffRole)}
        >
          {STAFF_ROLES.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABEL[r]}
            </option>
          ))}
        </select>
        <input
          className="hs-field"
          autoComplete="off"
          aria-label={`Email or phone to invite ${member.name} at`}
          placeholder="Email or phone, if they have no login"
          value={sendTo}
          onChange={(e) => setSendTo(e.target.value)}
        />
        <Button variant="slate" size="sm" block={false} disabled={invite.isPending} onClick={send}>
          Send {member.name} an invitation
        </Button>
      </div>
      {note && <p role="status">{note}</p>}
    </li>
  );
}

export function FounderStaff() {
  const view = useRoute('founderStaff');
  if (view.isPending) return <Loading label="Loading the staff" />;
  if (view.isError) return <Failed what="the staff" onRetry={() => void view.refetch()} />;
  const data: StaffView = view.data;
  return (
    <div className="fp-page">
      <div className="fp-head">
        <PageTitle
          title="Staff and roles"
          about="Who runs the business, and with which role. An invited person holds the role once they sign in with their link."
        />
        <Link href="/founder/settings">Back to settings</Link>
      </div>
      <section aria-label="Staff" className="fp-group">
        <h2>Who holds a role</h2>
        {data.members.length ? (
          <ul className="fp-rows">
            {data.members.map((member) => (
              <Member key={member.partyId} member={member} />
            ))}
          </ul>
        ) : (
          <Muted>Nobody holds a staff role yet.</Muted>
        )}
      </section>
      <section aria-label="Invite" className="fp-group">
        <h2>Invite a person</h2>
        <InviteForm />
      </section>
    </div>
  );
}

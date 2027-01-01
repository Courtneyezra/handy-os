import { PAPERWORK_ITEM_WORDS, type OverseeTeam, type OverseeTeamMember } from '@handy-os/contracts';
import { LIVE_REFRESH_MS, useRoute } from '../../api/hooks';

const DAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'short' });

/** His paperwork in words: the status, and each paper that is not clear with its own state. */
export function paperworkWords(paperwork: OverseeTeamMember['paperwork']): string {
  if (!paperwork) return 'Paperwork not checked yet';
  const notClear = paperwork.items
    .filter((one) => one.state !== 'clear')
    .map((one) => `${PAPERWORK_ITEM_WORDS[one.item]} ${one.state}`);
  return `Paperwork ${paperwork.status}${notClear.length ? ` (${notClear.join(', ')})` : ''}`;
}

/** His score in words; a score the skill no longer keeps is named as his last, with its day. */
export function scoreWords(quality: OverseeTeamMember['quality']): string {
  if (!quality) return 'No score yet';
  if (!quality.stands)
    return `No score now; his last was ${quality.score} on ${DAY.format(new Date(quality.scoredAt))}`;
  return `Score ${quality.score}, ${quality.band}, from ${quality.jobs} ${quality.jobs === 1 ? 'job' : 'jobs'}`;
}

/** Each working handyman's paperwork status and quality score as the team skill kept them, and where its tools stand. */
export function TeamRecord() {
  const team = useRoute('deskOverseeTeam', {}, { refetchInterval: LIVE_REFRESH_MS });
  if (team.isPending) return <p className="r15d-meta">Loading the team record</p>;
  if (team.isError) return <p className="r15d-meta">The team record could not be read.</p>;
  const view: OverseeTeam = team.data;
  return (
    <div aria-label="Team record">
      <p className="r15d-note">
        Tools: {view.tools.map((t) => `${t.tool.replace(/_/g, ' ')} ${t.level}`).join(', ')}. A score feeds no
        matcher and changes no pay.
      </p>
      {view.members.length ? (
        <ul className="r15d-ow-steps" aria-label="Handymen">
          {view.members.map((m) => (
            <li key={m.partyId}>
              <b>{m.name}</b> · {paperworkWords(m.paperwork)} · {scoreWords(m.quality)}
            </li>
          ))}
        </ul>
      ) : (
        <p className="r15d-meta">No handyman is working for the business now.</p>
      )}
    </div>
  );
}

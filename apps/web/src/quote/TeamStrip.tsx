/**
 * The team on the price card: small round photos, each with a first name and a short role,
 * as the business curates them (`quoting.team`). Never a rating, a job count or a check per person:
 * what the page claims of the business comes from its settings, and is said once, elsewhere. Hidden
 * while the business has added nobody.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { teamLayout } from './team-layout';

export function TeamStrip({ team }: { team: QuotePageView['team'] }) {
  if (!team?.length) return null;
  const { columns, columnRem, places } = teamLayout(team);
  return (
    <section className="mt-4 border-t border-white/10 pt-4" aria-labelledby="team-heading">
      <h3 id="team-heading" className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
        Meet the team
      </h3>
      {/* Each person spans two half-columns, so a shorter row sits centred under a longer one. */}
      <ul
        className="mt-2.5 grid justify-center gap-y-3"
        style={{ gridTemplateColumns: `repeat(${columns * 2}, minmax(0, ${columnRem / 2}rem))` }}
        data-testid="team-strip"
      >
        {team.map((member, index) => (
          <li
            key={member.photoUrl}
            className="flex min-w-0 flex-col items-center px-0.5 text-center"
            style={{ gridRow: places[index]!.row, gridColumn: `${places[index]!.start} / span 2` }}
          >
            <img
              src={member.photoUrl}
              alt=""
              width={48}
              height={48}
              className="h-12 w-12 rounded-full object-cover bg-slate-700 ring-2 ring-white/20"
              loading="lazy"
              decoding="async"
            />
            <span className="mt-1.5 max-w-full text-[12.5px] font-semibold leading-tight text-white [overflow-wrap:anywhere]">
              {member.firstName}
            </span>
            <span className="max-w-full text-[10.5px] leading-tight text-slate-400 [overflow-wrap:anywhere]">
              {member.role}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The team on the price card: small round photos, each with a first name and a short role,
 * as the business curates them (`quoting.team`). Never a rating, a job count or a check per person:
 * what the page claims of the business comes from its settings, and is said once, elsewhere. Hidden
 * while the business has added nobody.
 */
import type { QuotePageView } from '@handy-os/contracts';

export function TeamStrip({ team }: { team: QuotePageView['team'] }) {
  if (!team?.length) return null;
  // More than four split into two near-equal rows, and columns narrow on a small phone, so that
  // nobody wraps onto a row alone.
  const columns = team.length <= 4 ? team.length : Math.ceil(team.length / 2);
  const width = `min(4.5rem, calc((100% - ${(columns - 1) * 0.25}rem) / ${columns}))`;
  return (
    <section className="mt-4 border-t border-white/10 pt-4" aria-labelledby="team-heading">
      <h3 id="team-heading" className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
        Meet the team
      </h3>
      <ul
        className="mx-auto mt-2.5 flex flex-wrap justify-center gap-x-1 gap-y-3"
        style={{ maxWidth: `${columns * 4.75 - 0.25}rem` }}
        data-testid="team-strip"
      >
        {team.map((member) => (
          <li key={member.photoUrl} className="flex flex-col items-center text-center" style={{ width }}>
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

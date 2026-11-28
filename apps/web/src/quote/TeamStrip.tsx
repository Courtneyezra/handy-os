/**
 * The team on the price card: a row of small round photos, each with a first name and a short role,
 * as the business curates them (`quoting.team`). Never a rating, a job count or a check per person:
 * what the page claims of the business comes from its settings, and is said once, elsewhere. Hidden
 * while the business has added nobody.
 */
import type { QuotePageView } from '@handy-os/contracts';

export function TeamStrip({ team }: { team: QuotePageView['team'] }) {
  if (!team?.length) return null;
  return (
    <section className="mt-4 border-t border-white/10 pt-4" aria-labelledby="team-heading">
      <h3 id="team-heading" className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
        Meet the team
      </h3>
      <ul className="mt-2.5 flex flex-wrap justify-center gap-x-3 gap-y-3" data-testid="team-strip">
        {team.map((member) => (
          <li key={member.photoUrl} className="flex w-[4.5rem] flex-col items-center text-center">
            <img
              src={member.photoUrl}
              alt=""
              width={48}
              height={48}
              className="h-12 w-12 rounded-full object-cover bg-slate-700 ring-2 ring-white/20"
              loading="lazy"
              decoding="async"
            />
            <span className="mt-1.5 text-[12.5px] font-semibold leading-tight text-white">
              {member.firstName}
            </span>
            <span className="text-[10.5px] leading-tight text-slate-400">{member.role}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * "Meet the team" as a section of its own, straight above the reels: the same people, larger, on
 * the page's light ground, or its navy band, each with a first name and no role under it. Hidden
 * while the business has added nobody.
 */
export function TeamSection({ team, dark = false }: { team: QuotePageView['team']; dark?: boolean }) {
  if (!team?.length) return null;
  return (
    <section
      className={dark ? 'bg-[#1D2D3D] py-14 lg:py-20' : 'bg-white pt-14 pb-2 lg:pt-20'}
      aria-labelledby="team-heading"
    >
      <div className="mx-auto w-full max-w-2xl px-6 md:max-w-5xl">
        <h2
          id="team-heading"
          className={`text-center text-3xl md:text-4xl font-extrabold leading-[1.1] tracking-tight ${dark ? 'text-white' : 'text-slate-900'}`}
        >
          Meet the team
        </h2>
        <ul className="mt-6 flex flex-wrap justify-center gap-x-5 gap-y-5" data-testid="team-strip">
          {team.map((member) => (
            <li key={member.photoUrl} className="flex w-20 flex-col items-center text-center">
              <img
                src={member.photoUrl}
                alt=""
                width={72}
                height={72}
                className="h-[72px] w-[72px] rounded-full object-cover bg-slate-200 ring-2 ring-[#7DB00E]/60"
                loading="lazy"
                decoding="async"
              />
              <span
                className={`mt-2 text-[14px] font-bold leading-tight ${dark ? 'text-white' : 'text-slate-900'}`}
              >
                {member.firstName}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

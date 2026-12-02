/** Who the customer is booking with, at the top of the booking sheet: Handy's initial and name. */
import '../express/express.css';
import './picks.css';

export function ProfileHead({ initial, title, sub }: { initial: string; title: string; sub: string }) {
  return (
    <section className="pk-profile" aria-label={`Booking ${title}`}>
      <span className="pk-profile-face" aria-hidden="true">
        {initial}
      </span>
      <div>
        <p className="pk-profile-name">{title}</p>
        <p className="pk-profile-sub">{sub}</p>
      </div>
    </section>
  );
}

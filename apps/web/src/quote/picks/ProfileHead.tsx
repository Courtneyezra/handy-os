/**
 * Who the customer is booking, at the top of the booking sheet: his photo, name and rating, or
 * Handy's initial and name for the instant price. The same face she tapped on the card.
 */
import '../express/express.css';
import './picks.css';

export function ProfileHead({
  picture,
  initial,
  title,
  sub,
}: {
  picture: string | null;
  initial: string;
  title: string;
  sub: string;
}) {
  return (
    <section className="pk-profile" aria-label={`Booking ${title}`}>
      <span className="pk-profile-face" aria-hidden="true">
        {picture ? <img src={picture} alt="" /> : initial}
      </span>
      <div>
        <p className="pk-profile-name">{title}</p>
        <p className="pk-profile-sub">{sub}</p>
      </div>
    </section>
  );
}

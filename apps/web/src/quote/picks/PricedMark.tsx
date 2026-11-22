/**
 * The small gold mark after Handy AI's name, on its card and in the page's header: "priced", so
 * the name reads as Handy's own price and not a person.
 */
import { Sparkles } from 'lucide-react';
import './picks.css';

export function PricedMark() {
  return (
    <span className="pk-priced">
      <Sparkles size={9} strokeWidth={2.6} aria-hidden="true" />
      priced
    </span>
  );
}

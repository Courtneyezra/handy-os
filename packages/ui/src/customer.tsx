/** The frame of a page in the customer look (DESIGN.md): one dark bar over one centred column. */
import type { ReactElement, ReactNode } from 'react';
import { Wordmark } from './components';

export interface CustomerPageProps {
  /** What the bar holds after the wordmark: a landlord's tabs and account button. */
  bar?: ReactNode;
  /** What stands above the body, on the page's ground: a way back, the page's title. */
  lead?: ReactNode;
  className?: string;
  /** The hand logo's picture: the bar then shows it beside the words Handy Services, not the text wordmark. */
  mark?: string;
  /** A band across the page under the bar, before the body. */
  band?: ReactNode;
  children?: ReactNode;
}

export function CustomerPage({
  bar,
  lead,
  className,
  mark,
  band,
  children,
}: CustomerPageProps): ReactElement {
  return (
    <div className={`hs hs-cust hs-look-customer hs-cpage${className ? ` ${className}` : ''}`}>
      <header className="hs-cbar">
        <div className="hs-cbar-in">
          {mark ? (
            <span className="hs-cbrand">
              <img src={mark} alt="" width="32" height="32" />
              <span>Handy Services</span>
            </span>
          ) : (
            <Wordmark />
          )}
          {bar}
        </div>
      </header>
      {band}
      <main>
        {lead}
        <div className="hs-body">{children}</div>
      </main>
    </div>
  );
}

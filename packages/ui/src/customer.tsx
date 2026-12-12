/** The frame of a page in the customer look (DESIGN.md): one dark bar over one centred column. */
import type { ReactElement, ReactNode } from 'react';
import { Wordmark } from './components';

export interface CustomerPageProps {
  /** What the bar holds after the wordmark: a landlord's tabs and account button. */
  bar?: ReactNode;
  /** What stands above the body, on the page's ground: a way back, the page's title. */
  lead?: ReactNode;
  className?: string;
  children?: ReactNode;
}

export function CustomerPage({ bar, lead, className, children }: CustomerPageProps): ReactElement {
  return (
    <div className={`hs hs-cust hs-look-customer hs-cpage${className ? ` ${className}` : ''}`}>
      <header className="hs-cbar">
        <div className="hs-cbar-in">
          <Wordmark />
          {bar}
        </div>
      </header>
      <main>
        {lead}
        <div className="hs-body">{children}</div>
      </main>
    </div>
  );
}

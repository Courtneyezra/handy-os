/** Screen pieces the design system leaves to the page: a title, a named section, a card that is a link. */
import type { ReactNode } from 'react';
import { Link } from 'wouter';

/** A page's title. A page opened inside the desk's one screen is a part of it, so its title is a second-level heading. */
export function PageTitle({ title, about, level = 1 }: { title: string; about?: string; level?: 1 | 2 }) {
  const Heading = level === 1 ? 'h1' : 'h2';
  return (
    <header className="hs-stack hs-span">
      <Heading className="hs-big">{title}</Heading>
      {about ? <p className="hs-tiny hs-mut">{about}</p> : null}
    </header>
  );
}

export function Section({
  title,
  count,
  about,
  children,
}: {
  title: string;
  count?: number;
  about?: string;
  children: ReactNode;
}) {
  const id = `section-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  return (
    <section aria-labelledby={id} className="hs-stack">
      <div className="hs-row">
        <h2 id={id} className="hs-ey">
          {title}
        </h2>
        {count !== undefined && <span className="hs-tiny hs-mut">{count}</span>}
        {about ? (
          <span className="hs-tiny hs-mut" style={{ marginLeft: 'auto' }}>
            {about}
          </span>
        ) : null}
      </div>
      {children}
    </section>
  );
}

export function Muted({ children }: { children: ReactNode }) {
  return <p className="hs-tiny hs-mut">{children}</p>;
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="hs-ey">{children}</p>;
}

/** A card that is the way in to the thing it shows. */
export function CardLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="hs-card hs-stack">
      {children}
    </Link>
  );
}

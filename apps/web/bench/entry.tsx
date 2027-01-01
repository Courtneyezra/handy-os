import '@fontsource/poppins/latin-400.css';
import '@fontsource/poppins/latin-600.css';
import '@fontsource/poppins/latin-700.css';
import '@fontsource/poppins/latin-800.css';
import '@handy-os/ui/tokens.css';
import '@handy-os/ui/components.css';
import '@handy-os/ui/band.css';
import '../src/styles.css';
import { createRoot } from 'react-dom/client';
import { App } from '../src/app';
import { quoteTokenOf } from '../src/quote/token';
import { landlordRecapTokenOf, tenantPickTokenOf } from '@handy-os/contracts';
import { EnquireApp, enquiryBusinessIdOf } from '../src/enquire/EnquireApp';
import { isPrivacyPath } from '../src/privacy/path';
import { FakeSession, fakeSignedIn } from '../src/session/fake';
import { RoleSwitcher } from './RoleSwitcher';
// Local messaging bench only: the real app on the real clock, signed in through the local stub.
const fixture = (await fetch('/__bench/fixture').then((response) => response.json())) as {
  businessId: string;
};
// `?as=owner` (or operator, handyman) signs the bench in as that person: a link straight to /founder/settings.
const asked = new URLSearchParams(location.search).get('as');
// `landlord-<digits>` is a household's landlord, signed in by the playground's stub.
if (asked && /^(owner|operator|handyman|landlord-\d+)$/.test(asked)) {
  localStorage.setItem('bench-person', asked);
  const url = new URL(location.href);
  url.searchParams.delete('as');
  history.replaceState(null, '', url);
}
const person = localStorage.getItem('bench-person') ?? 'operator';
const token = quoteTokenOf(location.pathname);
const enquiry = enquiryBusinessIdOf(location.pathname);
const pick = tenantPickTokenOf(location.pathname);
const recap = landlordRecapTokenOf(location.pathname);
const root = createRoot(document.getElementById('root')!);
// As main.tsx: the quote page loads on its own, so its styles never reach the signed-in app, and it
// renders from the import's promise rather than a top-level await (#183).
if (token)
  void import('../src/quote/QuoteApp').then(({ QuoteApp }) =>
    root.render(<QuoteApp token={token} search={location.search} />),
  );
else if (pick)
  void import('../src/tenant/TenantPickApp').then(({ TenantPickApp }) =>
    root.render(<TenantPickApp token={pick} />),
  );
else if (recap)
  void import('../src/landlord/RecapApp').then(({ RecapApp }) => root.render(<RecapApp token={recap} />));
else if (isPrivacyPath(location.pathname))
  void import('../src/privacy/PrivacyApp').then(({ PrivacyApp }) => root.render(<PrivacyApp />));
else
  root.render(
    enquiry ? (
      <EnquireApp businessId={enquiry} />
    ) : (
      <>
        {person.startsWith('landlord-') ? null : <RoleSwitcher person={person} />}
        <FakeSession session={fakeSignedIn({ businessId: fixture.businessId, getToken: async () => person })}>
          <App />
        </FakeSession>
      </>
    ),
  );

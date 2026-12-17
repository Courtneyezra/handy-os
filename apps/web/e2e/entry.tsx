import '@fontsource/poppins/latin-400.css';
import '@fontsource/poppins/latin-600.css';
import '@fontsource/poppins/latin-700.css';
import '@fontsource/poppins/latin-800.css';
import '@fontsource/space-grotesk/latin-300.css';
import '@fontsource/space-grotesk/latin-400.css';
import '@fontsource/space-grotesk/latin-500.css';
import '@fontsource/space-grotesk/latin-700.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@handy-os/ui/tokens.css';
import '@handy-os/ui/components.css';
import '../src/styles.css';
import { createRoot } from 'react-dom/client';
import { ClockProvider } from '../src/lib/clock';
import { App } from '../src/app';
import { quoteTokenOf } from '../src/quote/token';
import { EnquireApp, enquiryBusinessIdOf } from '../src/enquire/EnquireApp';
import { isPrivacyPath } from '../src/privacy/path';
import {
  landlordRecapTokenOf,
  landlordTokenOf,
  tenantPickTokenOf,
  visitReportTokenOf,
} from '@handy-os/contracts';
import { RecapApp } from '../src/landlord/RecapApp';
import { TenantPickApp } from '../src/tenant/TenantPickApp';
import { VisitReportApp } from '../src/visits/VisitReportApp';
import { readLandlordSession, readPortalSession } from '../src/landlord/api';
import { LandlordApp } from '../src/landlord/LandlordApp';
import { FakeSession, fakeSignedIn } from '../src/session/fake';
import { RoleSwitcher } from './RoleSwitcher';
const fixture = (await fetch('/__e2e/fixture').then((response) => response.json())) as { businessId: string };
const person = localStorage.getItem('iphone-person') ?? 'handyman';
// The live stream is an EventSource, which can send no header: it signs in by the session cookie, as in production.
document.cookie = `__session=${person}; path=/`;
const token = quoteTokenOf(location.pathname);
// As in the production entry, the quote page loads only on a quote link.
const QuoteApp = token ? (await import('../src/quote/QuoteApp')).QuoteApp : null;
const enquiry = enquiryBusinessIdOf(location.pathname);
// As in the production entry, the privacy notice is read with nobody signed in.
const PrivacyApp = isPrivacyPath(location.pathname)
  ? (await import('../src/privacy/PrivacyApp')).PrivacyApp
  : null;
const landlord = landlordTokenOf(location.pathname);
const report = visitReportTokenOf(location.pathname);
const recap = landlordRecapTokenOf(location.pathname);
const tenantPick = tenantPickTokenOf(location.pathname);
// As in the production entry, Your homes opens on a private link's session where the browser holds one.
const held = location.pathname.startsWith('/my-homes') ? await readLandlordSession() : null;
const heldPortal = location.pathname.startsWith('/my-homes') && !held ? await readPortalSession() : null;
// The app's clock stands at the fixture server's morning. A spec moves it on, with the screen left
// open, by writing the time it wants here.
const clock = () => new Date(localStorage.getItem('iphone-now') ?? '2026-10-07T10:00:00Z');
createRoot(document.getElementById('root')!).render(
  <ClockProvider value={clock}>
    {token && QuoteApp ? (
      <QuoteApp token={token} search={location.search} />
    ) : enquiry ? (
      <EnquireApp businessId={enquiry} />
    ) : PrivacyApp ? (
      <PrivacyApp />
    ) : landlord || held || heldPortal ? (
      <LandlordApp
        token={landlord ?? undefined}
        held={held ?? undefined}
        heldPortal={heldPortal ?? undefined}
      />
    ) : report ? (
      <VisitReportApp token={report} />
    ) : recap ? (
      <RecapApp token={recap} />
    ) : tenantPick ? (
      <TenantPickApp token={tenantPick} />
    ) : (
      <>
        <RoleSwitcher person={person} />
        <FakeSession session={fakeSignedIn({ businessId: fixture.businessId, getToken: async () => person })}>
          <App />
        </FakeSession>
      </>
    )}
  </ClockProvider>,
);

import '@fontsource/poppins/latin-400.css';
import '@fontsource/poppins/latin-500.css';
import '@fontsource/poppins/latin-600.css';
import '@fontsource/poppins/latin-700.css';
import '@fontsource/poppins/latin-800.css';
// Ben's Today screen only (ruling 288).
import '@fontsource/space-grotesk/latin-300.css';
import '@fontsource/space-grotesk/latin-400.css';
import '@fontsource/space-grotesk/latin-500.css';
import '@fontsource/space-grotesk/latin-700.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@handy-os/ui/tokens.css';
import '@handy-os/ui/components.css';
import './styles.css';
import { StrictMode, type ComponentType, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app';
import { readLandlordSession } from './landlord/api';
import { readHandyHomeSession } from './portal/api';
import { EnquireApp, enquiryBusinessIdOf } from './enquire/EnquireApp';
import { isPrivacyPath } from './privacy/path';
import { quoteTokenOf } from './quote/token';
import { chooseSession } from './session/choose';
import { watchForUpdates } from './lib/update';
import { initAnalytics, trackPage } from './analytics/analytics';
import {
  HANDY_HOME_PATH,
  handyHomeTokenOf,
  landlordRecapTokenOf,
  landlordTokenOf,
  tenantPickTokenOf,
  visitReportTokenOf,
} from '@handy-os/contracts';

type Adapter = ComponentType<{ children: ReactNode }>;

/** Load the session adapter this build runs on, and only that one. */
async function loadSession(): Promise<Adapter> {
  const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY?.trim();
  const choice = chooseSession({ clerkPublishableKey: publishableKey });
  if (choice === 'clerk' && publishableKey) {
    const { ClerkSession } = await import('./session/clerk');
    return ({ children }) => <ClerkSession publishableKey={publishableKey}>{children}</ClerkSession>;
  }
  return (await import('./session/none')).NoSession;
}

const baseUrl = import.meta.env.VITE_API_BASE_URL?.trim();
const api = baseUrl ? { baseUrl } : undefined;
const root = createRoot(document.getElementById('root')!);
watchForUpdates();
initAnalytics();

// The signed-in app follows its own navigation (App), so only the pages below are counted here.
async function renderApp() {
  const Session = await loadSession();
  root.render(
    <StrictMode>
      <Session>
        <App api={api} />
      </Session>
    </StrictMode>,
  );
}

// A customer's quote, a landlord's private link and a home visit's report are read by whoever holds the link, and the web form and the
// privacy notice by whoever opens them. None of them loads a login provider. The signed-in app is everything else.
const quoteToken = quoteTokenOf(window.location.pathname);
const enquiryBusinessId = enquiryBusinessIdOf(window.location.pathname);
const landlordToken = landlordTokenOf(window.location.pathname);
const handyHomeToken = handyHomeTokenOf(window.location.pathname);
const atHandyHome =
  window.location.pathname === HANDY_HOME_PATH || window.location.pathname.startsWith(`${HANDY_HOME_PATH}/`);
const reportToken = visitReportTokenOf(window.location.pathname);
const recapToken = landlordRecapTokenOf(window.location.pathname);
const tenantPickToken = tenantPickTokenOf(window.location.pathname);
if (
  quoteToken ||
  enquiryBusinessId ||
  landlordToken ||
  handyHomeToken ||
  reportToken ||
  recapToken ||
  tenantPickToken ||
  isPrivacyPath(window.location.pathname)
)
  trackPage(window.location.pathname);
if (quoteToken) {
  // The quote page loads on its own: its styles and animations never reach the signed-in app.
  void import('./quote/QuoteApp').then(({ QuoteApp }) =>
    root.render(
      <StrictMode>
        <QuoteApp token={quoteToken} search={window.location.search} api={api} />
      </StrictMode>,
    ),
  );
} else if (enquiryBusinessId) {
  root.render(
    <StrictMode>
      <EnquireApp businessId={enquiryBusinessId} search={window.location.search} api={api} />
    </StrictMode>,
  );
} else if (landlordToken) {
  void import('./landlord/LandlordApp').then(({ LandlordApp }) =>
    root.render(
      <StrictMode>
        <LandlordApp token={landlordToken} api={api} />
      </StrictMode>,
    ),
  );
} else if (handyHomeToken) {
  void import('./portal/HandyHomeApp').then(({ HandyHomeApp }) =>
    root.render(
      <StrictMode>
        <HandyHomeApp token={handyHomeToken} api={api} />
      </StrictMode>,
    ),
  );
} else if (atHandyHome) {
  // Handy Home opens on its own private link's session where the browser holds one, with no login provider.
  void readHandyHomeSession(api).then(async (held) => {
    const { HandyHomeApp, HandyHomeSignedOut } = await import('./portal/HandyHomeApp');
    root.render(
      <StrictMode>
        {held ? <HandyHomeApp held={held} api={api} /> : <HandyHomeSignedOut api={api} />}
      </StrictMode>,
    );
  });
} else if (recapToken) {
  void import('./landlord/RecapApp').then(({ RecapApp }) =>
    root.render(
      <StrictMode>
        <RecapApp token={recapToken} api={api} />
      </StrictMode>,
    ),
  );
} else if (reportToken) {
  void import('./visits/VisitReportApp').then(({ VisitReportApp }) =>
    root.render(
      <StrictMode>
        <VisitReportApp token={reportToken} api={api} />
      </StrictMode>,
    ),
  );
} else if (tenantPickToken) {
  void import('./tenant/TenantPickApp').then(({ TenantPickApp }) =>
    root.render(
      <StrictMode>
        <TenantPickApp token={tenantPickToken} api={api} />
      </StrictMode>,
    ),
  );
} else if (isPrivacyPath(window.location.pathname)) {
  void import('./privacy/PrivacyApp').then(({ PrivacyApp }) =>
    root.render(
      <StrictMode>
        <PrivacyApp api={api} />
      </StrictMode>,
    ),
  );
} else if (window.location.pathname.startsWith('/my-homes')) {
  // Your homes opens on the private link's session where the browser holds one, with no login provider.
  void readLandlordSession(api).then(async (held) => {
    if (!held) return renderApp();
    const { LandlordApp } = await import('./landlord/LandlordApp');
    root.render(
      <StrictMode>
        <LandlordApp held={held} api={api} />
      </StrictMode>,
    );
  });
} else {
  void renderApp();
}

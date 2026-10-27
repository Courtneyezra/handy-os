import '@fontsource/poppins/latin-400.css';
import '@fontsource/poppins/latin-500.css';
import '@fontsource/poppins/latin-600.css';
import '@fontsource/poppins/latin-700.css';
import '@fontsource/poppins/latin-800.css';
import '@handy-os/ui/tokens.css';
import '@handy-os/ui/components.css';
import './styles.css';
import { StrictMode, type ComponentType, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app';
import { EnquireApp, enquiryBusinessIdOf } from './enquire/EnquireApp';
import { quoteTokenOf } from './quote/token';
import { chooseSession } from './session/choose';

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

// A customer's quote is read by whoever holds its link, and the web form by whoever opens it.
// Neither loads a login provider. The signed-in app is everything else.
const quoteToken = quoteTokenOf(window.location.pathname);
const enquiryBusinessId = enquiryBusinessIdOf(window.location.pathname);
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
} else {
  void loadSession().then((Session) =>
    root.render(
      <StrictMode>
        <Session>
          <App api={api} />
        </Session>
      </StrictMode>,
    ),
  );
}

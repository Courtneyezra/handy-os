import '@fontsource/poppins/latin-400.css';
import '@fontsource/poppins/latin-600.css';
import '@fontsource/poppins/latin-700.css';
import '@fontsource/poppins/latin-800.css';
import './styles.css';
import { StrictMode, type ComponentType, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app';
import { chooseSession } from './session/choose';

type Adapter = ComponentType<{ children: ReactNode }>;

/** Load the session adapter this build runs on, and only that one. */
async function loadSession(): Promise<Adapter> {
  const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY?.trim();
  const choice = chooseSession({ clerkPublishableKey: publishableKey, dev: import.meta.env.DEV });
  if (choice === 'clerk' && publishableKey) {
    const { ClerkSession } = await import('./session/clerk');
    return ({ children }) => <ClerkSession publishableKey={publishableKey}>{children}</ClerkSession>;
  }
  // The second check is the bundler's: a built app drops the stand-in's code along with the branch.
  if (choice === 'dev' && import.meta.env.DEV) return (await import('./session/dev')).DevSession;
  return (await import('./session/none')).NoSession;
}

const baseUrl = import.meta.env.VITE_API_BASE_URL?.trim();
const api = baseUrl ? { baseUrl } : undefined;
const Session = await loadSession();
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Session>
      <App api={api} />
    </Session>
  </StrictMode>,
);

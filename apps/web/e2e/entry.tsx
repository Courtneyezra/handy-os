import '@fontsource/poppins/latin-400.css';
import '@fontsource/poppins/latin-600.css';
import '@fontsource/poppins/latin-700.css';
import '@fontsource/poppins/latin-800.css';
import '@handy-os/ui/tokens.css';
import '@handy-os/ui/components.css';
import '../src/styles.css';
import { createRoot } from 'react-dom/client';
import { ClockProvider } from '../src/lib/clock';
import { App } from '../src/app';
import { QuoteApp, quoteTokenOf } from '../src/quote/QuoteApp';
import { EnquireApp, enquiryBusinessIdOf } from '../src/enquire/EnquireApp';
import { FakeSession, fakeSignedIn } from '../src/session/fake';
import { RoleSwitcher } from './RoleSwitcher';
import { OfferVariants, PicksSetup } from './OfferVariants';
import { QuoteVariants, ScenarioIndex } from './QuoteVariants';
import { WorkVariants } from './WorkVariants';
import { TodayVariants } from './TodayVariants';
import { MessagesVariants } from './MessagesVariants';
import { DeskVariants } from './DeskVariants';
const fixture = (await fetch('/__e2e/fixture').then((response) => response.json())) as { businessId: string };
const person = localStorage.getItem('iphone-person') ?? 'handyman';
const token = quoteTokenOf(location.pathname);
const enquiry = enquiryBusinessIdOf(location.pathname);
createRoot(document.getElementById('root')!).render(
  <ClockProvider value={() => new Date('2026-10-07T10:00:00Z')}>
    {location.pathname === '/__variants' && new URLSearchParams(location.search).get('s') === 'quote' ? (
      <QuoteVariants />
    ) : location.pathname === '/__variants' &&
      new URLSearchParams(location.search).get('s') === 'messages' ? (
      <MessagesVariants />
    ) : location.pathname === '/__variants' &&
      new URLSearchParams(location.search).get('s') === 'scenarios' ? (
      <ScenarioIndex />
    ) : location.pathname === '/__variants' && new URLSearchParams(location.search).get('s') === 'desk' ? (
      <DeskVariants />
    ) : location.pathname === '/__variants' && new URLSearchParams(location.search).get('s') === 'today' ? (
      <TodayVariants />
    ) : location.pathname === '/__variants' && new URLSearchParams(location.search).get('s') === 'work' ? (
      <WorkVariants />
    ) : location.pathname === '/__variants' && new URLSearchParams(location.search).get('s') === 'picks' ? (
      <PicksSetup />
    ) : location.pathname === '/__variants' ? (
      <OfferVariants />
    ) : token ? (
      <QuoteApp token={token} search={location.search} />
    ) : enquiry ? (
      <EnquireApp businessId={enquiry} />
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

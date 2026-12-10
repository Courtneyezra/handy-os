/**
 * The app: who is signed in, what the API says they are, and the screens that follows.
 *
 * Signed out, a person sees the provider's sign-in and nothing else, but for Your homes, which offers a
 * landlord their private link first. Signed in, the API is asked who
 * they are here (`GET /v1/me`); a login the business has not invited is nobody, and is told so. For
 * everyone else the navigation and the routes are the ones their capabilities open: a screen a
 * person may not ask for is not there for them, as a link or as an address.
 */
import { joinTokenOf, routeOpenTo, type ApiRouteKey, type MeView } from '@handy-os/contracts';
import { QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Redirect, Route, Switch, useLocation } from 'wouter';
import { SignedOutHomes } from './landlord/LandlordApp';
import { MyHomesApp } from './landlord/mine/MyHomesApp';
import { claimInvitation, forgetInvitation, pendingInvitation, rememberInvitation } from './join/invitation';
import { trackPage } from './analytics/analytics';
import { createApiClient } from './api/client';
import { useDeskLive } from './api/live';
import { ApiProvider, createQueryClient, refusalOf, useRoute } from './api/hooks';
import { DeskFeed } from './screens/DeskFeed';
import { DeskErasure } from './screens/DeskErasure';
import { DeskBrief } from './screens/DeskBrief';
import { DeskCisReturn } from './screens/DeskCisReturn';
import { DeskException } from './screens/DeskException';
import { DeskAvailability, HandymanDays } from './screens/DeskAvailability';
import { DeskHandymen } from './screens/DeskHandymen';
import { DeskLandlord } from './screens/DeskLandlord';
import { DeskLandlords } from './screens/DeskLandlords';
import { DeskQuotePage } from './screens/DeskQuotePage';
import { DeskHandymanNew, DeskHandymanPage } from './screens/DeskHandyman';
import { DeskKnowledge } from './screens/DeskKnowledge';
import { DeskOffers } from './screens/DeskOffers';
import { DeskQuality } from './screens/DeskQuality';
import { DeskActivity } from './screens/DeskActivity';
import { DeskOverview } from './screens/DeskOverview';
import { FounderScoreboard } from './screens/FounderScoreboard';
import { FounderSettings } from './screens/FounderSettings';
import { FounderBookings } from './screens/FounderBookings';
import { FounderView } from './screens/FounderView';
import { OpsConfig } from './screens/OpsConfig';
import { OpsEvals } from './screens/OpsEvals';
import { OpsLadder } from './screens/OpsLadder';
import { OpsMetrics } from './screens/OpsMetrics';
import { OpsReview } from './screens/OpsReview';
import { Gallery } from './screens/Gallery';
import { DeskDeadLetters } from './screens/DeskDeadLetters';
import { DeskEmail } from './screens/DeskEmail';
import { DeskPayouts } from './screens/DeskPayouts';
import { DeskVisitPay } from './screens/DeskVisitPay';
import { DeskJobs } from './screens/DeskJobs';
import { HandymanFeed } from './screens/HandymanFeed';
import { HandymanMessages } from './screens/HandymanMessages';
import { HandymanStatements } from './screens/HandymanStatements';
import { HandymanMe } from './screens/HandymanMe';
import { HandymanWork } from './screens/HandymanWork';
import { HomeVisit } from './screens/HomeVisit';
import { NightVisit } from './screens/NightVisit';
import { JobMessages } from './screens/JobMessages';
import { SuggestedDay } from './screens/SuggestedDay';
import { JobPage } from './screens/JobPage';
import { useSessionSeam, type SignedIn } from './session/session';
import { AppShell } from './shell/AppShell';
import { navFor } from './shell/nav';
import { Button } from '@handy-os/ui';
import { Empty, Notice, Splash } from './ui/states';

export interface AppProps {
  /** Where the API is and how it is reached; the app's own origin and the browser's fetch when not given. */
  api?: { baseUrl?: string; fetch?: typeof fetch };
}

export function App({ api }: AppProps) {
  const { session, SignIn } = useSessionSeam();
  const [location, navigate] = useLocation();
  useEffect(() => trackPage(location), [location]);
  // An invitation link is held on the device first, so it outlasts the provider's sign-up.
  const [pending, setPending] = useState(() => {
    const linked = joinTokenOf(location);
    if (linked) rememberInvitation(linked);
    return linked ?? pendingInvitation();
  });
  const [claimed, setClaimed] = useState<string | null>(null);
  // A sign-in part way through keeps its step in the hash, which a reload must come back to.
  const [signingIn, setSigningIn] = useState(() => window.location.hash.startsWith('#/'));
  const signedIn = useMemo(
    () =>
      session.status === 'signed_in' && claimed && claimed !== session.businessId
        ? { ...session, businessId: claimed }
        : session,
    [session, claimed],
  );
  if (signedIn.status === 'loading') return <Splash />;
  if (signedIn.status === 'signed_out') {
    // A landlord's way in to Your homes is their private link; a sign-in is for those who have one.
    if (!pending && !signingIn && location.startsWith('/my-homes'))
      return <SignedOutHomes api={api} onSignIn={() => setSigningIn(true)} />;
    return <SignIn />;
  }
  if (pending)
    return (
      <ClaimInvitation
        token={pending}
        session={signedIn}
        api={api}
        onClaimed={(businessId) => {
          forgetInvitation();
          void signedIn.rememberBusiness?.(businessId).catch(() => {});
          setClaimed(businessId);
          setPending(null);
          navigate('/', { replace: true });
        }}
      />
    );
  return <SignedInApp session={signedIn} api={api} />;
}

/** Claim the invitation this device holds for the login now signed in, once. */
function ClaimInvitation({
  token,
  session,
  api,
  onClaimed,
}: {
  token: string;
  session: SignedIn;
  api: AppProps['api'];
  onClaimed: (businessId: string) => void;
}) {
  const [state, setState] = useState<'claiming' | 'refused' | 'failed'>('claiming');
  const [attempt, setAttempt] = useState(0);
  const asked = useRef(-1);
  useEffect(() => {
    if (asked.current === attempt) return;
    asked.current = attempt;
    void claimInvitation({ token, getToken: () => session.getToken(), ...api }).then((result) => {
      if (result.outcome === 'claimed') return onClaimed(result.businessId);
      if (result.outcome === 'refused') forgetInvitation();
      setState(result.outcome);
    });
  }, [attempt, token, session, api, onClaimed]);

  const signOut = (
    <Button variant="ghost" onClick={() => void session.signOut()}>
      Sign out
    </Button>
  );
  if (state === 'claiming') return <Splash label="Accepting your invitation" />;
  if (state === 'refused')
    return (
      <Notice title="This invitation can't be used" action={signOut}>
        It may have run out or been used already. Ask Ben to send you a new one.
      </Notice>
    );
  return (
    <Notice
      title="Your invitation could not be accepted just now"
      action={
        <div className="hs-row">
          <Button
            onClick={() => {
              setState('claiming');
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </Button>
          {signOut}
        </div>
      }
    >
      Check your connection and try again.
    </Notice>
  );
}

function SignedInApp({ session, api }: { session: SignedIn; api: AppProps['api'] }) {
  // Made on sign-in and dropped on sign-out: nothing one person was shown is kept for the next.
  const [queries] = useState(createQueryClient);
  const client = useMemo(() => createApiClient({ session, ...api }), [session, api]);
  return (
    <QueryClientProvider client={queries}>
      <ApiProvider value={client}>
        <Home
          onSignOut={() => void session.signOut()}
          live={{ baseUrl: api?.baseUrl ?? '', businessId: session.businessId }}
        />
      </ApiProvider>
    </QueryClientProvider>
  );
}

function Home({
  onSignOut,
  live,
}: {
  onSignOut: () => void;
  live: { baseUrl: string; businessId: string | null };
}) {
  const me = useRoute('me');
  const signOut = (
    <Button variant="ghost" onClick={onSignOut}>
      Sign out
    </Button>
  );

  if (me.isPending) return <Splash />;
  if (me.isError)
    return refusalOf(me.error) === 'unauthenticated' ? (
      <Notice title="This login has not been invited" action={signOut}>
        Handy is by invitation. Ask whoever runs your business to invite you, then sign in with the login they
        invited.
      </Notice>
    ) : (
      <Notice
        title="Handy could not be reached"
        action={
          <div className="hs-row">
            <Button onClick={() => void me.refetch()}>Try again</Button>
            {signOut}
          </div>
        }
      >
        Check your connection and try again.
      </Notice>
    );

  return (
    <AppShell me={me.data} onSignOut={onSignOut}>
      {live.businessId && routeOpenTo('deskHome', me.data.capabilities) ? (
        <DeskLive baseUrl={live.baseUrl} businessId={live.businessId} />
      ) : null}
      <Screens me={me.data} onSignOut={onSignOut} />
    </AppShell>
  );
}

/** Keeps the desk's live stream open while the desk is. It draws nothing. */
function DeskLive({ baseUrl, businessId }: { baseUrl: string; businessId: string }) {
  useDeskLive(baseUrl, businessId);
  return null;
}

/** A screen, for whoever may ask the route it reads. For anyone else the address is not a screen. */
function Gate({ me, route, children }: { me: MeView; route: ApiRouteKey; children: ReactNode }) {
  return routeOpenTo(route, me.capabilities) ? children : <NotHere />;
}

function NotHere() {
  return <Empty title="There is nothing at this address" />;
}

function Screens({ me, onSignOut }: { me: MeView; onSignOut: () => void }) {
  // The first screen a person may open is their home: for a handyman, the Feed. His Work tab carries
  // the count of what is waiting for him.
  const [home] = navFor(me.capabilities);
  return <ScreenRoutes me={me} home={home} onSignOut={onSignOut} />;
}

function ScreenRoutes({
  me,
  home,
  onSignOut,
}: {
  me: MeView;
  home: ReturnType<typeof navFor>[number] | undefined;
  onSignOut: () => void;
}) {
  return (
    <Switch>
      <Route path="/">
        {home ? (
          <Redirect to={home.href} replace />
        ) : (
          <Empty title="Nothing for you here yet">
            Your login works, but it has not been given anything to do.
          </Empty>
        )}
      </Route>
      <Route path={/^\/my-homes(\/homes(\/[^/]+)?|\/visits|\/plan|\/repairs(\/[^/]+)?)?$/}>
        <Gate me={me} route="myLandlord">
          <MyHomesApp onSignOut={onSignOut} />
        </Gate>
      </Route>
      <Route path="/feed">
        <Gate me={me} route="feedClaim">
          <HandymanFeed />
        </Gate>
      </Route>
      <Route path="/work">
        <Gate me={me} route="handymanWork">
          <HandymanWork />
        </Gate>
      </Route>
      <Route path="/messages">
        <Gate me={me} route="handymanInbox">
          <HandymanMessages />
        </Gate>
      </Route>
      <Route path="/day">
        <Gate me={me} route="handymanDay">
          <SuggestedDay />
        </Gate>
      </Route>
      <Route path="/days">
        <Gate me={me} route="handymanAvailability">
          <HandymanDays partyId={me.partyId} />
        </Gate>
      </Route>
      <Route path="/me">
        <Gate me={me} route="handymanStatements">
          <HandymanMe
            partyId={me.partyId}
            days={me.capabilities.includes('diary.manage_own')}
            onSignOut={onSignOut}
          />
        </Gate>
      </Route>
      <Route path="/statements">
        <Gate me={me} route="handymanStatements">
          <HandymanStatements />
        </Gate>
      </Route>
      <Route path="/visits/:visitId">
        {({ visitId }) => (
          <Gate me={me} route="handymanVisit">
            <HomeVisit visitId={visitId} />
          </Gate>
        )}
      </Route>
      <Route path="/night-visits/:visitId">
        {({ visitId }) => (
          <Gate me={me} route="handymanNightVisit">
            <NightVisit visitId={visitId} />
          </Gate>
        )}
      </Route>
      <Route path="/jobs/:jobId/quote">{({ jobId }) => <Redirect to={`/jobs/${jobId}`} replace />}</Route>
      <Route path="/jobs/:jobId/messages">
        {({ jobId }) => (
          <Gate me={me} route="handymanThread">
            <JobMessages jobId={jobId} />
          </Gate>
        )}
      </Route>
      <Route path="/jobs/:jobId">
        {({ jobId }) => (
          <Gate me={me} route="jobSheet">
            <JobPage
              jobId={jobId}
              // A handyman's job is reached from his work; everyone else goes back to their home.
              backHref={routeOpenTo('handymanWork', me.capabilities) ? '/work' : (home?.href ?? '/')}
              handyman={routeOpenTo('handymanWork', me.capabilities)}
              canDecide={routeOpenTo('deskTakeThread', me.capabilities)}
            />
          </Gate>
        )}
      </Route>
      <Route path="/founder/settings">
        <Gate me={me} route="founderSettings">
          <FounderSettings />
        </Gate>
      </Route>
      <Route path="/founder/bookings">
        <Gate me={me} route="founderBookings">
          <FounderBookings />
        </Gate>
      </Route>
      <Route path="/founder/scoreboard">
        <Gate me={me} route="founderEvals">
          <FounderScoreboard />
        </Gate>
      </Route>
      <Route path="/founder">
        <Gate me={me} route="founderView">
          <FounderView />
        </Gate>
      </Route>
      <Route path="/desk/brief">
        <Gate me={me} route="deskBrief">
          <DeskBrief />
        </Gate>
      </Route>
      <Route path="/desk/needs">
        <Redirect to="/desk" replace />
      </Route>
      <Route path="/desk/quality">
        <Gate me={me} route="deskExceptions">
          <DeskQuality />
        </Gate>
      </Route>
      <Route path="/desk/handymen/:partyId/availability">
        {({ partyId }) => (
          <Gate me={me} route="deskHandymen">
            <DeskAvailability partyId={partyId} />
          </Gate>
        )}
      </Route>
      <Route path="/desk/handymen/new">
        <Gate me={me} route="deskAddHandyman">
          <DeskHandymanNew />
        </Gate>
      </Route>
      <Route path="/desk/handymen/:partyId">
        {({ partyId }) => (
          <Gate me={me} route="deskHandymen">
            <DeskHandymanPage
              partyId={partyId}
              canVet={routeOpenTo('deskHandymanVetting', me.capabilities)}
            />
          </Gate>
        )}
      </Route>
      <Route path="/desk/handymen">
        <Gate me={me} route="deskHandymen">
          <DeskHandymen />
        </Gate>
      </Route>
      <Route path="/desk/landlords/:landlordId">
        {({ landlordId }) => (
          <Gate me={me} route="deskLandlord">
            <DeskLandlord landlordId={landlordId} canManage={routeOpenTo('deskAddHome', me.capabilities)} />
          </Gate>
        )}
      </Route>
      <Route path="/desk/landlords">
        <Gate me={me} route="deskLandlords">
          <DeskLandlords canManage={routeOpenTo('deskAddLandlord', me.capabilities)} />
        </Gate>
      </Route>
      <Route path="/desk/quote-page">
        <Gate me={me} route="deskQuoteShowcase">
          <DeskQuotePage />
        </Gate>
      </Route>
      <Route path="/desk/feed">
        <Gate me={me} route="deskFeedPost">
          <DeskFeed />
        </Gate>
      </Route>
      <Route path="/desk/offers">
        <Gate me={me} route="deskOffers">
          <DeskOffers />
        </Gate>
      </Route>
      <Route path="/desk/knowledge">
        <Gate me={me} route="deskKnowledge">
          <DeskKnowledge />
        </Gate>
      </Route>
      <Route path="/desk/item/:exceptionId">
        {({ exceptionId }) => (
          <Gate me={me} route="deskExceptions">
            <DeskException exceptionId={decodeURIComponent(exceptionId)} />
          </Gate>
        )}
      </Route>
      <Route path="/desk/visits/:visitId">
        {({ visitId }) => (
          <Gate me={me} route="deskVisitMoney">
            <DeskVisitPay visitId={visitId} />
          </Gate>
        )}
      </Route>
      <Route path="/desk/payouts">
        <Gate me={me} route="deskPayouts">
          <DeskPayouts />
        </Gate>
      </Route>
      <Route path="/desk/erasure">
        <Gate me={me} route="deskErasurePerson">
          <DeskErasure />
        </Gate>
      </Route>
      <Route path="/desk/cis-return">
        <Gate me={me} route="deskCisReturn">
          <DeskCisReturn />
        </Gate>
      </Route>
      <Route path="/desk/email">
        <Gate me={me} route="deskEmail">
          <DeskEmail />
        </Gate>
      </Route>
      <Route path="/desk/queue">
        <Gate me={me} route="deskDeadLetters">
          <DeskDeadLetters />
        </Gate>
      </Route>
      <Route path="/desk/jobs">
        <Gate me={me} route="deskJobs">
          <DeskJobs
            canBuildQuote={routeOpenTo('deskManualQuote', me.capabilities)}
            canTakeThread={routeOpenTo('deskTakeThread', me.capabilities)}
            canErase={routeOpenTo('erasePerson', me.capabilities)}
          />
        </Gate>
      </Route>
      <Route path="/desk/ladder">
        <Gate me={me} route="opsLadder">
          <OpsLadder />
        </Gate>
      </Route>
      <Route path="/desk/review">
        <Gate me={me} route="opsReview">
          <OpsReview />
        </Gate>
      </Route>
      <Route path="/desk/metrics">
        <Gate me={me} route="opsMetrics">
          <OpsMetrics />
        </Gate>
      </Route>
      <Route path="/desk/evals">
        <Gate me={me} route="opsEvals">
          <OpsEvals />
        </Gate>
      </Route>
      <Route path="/desk/config">
        <Gate me={me} route="opsConfig">
          <OpsConfig />
        </Gate>
      </Route>
      {/* The old Today and Needs you pages are the one overview now. */}
      <Route path="/desk/activity">
        <Gate me={me} route="deskHome">
          <DeskActivity />
        </Gate>
      </Route>
      {/* One element for all these addresses: React then keeps the desk, and the card open on it. */}
      <Route path={/^\/desk(\/pipeline|\/team(\/[^/]+)?|\/new-quote|\/jobs\/[^/]+\/manual-quote)?$/}>
        <Gate me={me} route="deskHome">
          <DeskOverview />
        </Gate>
      </Route>
      <Route path="/gallery">
        <Gate me={me} route="deskExceptions">
          <Gallery />
        </Gate>
      </Route>
      <Route>
        <NotHere />
      </Route>
    </Switch>
  );
}

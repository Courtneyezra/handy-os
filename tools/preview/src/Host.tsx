import { useEffect, useMemo, useState } from 'react';
import { collect, previewModules } from './discover';
import { parseRoute, routeHash, type Route } from './route';
import { SIZE_WIDTH, type PreviewSize, type ScreenPreview } from './types';

/** The stage 04 mock-up page, copied beside the build, stands in until a screen part lands its preview. */
const MOCK_UP = './r15-screens-preview.html';

const useRoute = (): Route => {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const on = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
};

const go = (r: Omit<Route, 'frame'>) => {
  window.location.hash = routeHash(r);
};

function Frame({ screens, route }: { screens: ScreenPreview[]; route: Route }) {
  const screen = screens.find((s) => s.id === route.screen);
  const moment = screen?.moments.find((m) => m.id === route.moment) ?? screen?.moments[0];
  if (!screen || !moment) return <p className="pv-empty">No such screen or moment.</p>;
  return <>{moment.render(route.size)}</>;
}

function Picker<T extends string>({
  label,
  value,
  options,
  onPick,
}: {
  label: string;
  value: T;
  options: { id: T; label: string }[];
  onPick: (id: T) => void;
}) {
  return (
    <div className="pv-group" role="group" aria-label={label}>
      <span className="pv-label">{label}</span>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          className="pv-pick"
          aria-pressed={o.id === value}
          onClick={() => onPick(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Host() {
  const route = useRoute();
  const { screens, problems } = useMemo(() => collect(previewModules), []);
  if (route.frame) return <Frame screens={screens} route={route} />;
  if (screens.length === 0 && problems.length === 0)
    return (
      <div className="pv-mockup">
        <p className="pv-note">
          No screen part has landed a preview file yet, so this is the stage 04 mock-up.
        </p>
        <iframe title="Revision 15 screens mock-up" src={MOCK_UP} />
      </div>
    );
  const screen = screens.find((s) => s.id === route.screen) ?? screens[0];
  const moment = screen?.moments.find((m) => m.id === route.moment) ?? screen?.moments[0];
  const size: PreviewSize = route.size;
  return (
    <div className="pv-shell">
      <header className="pv-bar">
        <strong>Revision 15 screens</strong>
        {screen && moment && (
          <>
            <Picker
              label="Screen"
              value={screen.id}
              options={screens.map((s) => ({ id: s.id, label: s.title }))}
              onPick={(id) => go({ screen: id, size, moment: null })}
            />
            <Picker
              label="Size"
              value={size}
              options={[
                { id: 'computer', label: 'Computer' },
                { id: 'phone', label: 'Phone' },
              ]}
              onPick={(s) => go({ screen: screen.id, size: s, moment: moment.id })}
            />
            <Picker
              label="Moment"
              value={moment.id}
              options={screen.moments.map((m) => ({ id: m.id, label: m.label }))}
              onPick={(id) => go({ screen: screen.id, size, moment: id })}
            />
          </>
        )}
      </header>
      {problems.length > 0 && (
        <ul className="pv-problems" role="alert">
          {problems.map((p) => (
            <li key={p.file}>
              <code>{p.file}</code>: {p.problem}
            </li>
          ))}
        </ul>
      )}
      {screen && moment && (
        <div className="pv-stage">
          <iframe
            key={`${screen.id}/${size}/${moment.id}`}
            title={`${screen.title}, ${moment.label}, ${size}`}
            style={{ width: SIZE_WIDTH[size] }}
            src={`${window.location.pathname}${routeHash({ screen: screen.id, size, moment: moment.id, frame: true })}`}
          />
        </div>
      )}
    </div>
  );
}

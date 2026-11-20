/**
 * An installed app is rarely closed, so it would run the code it was opened with for days. Each time
 * it comes back to the front, at most once every few minutes, the page it was served from is asked
 * for again; when that page names a different script, a newer app is out and this one reloads into
 * it. Nothing is asked for while it is hidden, and a failed check changes nothing.
 */
const EVERY_MS = 5 * 60_000;
const SCRIPT = /src="(\/assets\/index-[^"]+\.js)"/;

/** The app's own entry script, as the page that loaded it named it. Null in development. */
const running = (): string | null =>
  [...document.scripts]
    .map((script) => new URL(script.src, location.href).pathname)
    .find((src) => /^\/assets\/index-.+\.js$/.test(src)) ?? null;

export function watchForUpdates(reload: () => void = () => location.reload()): void {
  const mine = running();
  if (!mine) return;
  let checked = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || Date.now() - checked < EVERY_MS) return;
    checked = Date.now();
    void fetch('/', { cache: 'no-store' })
      .then((response) => (response.ok ? response.text() : ''))
      .then((page) => {
        const latest = SCRIPT.exec(page)?.[1];
        // He is mid-sentence: the update waits for the next time he comes back.
        const typing = ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName ?? '');
        if (latest && latest !== mine && !typing) reload();
      })
      .catch(() => {});
  });
}

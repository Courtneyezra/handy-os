import type { PreviewSize } from './types';

export interface Route {
  screen: string | null;
  size: PreviewSize;
  moment: string | null;
  /** A bare frame draws only the moment, for the iframe the shell sizes. */
  frame: boolean;
}

/** `#/<screen>/<size>/<moment>` and `#/frame/<screen>/<size>/<moment>`. */
export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const frame = parts[0] === 'frame';
  if (frame) parts.shift();
  const [screen, size, moment] = parts;
  return {
    screen: screen ?? null,
    size: size === 'phone' ? 'phone' : 'computer',
    moment: moment ?? null,
    frame,
  };
}

export function routeHash(r: Omit<Route, 'frame'> & { frame?: boolean }): string {
  const segs = [r.screen ?? '', r.size, r.moment ?? ''].map(encodeURIComponent);
  return `#/${r.frame ? 'frame/' : ''}${segs.join('/')}`;
}

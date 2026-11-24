import { useEffect, type RefObject } from 'react';

/** Pinch a photo to zoom it, up to four times; one finger moves it while zoomed. */
export function usePinchZoom(frame: RefObject<HTMLDivElement | null>, within = '.hs-media-t') {
  useEffect(() => {
    const node = frame.current;
    if (!node) return undefined;
    type Zoomed = { img: HTMLImageElement; scale: number; x: number; y: number };
    const held = new WeakMap<HTMLImageElement, Zoomed>();
    let move:
      | { on: Zoomed; pinch: true; distance: number; scale: number }
      | { on: Zoomed; pinch: false; px: number; py: number; x: number; y: number }
      | null = null;
    const apart = (touches: TouchList) =>
      Math.hypot(touches[0]!.clientX - touches[1]!.clientX, touches[0]!.clientY - touches[1]!.clientY);
    const apply = (z: Zoomed) => {
      const mx = (z.img.clientWidth * (z.scale - 1)) / 2;
      const my = (z.img.clientHeight * (z.scale - 1)) / 2;
      z.x = Math.max(-mx, Math.min(mx, z.x));
      z.y = Math.max(-my, Math.min(my, z.y));
      z.img.style.transform = z.scale === 1 ? '' : `translate(${z.x}px,${z.y}px) scale(${z.scale})`;
      node.classList.toggle('zoomed', z.scale > 1);
    };
    const photoAt = (target: EventTarget | null) => {
      const img = (target as HTMLElement | null)?.closest?.(within)?.querySelector('img');
      if (!img) return null;
      const z = held.get(img) ?? { img, scale: 1, x: 0, y: 0 };
      held.set(img, z);
      return z;
    };
    const start = (event: TouchEvent) => {
      const on = photoAt(event.target);
      if (!on) return;
      if (event.touches.length === 2) {
        event.preventDefault();
        move = { on, pinch: true, distance: apart(event.touches), scale: on.scale };
      } else if (event.touches.length === 1 && on.scale > 1) {
        const touch = event.touches[0]!;
        move = { on, pinch: false, px: touch.clientX, py: touch.clientY, x: on.x, y: on.y };
      }
    };
    const during = (event: TouchEvent) => {
      if (!move) return;
      const z = move.on;
      if (move.pinch && event.touches.length === 2) {
        event.preventDefault();
        z.scale = Math.max(1, Math.min(4, (move.scale * apart(event.touches)) / move.distance));
        apply(z);
      } else if (!move.pinch && event.touches.length === 1) {
        event.preventDefault();
        z.x = move.x + event.touches[0]!.clientX - move.px;
        z.y = move.y + event.touches[0]!.clientY - move.py;
        apply(z);
      }
    };
    const end = (event: TouchEvent) => {
      if (!move || event.touches.length > 0) return;
      if (move.on.scale < 1.08) {
        move.on.scale = 1;
        move.on.x = 0;
        move.on.y = 0;
        apply(move.on);
      }
      move = null;
    };
    node.addEventListener('touchstart', start, { passive: false });
    node.addEventListener('touchmove', during, { passive: false });
    node.addEventListener('touchend', end);
    node.addEventListener('touchcancel', end);
    return () => {
      node.removeEventListener('touchstart', start);
      node.removeEventListener('touchmove', during);
      node.removeEventListener('touchend', end);
      node.removeEventListener('touchcancel', end);
    };
  }, [frame, within]);
}

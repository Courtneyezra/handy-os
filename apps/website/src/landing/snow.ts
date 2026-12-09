/** Falling snow on a canvas that sits behind a hero's words. No library, no pointer input. */

/** Flakes on a computer and on a phone. */
const FLAKES = { wide: 70, narrow: 35 };

interface Flake {
  x: number;
  y: number;
  r: number;
  speed: number;
  sway: number;
  phase: number;
}

/**
 * Starts the snow once the page has loaded, and returns what stops it. It pauses while the canvas is off
 * screen or the tab is hidden, and never starts for a visitor who asked for reduced motion.
 */
export function startSnow(canvas: HTMLCanvasElement): () => void {
  const context = canvas.getContext('2d');
  if (!context || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {};
  let flakes: Flake[] = [];
  let width = 0;
  let height = 0;
  let frame = 0;
  let visible = true;
  let started = false;
  const fall = (flake: Flake, top: boolean): Flake => ({
    ...flake,
    x: Math.random() * width,
    y: top ? -flake.r : Math.random() * height,
  });
  const size = (): void => {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const count = width < 768 ? FLAKES.narrow : FLAKES.wide;
    flakes = Array.from({ length: count }, () =>
      fall(
        {
          x: 0,
          y: 0,
          r: 1 + Math.random() * 2.5,
          speed: 0.4 + Math.random() * 0.9,
          sway: Math.random() * 20,
          phase: Math.random() * 6.3,
        },
        false,
      ),
    );
  };
  const draw = (time: number): void => {
    context.clearRect(0, 0, width, height);
    context.fillStyle = 'rgba(255,255,255,0.8)';
    flakes = flakes.map((flake) => {
      const moved = { ...flake, y: flake.y + flake.speed };
      context.beginPath();
      context.arc(moved.x + Math.sin(time / 1500 + moved.phase) * moved.sway, moved.y, moved.r, 0, 6.3);
      context.fill();
      return moved.y > height + moved.r ? fall(moved, true) : moved;
    });
    frame = requestAnimationFrame(draw);
  };
  const run = (): void => {
    cancelAnimationFrame(frame);
    if (visible && !document.hidden) frame = requestAnimationFrame(draw);
  };
  const seen = new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? true;
    run();
  });
  const begin = (): void => {
    if (started) return;
    started = true;
    size();
    seen.observe(canvas);
    document.addEventListener('visibilitychange', run);
    window.addEventListener('resize', size);
    run();
  };
  if (document.readyState === 'complete') begin();
  else window.addEventListener('load', begin, { once: true });
  return () => {
    started = true;
    cancelAnimationFrame(frame);
    seen.disconnect();
    window.removeEventListener('load', begin);
    document.removeEventListener('visibilitychange', run);
    window.removeEventListener('resize', size);
    context.clearRect(0, 0, width, height);
  };
}

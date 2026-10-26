/**
 * What jsdom lacks that the quote page's animations need: an `IntersectionObserver`, which
 * framer-motion's `whileInView` asks for. This one reports every element in view at once, so a
 * section animates in as soon as it is drawn. Import it before rendering the quote page.
 */
class InView {
  private readonly callback: IntersectionObserverCallback;
  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
  }
  observe(target: Element) {
    this.callback(
      [{ isIntersecting: true, intersectionRatio: 1, target } as unknown as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

if (typeof globalThis.IntersectionObserver === 'undefined')
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = InView;

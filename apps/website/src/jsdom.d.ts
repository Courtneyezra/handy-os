// jsdom ships no types and the root project has no DOM library: only what the join and quote form tests use.
declare module 'jsdom' {
  export interface FormPageElement {
    textContent: string;
    checked: boolean;
    value: string;
    click(): void;
    closest(selector: string): FormPageElement | null;
    querySelector(selector: string): FormPageElement | null;
    getAttribute(name: string): string | null;
    setAttribute(name: string, value: string): void;
    requestSubmit(): void;
  }
  export class JSDOM {
    constructor(html: string, options: { url: string; runScripts: 'outside-only' });
    window: {
      document: {
        body: { textContent: string | null };
        querySelector(selector: string): FormPageElement | null;
      };
      fetch: (url: string, init: { body: string }) => Promise<Response>;
      eval(script: string): unknown;
      close(): void;
    };
  }
}

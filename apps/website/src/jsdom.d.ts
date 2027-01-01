// jsdom ships no types and the root project has no DOM library: only what the join form's test uses.
declare module 'jsdom' {
  export interface FormPageElement {
    textContent: string;
    checked: boolean;
    click(): void;
    closest(selector: string): FormPageElement | null;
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
      eval(script: string): unknown;
      close(): void;
    };
  }
}

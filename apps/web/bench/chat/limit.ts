/**
 * The playground serves neither the Desk nor the Review log and refuses free chat in scripted mode, so
 * what would call those routes is hidden and the journey inspector is the pane the page opens on. It runs at load, from the flag the served page carries, never waiting for state.
 */
export function limitToPlayground(page: Document): void {
  for (const id of ['form', 'attach', 'camera', 'record', 'wall', 'reload'])
    page.getElementById(id)!.hidden = true;
  for (const tab of page.querySelectorAll<HTMLButtonElement>('[data-pane=desk], [data-pane=review]'))
    tab.hidden = true;
  page.getElementById('toDesk')!.textContent = 'Inspector ›';
  page.querySelector<HTMLButtonElement>('[data-pane=trace]')!.click();
}

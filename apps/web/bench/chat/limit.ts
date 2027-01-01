/**
 * The playground serves neither the Desk nor the Review log and refuses free chat in scripted mode, so
 * what would call those routes is hidden and the journey inspector is the pane the page opens on.
 */
export function limitToPlayground(page: Document): void {
  for (const id of ['form', 'attach', 'camera', 'record', 'wall', 'reload'])
    page.getElementById(id)!.hidden = true;
  for (const tab of page.querySelectorAll<HTMLButtonElement>('[data-pane=desk], [data-pane=review]'))
    tab.hidden = true;
  page.querySelector<HTMLButtonElement>('[data-pane=trace]')!.click();
}

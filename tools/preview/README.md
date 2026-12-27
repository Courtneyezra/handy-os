# Revision 15 screen preview

A dev-only page that draws every Revision 15 screen at computer and phone width, with a picker for the
screen, the size and the moment. It is a separate Vite entry outside the production build: `pnpm web:build`
never sees it, and the live routes keep today's screens.

## How a screen part adds its preview

Add `apps/web/src/r15/<surface>/<name>.preview.tsx` whose default export is a `ScreenPreview`
(`src/types.ts`):

```tsx
export default {
  id: 'desk-operate',
  title: 'Desk Operate',
  order: 1,
  moments: [{ id: 'open', label: 'Open', render: (size) => <DeskOperate size={size} {...invented} /> }],
};
```

The host finds the file by glob (`src/discover.ts`), so no list is edited. A file that does not hold the
shape shows as a red problem on the page. Until any preview file exists, the home page shows the stage 04
mock-up (`mock-ups/stages/04_r15-screens/output`). Each moment is drawn in an iframe of the chosen width, so
the screen's own media queries answer. Use invented values only; a preview reads no API and sends nothing.
The server's content policy blocks every network request except the page's own files.

## Run it

```sh
pnpm preview:build   # static build into tools/preview/dist (heavy: start it through infinitary-load-axi)
pnpm preview:serve   # serves dist at http://100.101.177.1:4291/ and nowhere else
```

The address and port are fixed in `serve.mjs`; it refuses 5173 and 4273 and every-interface binds. For
iteration, `pnpm exec vite --config tools/preview/vite.config.ts --host 127.0.0.1 --port 4292`.

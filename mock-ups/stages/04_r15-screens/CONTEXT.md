# 04 Revision 15 screens

Input: the Revision 15 design map (20 December), the Headline band kit (`packages/ui/src/band.tsx`) and
the public operator-facing fields of fixture version 4, read for their names only.

Output: `output/r15-screens-preview.html`, one playable page with six screens (Desk Operate, one chat
with two jobs, Oversee, handyman HandyCam beside the payer's page, Your homes, founder Controls), each
at computer and phone width and at two to five moments. Fonts sit in `output/fonts/` (Poppins, from
`@fontsource/poppins`). Invented people and sample numbers throughout.

Artifact: https://claude.ai/artifact/9dcCpfS44b9Rq1rQHPnkuM

Check: the page opens, every Screen, Size and Moment button redraws the frame, and nothing is cut off.

The dev preview host (`tools/preview`, see its README) shows this page on its home page until a screen
part lands a `*.preview.tsx` file, then draws those screens instead.

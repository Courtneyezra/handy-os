# Revision 15 handyman screens

Today, HandyCam, Found Work and the payer's approval page, drawn in the Headline band with the staff tab bar. They take typed props (`types.ts`) shaped after the band kit's obligation fields and read no data; live handyman routes keep today's screens, except HandyCam: `screens/HandyCamFind.tsx` draws `HandyCamScreen` from the API's find view (`liveHandyCamProps` in `fromView.ts`) behind the setting `handyman.handycam`. The previews of Today, HandyCam and the payer's page read the screen contract's fixture adapter through `fromView.ts`, which checks each view and layout against the viewer's projection before it maps them to props. `handyman-wiring.test.tsx` holds the HTML each state drew before that switch (`__golden__/`). Found Work still holds its own values.

- The handyman's screens have no field for a price, total or customer pay (`handyman.test.tsx` checks every moment). Only `PayerApprovalPage` draws amounts, in the customer look, with no mention of AI.
- Each `*.preview.tsx` holds the label of every state, reads its values through `fromView.ts`, and is found by `tools/preview` by glob.
- `node tools/photos/r15-handyman.mjs <folder>` photographs every state at phone and computer width, and each payer state beside the HandyCam state it answers.

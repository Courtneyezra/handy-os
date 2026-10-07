# Button

A pill button, 14px bold; the label names the outcome ("Book Thu 8 Oct · pay £61 deposit", "Accept job", "Refund £60").

- `hy`: amber with navy label. The customer's one main action (book and pay).
- `navy` and `line` (navy outline): customer secondary actions (Message us, Ask a question, Change the date).
- `amber`: amber-400 with slate-900 label. The handyman's and Ben's main action (Accept job, Approve and send, I'm on my way).
- `dark`: slate-900. The decision on a light card (Refund £60, Assign by hand, Ask Ben for more time).
- `slate`: slate-700 on dark screens and top bars (Running late, Call, Message).
- `ghost`: outline, secondary (Decline, Send Leon back, Call Priya). On a dark screen it turns transparent with a slate-500 border. Decline is always available and never the primary.
- `red`: outline for a destructive choice.
- `size`: `sm` (12px, 8px padding) for paired actions; `lg` (18px, 20px padding) for the on-the-day button.
- Buttons grow to fill their row; pass `block={false}` to keep them at content width. `busy` disables and sets aria-busy.
- Contrast: ghost border slate-300 (1.5:1) and red border (1.9:1) are under the 3:1 AA asks for control edges; the labels pass. Kept as drawn.

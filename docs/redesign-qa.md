# User-panel redesign: regression checklist

Run before merging each redesign phase. The redesign changes presentation only, so these check that behaviour did not move with the markup.

## 1. Expired 24-hour window: composer is template-only

Automated: `src/components/inbox/message-composer.test.tsx` ("expired 24h window: template-only").

Manual:
1. Open a conversation whose last customer message is more than 24 hours old.
2. The header pill reads "Window closed".
3. The amber hint "24-hour session expired. Use a template to re-engage." shows above the composer, with a Templates button.
4. Quick replies, Buttons, Voice, Attach and the message box are disabled. Template is enabled.

## 2. Viewer role is read-only

Automated: `src/components/inbox/message-composer.test.tsx` ("viewer role: read-only").

Manual, signed in as a member with the Viewer role:
1. Inbox: every composer pill, the message box and Send are disabled. Hovering Template shows "Read-only — your role can't send messages".
2. Top bar "+ New": every item is disabled and its tooltip says why.
3. `/contacts?new=1`, `/pipelines?new=1` and `/flows?new=1` do not open a create dialog.

## 3. New messages reach the open inbox

Live push is not wired up yet: the change feeds in `src/lib/data/realtime.ts` deliver nothing until a realtime transport (SSE) is added. This is the same on `main` and is not a redesign change. Until then, the Inbox catches up by refetching when the tab becomes visible again, and when the agent presses Refresh in the thread header.

Manual (local stack):
1. Open a conversation in the Inbox.
2. Insert a customer message for it in the database (or send one to the business number).
3. Press Refresh in the thread header. The message appears in the thread and the list row shows it as the preview.
4. Switch to another tab and back. The list and thread refetch.

**Re-test after checkpoint 1e (realtime moves to SSE).** Live updates must be checked again then, on every page that subscribes: Inbox (list and open thread), Home (refreshes its numbers on new messages), the rail's unread badge, and the bell's unread count. Expected: a new customer message appears within a few seconds without pressing Refresh or switching tabs.

## 4. Deals board: Won | Lost column

Won and lost are deal statuses, not stages. The board shows them in an end column driven by status, with a Won | Lost toggle in its header. There is no sixth column.

Automated: `src/lib/pipelines/board-drop.test.ts` (drop on Won and Lost, reopen by dragging onto a stage, no-op drops, failure handling, the 30-day window).

Manual:
1. Drag an open deal onto the end column while it shows Won. The deal leaves its stage column and appears under Won. The toast reads "Marked as won", the same as the drawer's Mark as won button. The update is the same too. There is no confirmation step: the drawer's button has none today either.
2. Switch the toggle to Lost and drop a deal. It is marked lost ("Marked as lost").
3. Drag a won deal onto a stage. It reopens in that stage ("Deal reopened") and leaves the Won list.
4. Repeat 1 and 3 with the keyboard: focus a card, Space to pick it up, arrow keys to move, Space to drop, Escape to cancel.
5. The end column shows deals closed in the last 30 days. "View all (N)" shows every closed deal on that side; "Show last 30 days" goes back.
6. The analytics strip shows the same numbers as before the redesign. Won and lost this month now share one tile.
7. As a Viewer, dropping changes nothing: the update is refused and the board refetches.

## 5. Full-screen editors and the shell

The automation builder (`/automations/new`, `/automations/<id>/edit`) is a full-screen editor. Its toolbar (back, name, Active, Save) must be fully visible above the rail and top bar. Phase B regressed this; phase F2 fixed it.

## 6. Settings on phones

At 390 px, `/settings` shows only the grouped section list. Tapping a section opens it on its own with "All settings" above it. "All settings" returns to the list. Deep links such as `/settings?tab=profile` open that section directly.

## 7. Auth and invite pages

`/login`, `/signup`, `/forgot-password`, `/reset-password` and `/join/<token>` render on the light purple surface in Google Sans. Each shows a centred card with the logo at the top, and nothing scrolls sideways at 390 px.

## 8. Typography: Google Sans

One font for the whole product: Google Sans (variable, weights 400–700), plus Google Sans Code for `font-mono`. They are loaded in `src/app/layout.tsx`. The type tokens (`text-display`, `text-h1` … `text-caption`) live in the TYPE SCALE block of `src/app/globals.css`.

Rules:
- No weight outside 400–700: no `font-light`, `font-thin`, `font-extrabold` or `font-black`. Google Sans has no 300 or 800, so the browser would fake one.
- Figures that line up in columns use `tabular-nums`. Stat and KPI tiles have it, `Table` sets it, and chart axes and tooltips get it from `.recharts-wrapper`.
- Italic is not loaded (Poppins's italic wasn't either). The few italic spots, such as template footers and WhatsApp `_italic_`, use the browser's slanted roman.

What was checked when the font changed:
- Widths: 1440 px and 390 px.
- Modes: light and dark wherever the surface has both. Marketing and the user panel are light-only; admin has both.
- Method: a headless-Chrome audit that lists every font file requested and flags visible text whose computed weight is outside 400–700, sideways scrolling, and clipped `.truncate` text.

| Area | Routes |
| --- | --- |
| Marketing | `/`, `/solutions/sales`, `/tools/whatsapp-text-formatter` |
| Auth | `/login`, `/signup` |
| User panel | `/dashboard`, `/inbox`, `/contacts`, `/pipelines`, `/broadcasts`, `/automations`, `/flows`, `/agents`, `/settings`, `/settings?tab=whatsapp`, `/dev/ui-kit` |
| Admin | `/admin`, `/admin/settings` (light and dark) |

Results:
- Only Google Sans and Google Sans Code files are requested; no Poppins or Inter.
- No text renders outside 400–700.
- Nothing scrolls sideways and nothing is truncated.

The one metric change was the 88 px rail labels. In Google Sans the longest translations ("Automatizar" 64 px, Korean "브로드캐스트" 66 px, at 11 px semibold) clipped by 1–3 px, so the label padding went from `px-1` to `px-0.5`, which leaves 67 px of room.

Manual spot check after any font or type-scale change:
1. `/dev/ui-kit`: headings, buttons, chips, stat tiles and the command palette keep their heights, and numbers in tiles and tables line up.
2. The rail at 1440 px in each locale (`NEXT_PUBLIC_APP_LOCALE`): no label ends in "…".
3. DevTools → Network → Font: only Google Sans and Google Sans Code files load.

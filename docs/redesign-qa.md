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

`/login`, `/signup`, `/forgot-password`, `/reset-password` and `/join/<token>` render on the light app surface in Inter. Each shows a centred card with the logo at the top, and nothing scrolls sideways at 390 px.

## 8. Typography: Inter

One font for the whole product: Inter (variable), plus JetBrains Mono for `font-mono`. Inter's `cv11` (single-storey a) and `ss01` (open digits) are on for the whole page. They are loaded in `src/app/layout.tsx`. The type tokens (`text-display`, `text-h1` … `text-caption`) live in the TYPE SCALE block of `src/app/globals.css`.

Rules:
- Keep UI weights between 400 and 700: no `font-light`, `font-thin`, `font-extrabold` or `font-black`. Headings are semibold (600), not bold.
- Figures that line up in columns use `tabular-nums`. Stat and KPI tiles have it, `Table` sets it, and chart axes and tooltips get it from `.recharts-wrapper`.
- Italic is not loaded (Poppins's italic wasn't either). The few italic spots, such as template footers and WhatsApp `_italic_`, use the browser's slanted roman.

What was checked when the font changed (Google Sans → Inter, with the move to a neutral palette and the labelled sidebar):
- Widths: 1440 px and 390 px.
- Modes: light and dark wherever the surface has both. The marketing site is dark by default with a light theme the visitor can switch to (sun/moon button in the navbar, remembered in localStorage, applied before first paint), the user panel is light-only (the sign-in pages pair the form with a dark brand panel), and admin has both.
- Method: a headless-Chrome audit that lists every font file requested and flags visible text whose computed weight is outside 400–700, sideways scrolling, and clipped `.truncate` text.

| Area | Routes |
| --- | --- |
| Marketing | `/`, `/solutions/sales`, `/tools/whatsapp-text-formatter` |
| Auth | `/login`, `/signup` |
| User panel | `/dashboard`, `/inbox`, `/contacts`, `/pipelines`, `/broadcasts`, `/automations`, `/flows`, `/agents`, `/settings`, `/settings?tab=whatsapp`, `/dev/ui-kit` |
| Admin | `/admin`, `/admin/settings` (light and dark) |

Results:
- Only Inter and JetBrains Mono files are requested.
- No text renders outside 400–700.
- Nothing scrolls sideways and nothing is truncated.

The 88 px icon rail was replaced by a 240 px sidebar with full section names, grouped under CRM, Marketing and Automation, so the old rail-label width limits no longer apply.

Manual spot check after any font or type-scale change:
1. `/dev/ui-kit`: headings, buttons, chips, stat tiles and the command palette keep their heights, and numbers in tiles and tables line up.
2. The sidebar at 1440 px in each locale (`NEXT_PUBLIC_APP_LOCALE`): no label ends in "…".
3. DevTools → Network → Font: only Inter and JetBrains Mono files load.

## 9. Collapsible sidebar

The sidebar collapses to icons from the "Collapse" button at its foot. The choice is stored in `localStorage` under `rail-collapsed`, and the root boot script sets `data-rail="collapsed"` on `<html>` before first paint, so the page never jumps.

Check after changing the shell:
1. Collapse at 1440 px: only icons show, each has a tooltip, the Inbox unread badge sits on the icon, and page content moves left to fill the space.
2. Reload: the sidebar stays collapsed with no flash of the wide version.
3. A screen reader still reads every section name and the group labels while collapsed.
4. Below `lg` the sidebar is hidden and the bottom tab bar is unchanged.

## 10. AI agent and Settings → AI model

The model and API key moved from the AI agent page to **Settings → AI model** (`?tab=ai-model`). The AI agent page now holds the agent: status, identity (name), model (read-only, with a link to Settings), trigger, behaviour, hand-off and knowledge base, with a live test chat in a phone frame beside it. Migration `0019_ai_agent_profile.sql` adds `agent_name`, `trigger_mode` and `trigger_keywords` to `ai_configs`.

Saving in Settings sends `POST /api/ai/config` with the model fields only. Saving on the agent page sends `PATCH /api/ai/config`, which never touches the keys and never calls the provider. Each leaves the other's fields as they are.

Check after changing either screen:
1. With no model: the agent page shows "No AI model connected" with a "Connect a model" link (owners and admins only), the form is disabled and the phone says to connect a model.
2. Connect a model in Settings (Test key, then Connect). The agent page shows the provider and model as Connected; the agent's earlier name, instructions and switches are unchanged.
3. On the agent page, set a name, choose Keyword, add two keywords and save. Reload: the values are kept, keywords lower-cased. Saving Keyword with no keywords is refused.
4. Send a message in the test phone: the reply comes back; with unsaved changes the phone says the test uses the saved version.
5. Change the model in Settings and save: the agent's name, trigger and instructions are unchanged.
6. As an agent (role): the page is read-only and the test chat works. As a viewer: read-only, test chat unavailable.
7. Triggers on a real number: "New conversations only" answers a first message from a new contact but not a message in an older chat; "Keyword" answers only messages with a keyword; once the agent has replied in a chat, it keeps replying there up to the reply limit.

## 11. Inbox look

Outgoing bubbles are a soft indigo tint with dark text (no longer solid indigo), the chat area has a faint dot background (`.chat-wallpaper`), and the composer is a floating card. Check: links, ticks (read = blue), the AI badge, template chips and buttons, and reply quotes are all readable inside outgoing bubbles.

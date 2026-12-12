# Operator HUD (Console 02)

The operator HUD is served as the MCP widget `ui://jarvis/dashboard-v1.html`.
Its source is split into small files under `src/mcp/hud/` (template, one CSS
file per style block, `script.js`) plus fonts and the backdrop photo in
`src/mcp/assets/`. `src/mcp/hud/bundle.mjs` joins them, at load time, into the
one self-contained page that both the MCP server and `GET /hud` serve. It is a projection over the Jarvis HTTP API.
It does not own tasks, reminders, quotes, approvals, or missions.

On a loopback bind the HTTP server also serves the same page at `GET /hud`
(for example `http://127.0.0.1:3000/hud`). That route is public only because
the bind is loopback. The HTML contains no token. The page fetches
`GET /api/v1/hud/snapshot` with no `Authorization` header and refuses write
tools. A non-loopback bind returns 404 for both routes. Since the HUD source
was split there is no single HTML file to open from disk: use `GET /hud`.
`src/mcp/dashboard-preview-host.html` iframes `/hud`, so it works only when
served from the same loopback origin. It does not inject a sample snapshot.

## Layout

Console 02 is the 55-inch landscape frame: a dark weathered bronze bezel drawn as
a filled SVG ring (so the coast stays visible through the opening), shaded rivets, and a domed title
plate `JARVIS TOTALITY` / `CONSOLE 02` that breaks the top edge. The engraved
sub-plate reads `OPTIMIZED TOTALITY STATE`. The live reading under it is
`status.status`, or `UNKNOWN` until status arrives. Smoked glass with amber
corner brackets sits over a photographic dusk coast
(`src/mcp/assets/coast-dusk.jpg`, inlined so the widget stays one file).
Empty meters still draw their chrome: thick segmented ring dials, a large
bee-and-tree medallion inside a layered amber gauge (decorative arcs, not a
percent), chart grids, parked dial needles, vertical Core Analyzer channels,
and an unlabelled tactical node sketch. The reading stays `UNKNOWN`.
Headers use an inlined Rajdhani subset (SIL OFL 1.1, see
`src/mcp/assets/Rajdhani-OFL.txt`). The loopback page allows that face with
`font-src data:` and does not load a font CDN.
On a 1920×1080 desktop one bezel fills the viewport. The brand plaque sits on
the upper-left glass and reads THE BEEZ TREEZ once, with Property Solutions
under it. The chips sit on the upper-right, and the nav is one row under the
title. The focus frame is a thick weathered steel-and-brass bezel with rivets
and a curved glass vignette. The coast is a muted dusk. Plates are smoked
teal glass with thin outlines and small-caps titles. Empty meters keep dim
grids, ghost traces, tick rails, and dial faces. The core is the large centre
instrument. The tactical node sketch is drawn on the coast, not in a second
box. The two cream gauges overlap the bottom bezel. Decorative chart traces
are labelled ornament and are not readings. Desktop, tablet, and phone
collapse the same regions; they do not get a second data model.

Now and Next 3 reserve a content-sized row above the analyzer. On a wide
desktop, the three queued tasks sit side by side with their clear actions;
the decorative core shrinks to leave those controls usable. Development
status stays ahead of decorative rails. Tactical inbox titles scroll above
their heading rather than painting over it. The browser layout check uses
synthetic tasks and inbox titles, and checks Focus, Task Board, and reduced
motion without contacting a runtime. Below the desktop breakpoint, the
overview grows with its content instead of clipping the tactical section.
On shorter desktop viewports, the right status column scrolls within the frame
so live task counts, integration state, and network details keep their full height.
The rounded Console 02 bezel and enlarged title treatment apply only to wide
Focus. Other views retain the original frame opening so it cannot cover their
header. Narrow Focus content is inset from the fixed side borders.

| Zone      | What it shows                                                              | Mount                               |
| --------- | -------------------------------------------------------------------------- | ----------------------------------- |
| Now       | The first active durable task and its one primary action (`complete_task`) | `#current-task`, `#current-actions` |
| Next 3    | The following active tasks, at most three                                  | `#focus-queue`                      |
| Readiness | Runtime layers from `status.layers`                                        | `#readiness-percent`                |
| Crew      | Always `UNKNOWN`. Jarvis has no crew roster                                | `#panel-crew`                       |
| Ops       | Persistence reachability, authentication, schema                           | `#right-provider`                   |
| Upcoming  | Next reminders                                                             | `#right-reminder-list`              |
| Recent    | This session's operator feed                                               | `#activity-list`                    |

Other views stay on the top rail: Task Board, Reminders, Operations, Live Work,
Systems, Settings. Operations is the business and home projection (projects,
quotes, enquiries, invoices, errands, scheduled jobs, inbox, activity). Do not
add a parallel Home or Business view that reads a second way.

The primary action stays **clear task**. The concept's "Start" button is not a
Jarvis operation, so it is not on the board.

## Quote follow-up and "Mark as sent"

Quotes are chased 7 days after they were sent (owner decision, 2 Dec 2026).
The Operations register shows when each open quote was sent (`CHASE · SENT 9 D
AGO` in amber once due, `EXPIRES 5 DEC` within 7 days, or `NOT SENT`), and Today
shows "N quotes to chase" only when some are due.

A quote sent outside Jarvis (from Outlook, by hand) is recorded in the quote
inspector: open the quote, enter who it went to and the day, and press **Mark
as sent**. This calls `POST /api/v1/quotes/{quoteId}/revisions/{revision}/sent`
(loopback, same-origin) and stores an `externalSend` record on the finalized,
open revision. It sends nothing. **Clear hand-marked send** removes it
(`DELETE` on the same path). A hand-marked send counts as sent for follow-up
and the brief, is labelled as recorded by hand, and never changes Jarvis's own
delivery receipts. It is not carried onto a new revision. The control appears
only on the browser HUD (`/hud`), not in the MCP preview.

The inspector also has **Accepted** and **Declined** for an open, finalized
quote. They record the outcome through `POST
/api/v1/quotes/{quoteId}/commercial-outcome` (now also loopback same-origin),
which closes the quote's follow-up. **Reopen quote** puts an accepted or
declined quote back to open (`POST …/commercial-outcome/reopen`); an expired
quote stays expired.

## Quote from photos

Operations has a **Quote from photos** panel (browser HUD only, hidden in the
MCP preview). It sends up to 4 photos, shrunk on the device, to `POST
/api/v1/quotes/photo-drafts`. It then shows the measure-on-site checklist first,
followed by the photo-cited findings. It stores nothing and drafts no prices or
measurements. Like the HUD's other buttons it needs no token from the
same-origin page on a loopback bind, including a phone signed in through
Tailscale Serve. See [quote-from-photos.md](./quote-from-photos.md).

## New quote

Operations has a **New quote** form (browser HUD only, hidden in the MCP
preview). Pick a client or add one by name, enter the quote number, then one
line per item: description, quantity (as measured) and unit price ex GST.
The line amounts, subtotal, GST (10%, on by default) and total update as you
type, rounded the same way Jarvis rounds them. **SAVE DRAFT QUOTE** saves a
draft revision through `POST /api/v1/quotes`. It sends nothing to anyone;
review and finalise as usual. The status line shows the total Jarvis saved.

- Nothing is filled in for you: a line with a description but no quantity or
  price is refused, never guessed. Fully blank lines are skipped.
- Saving needs the Convex persistence provider; without it Jarvis answers 503
  and the form says nothing was saved.
- Like the HUD's other buttons, listing and adding clients and saving the
  draft need no token from the same-origin page on a loopback bind (including
  a phone signed in through Tailscale Serve). Editing or deleting a client
  still needs the token.
- If adding a new client works but the quote save fails, the client stays and
  is selected, so retrying doesn't add it twice.

## Reminder alerts

A reminder that falls due while `/hud` is open is toasted, logged in the
activity panel and spoken once by NOLAN ("Reminder. <title>"). See
`docs/operators/reminder-alerts.md`, which also covers phone pushes that work
with the HUD closed.

## Owner decision queue

The Approvals panel in Systems links to `/settings/owner-decisions`, the
owner decision queue. The HUD itself still does not approve, reject or execute
and holds no token; decisions are recorded on that separate page. See
`owner-decisions.md`.

## NOW chip and backdrop

There is one limits NOW chip, `#limits-now-chip`, ranked
`STOPPED > UNKNOWN > WARN > OK > NO LIMIT`. It links to `/settings/limits` and
is not editable. While the quota store is unread the chip stays `UNKNOWN`.

Every Console 02 plate reads something real; a reading that has not arrived
shows `UNKNOWN`, never a guessed value. Longer honesty notes sit on the control
title, not on the plate.

- **Predictor Core**: dated reminders and booked jobs due on each of the next
  7 days, plus overdue.
- **Waveform Analysis**: NOLAN's response time over 10 minutes (`/healthz`
  every 15 s on `/hud`).
- **Stability Monitor**: HOST, BRAIN, STORE and LINK needles from the live status.
- **System Load**: host CPU, the 1-minute load average across cores.
- **System Efficiency**: tasks cleared out of all tasks.
- **System Overview**: layer readiness, persistence reachability and `zState`,
  as words rather than invented percents.
- **Data List**: one row per source the HUD reads (store, tasks, reminders,
  quotes, inbox, activity, approvals), with whether its last read worked and how
  fresh it is. A last LIVE FEEDS row reports whether the cached GitHub, network
  and host readings are fresh (amber after 15 min, 90 s and 90 s). Snapshot rows
  turn amber once the snapshot is older than 45 s, and red means the read failed.
  A source this view does not carry reads "not read here".
- **Tiles**: active tasks, reminders and inbox item count.
- **Network Integrity**: internet (TCP connect to `1.1.1.1:443`), Convex (TCP
  connect to the `CONVEX_URL` host), Wi-Fi quality and signal
  (`/proc/net/wireless`), LAN address and gateway (default route), and
  Tailscale. These are read on the host at most every 15 s.
- **Dev Status**: the running commit (`JARVIS_SOURCE_VERSION`) against GitHub
  `main`, plus CI on `main`, open pull requests, Live Work and the last merge.
  These come from unauthenticated read-only GETs on fixed paths of the public
  repository. They go through the GitHub read plane's egress guard
  (`guardedGitHubFetch`: `api.github.com:443` only, redirects refused) and are
  cached for 5 minutes. No credential is used. GitHub allows 60 unauthenticated
  calls an hour per address, shared with anything else on the same connection,
  so repeat reads send `If-None-Match` and reuse the cached body on a `304`,
  which GitHub does not count. If the limit is still spent, the plate says
  "GitHub rate limit, back <time>" and no call is made until GitHub's reset time.
- **AUX Telemetry**: temperature, fan, memory, disk, power and uptime from
  `/proc` and `/sys`. A sensor the host lacks reads `no sensor`.
- **Tactical Overlay**: inbox item titles; it does not invent facility names.
- **Core Analyzer**: persistence, z-state, limits, presence and Live Work, as
  words, with the slider thumbs parked.

Host, network and development readings ride only on the loopback
`GET /api/v1/hud/snapshot` (`host`, `network`, `development`). The MCP
dashboard omits them.

The instrument backdrop is separate. `deriveBackdropSeverity` uses the same
rank on readings that actually arrived:

- no status yet → `UNKNOWN` (grey, slow)
- `status` unavailable or `zState` suspended, or a critical inbox item, or limits `STOPPED` → `STOPPED`
- degraded status, high/elevated inbox item, live-work `REPAIR_REQUIRED` or `INDETERMINATE`, or limits `WARN` → `WARN`
- status `ok` → `OK` (sage, calm)

An unread limits chip does not grey out a known runtime. Unread is not a
measured outage. The plate is the committed dusk photograph. Severity tints
that photograph. The canvas stays transparent and draws drifting cloud,
surf shimmer, window twinkle, and pulsing links. It never draws
telemetry numbers. It pauses while `document.hidden` is true, and it draws one
still frame labelled `INSTRUMENT STILL` when `data-console-motion="reduce"` or
`prefers-reduced-motion: reduce` applies. Internal pixels stay at or under
1920×1080.

## Data contract

Every value comes from the dashboard snapshot (`show_jarvis_dashboard`) or from
a tool the widget already calls. Until that field has been received, the board
says `UNKNOWN`, `CONNECTING`, or `NONE` after a real empty read. It does not
keep sample people, sample counts, or a fixture snapshot.

| Reading                                                                  | Source                                                  | Before the read                                       |
| ------------------------------------------------------------------------ | ------------------------------------------------------- | ----------------------------------------------------- |
| Tasks, reminders, brief, quotes, inbox, activity, live work, credentials | Dashboard snapshot                                      | Unknown / unavailable, not an empty success           |
| Load chip                                                                | `tasks` array received                                  | `Load · UNKNOWN`                                      |
| Next chip                                                                | `reminders` array received                              | `Next · UNKNOWN`; `NONE` only after a real empty list |
| Presence                                                                 | `deriveHudPresence(status)` in `src/hud/hudPresence.ts` | `CONNECTING`                                          |
| Approvals                                                                | Operations inbox `toolActions` source only              | `UNKNOWN`                                             |

Presence does not invent `listening`, `processing`, or `executing`. Those need
a runtime field that `SystemStatus` does not have.

Approvals are inspect-only. `src/hud/hudApprovalLifecycle.ts` maps proposal,
inspection, receipt, and reconciliation into display stages. Missing receipt
observation is `OUTCOME UNKNOWN`, not failure. The widget does not call
approve, reject, or execute, and it does not store `JARVIS_APPROVAL_TOKEN`.
`canSubmitApproval` means the HTTP operator path could accept a decision. It
does not authorise the widget. The dashboard snapshot has no proposal list, so
the Approvals panel reports the inbox source status instead of scanning every
project.

## Adding a panel

Built-in panels are registered by `seedHudPanels`. Add another from the widget
console, or from a script that runs after the widget loads:

```javascript
window.JarvisHud.registerPanel({
  id: "shed-queue",
  zone: "rail",
  mount: "shed-queue-list",
  title: "Shed queue",
  render(state) {
    const mount = document.getElementById("shed-queue-list");
    if (!mount) return;
    mount.replaceChildren();
    const reading = state.brief && state.brief.errands;
    if (!reading) {
      mount.textContent = "UNKNOWN";
      return;
    }
    // Render reading.open with textContent. Do not invent a count.
  },
});
```

Rules:

1. `id` is lowercase letters, digits, and hyphens, at most 64 characters.
2. Put the mount element in `src/mcp/hud/dashboard-v1.template.html` and give it a `data-hud-panel`.
3. Write with `textContent`. Do not use `innerHTML`.
4. If the field is missing, show `UNKNOWN` or the existing unavailable copy.
5. Do not add a delete control, a credential, or a new write tool.
6. Extension `render` runs at the end of `render()`. A throw leaves the mount
   as it was.

Tokens already on the board: cream `#e8dfd0`, brass `#d98938`, sage `#a8c58b`,
danger `#ff5c75`, glass `rgba(6, 10, 16, 0.36)`. The older warm-instrument
stops `#c47b4a`, `#d7a15f`, `#ff7a18` stay in `--violet`, `--green`, `--orange`,
and `--brand-gradient`. From 1400px wide the header chrome tightens so the
frame fits a 1920×1080 display. Settings controls stay at least 44px.

## What came from the earlier HUD snapshots

From the Codex snapshot, adapted to current `main`:

- `src/hud/hudPresence.ts` and `src/hud/hudApprovalLifecycle.ts`, with their tests
- the approvals boundary (inspect on the HUD, decide on the HTTP operator path)
- a preview host that only iframes the real widget

Not carried over, because they would regress fail-closed behaviour or duplicate
a view `main` already has:

- the preview host's hard-coded tasks, reminders, and presence fixture
- separate Home / Work / Business views (Operations already projects those registers)
- widget approve / reject / execute controls

Claude's snapshot was an earlier `dashboard-v1.html`. Current `main` already
has the operations inbox, activity timeline, live work, quote inspector,
errands, scheduled jobs, and the settings rail. Nothing in that file was ahead
of `main`, so no Claude panel was copied in.

## Safety

Loopback binding, credential-free widget output, and no delete controls stay as
they are. See [chatgpt-preview.md](chatgpt-preview.md),
[operations-inbox.md](operations-inbox.md), and
[limits-settings.md](limits-settings.md).

## Run this branch locally

Node.js 24 (`typescript/.nvmrc`). There is no separate HUD build: `npm run start:http`
runs `src/http/main.ts` through `tsx`. The page is `GET /hud` on the loopback bind
only. It does not send `JARVIS_SERVICE_TOKEN`.

From the repository root:

```bash
git checkout cursor/team-board-hud-4cb7
cd typescript
nvm use
npm ci
```

Put the local env in `typescript/.env.local` (untracked). The HTTP server reads it
before listen. Defaults are enough for the HUD:

```text
JARVIS_SERVICE_TOKEN=<existing strong service token>
JARVIS_TIMEZONE=Australia/Melbourne
PERSISTENCE_PROVIDER=json
```

Leave `JARVIS_HTTP_HOST` unset or set it to `127.0.0.1`. A non-loopback host is
refused, and `/hud` is 404 off loopback. `JARVIS_HTTP_PORT` defaults to `3000`.
`PERSISTENCE_PROVIDER` defaults to `json`. Convex is opt-in and needs
`CONVEX_URL` plus the same service token.

```bash
npm run start:http
```

Open http://127.0.0.1:3000/hud. Liveness, which does not need the token, is
`curl --silent --show-error http://127.0.0.1:3000/healthz`.

To return to the release line, stop the server with Ctrl-C. The shell is still
in `typescript/`:

```bash
cd ..
git checkout main
cd typescript
nvm use
npm ci
npm run start:http
```

If the machine was on a pinned release tag rather than `main`, check that tag
out instead of `main`.

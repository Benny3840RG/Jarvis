# Reminder alerts

Until now a reminder only showed as overdue when the HUD was opened. Nothing
went off at the reminder's time. Reminder alerts close that gap in two places.

## 1. Phone push through ntfy (works with the HUD closed)

The HTTP service (`npm run start:http`) runs a small loop that reads the
reminder list every 30 seconds. When a reminder with an exact time falls due,
it sends a push to an [ntfy](https://ntfy.sh) topic. The ntfy app on your
phone shows a deliberately generic notification:

> **Reminder**
> You have a reminder. Ref 0f4c2a9e.

The title, due time and any other detail never leave the machine. Open the
HUD over Tailscale to see what the reminder is. `Ref` is the first part of the
delivery id, the same on every send of that reminder, so a repeat is easy to
match.

It is off until a topic is set. To turn it on:

1. Install the ntfy app on your phone (App Store or Google Play).
2. In the app, subscribe to a new topic with a long random name, for example
   `jarvis-` followed by 20 or more random letters and numbers. On the public
   ntfy.sh server anyone who knows the name can read the topic, so treat the
   name like a password.
3. On the machine that runs Jarvis, add this line to `typescript/.env.local`
   (never to a committed file: this repository is public):

   ```
   JARVIS_REMINDER_ALERT_NTFY_URL=https://ntfy.sh/<your-topic>
   ```

4. Restart the HTTP service. The start-up log says
   `Reminder alerts are on: due reminders are pushed to ntfy.`

Optional settings:

| Variable                            | Meaning                                                                                                                                                            |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `JARVIS_REMINDER_ALERT_NTFY_TOKEN`  | Access token for a protected topic or a self-hosted ntfy server. Sent to ntfy as `Authorization: Bearer`; never placed in the notification or its buttons.         |
| `JARVIS_REMINDER_ALERT_INTERVAL_MS` | How often reminders are checked, 5000 to 300000. Default 30000.                                                                                                    |
| `JARVIS_REMINDER_ACK_BASE_URL`      | This Jarvis's Tailscale origin, e.g. `https://<host>.<tailnet>.ts.net`. Adds an **OK** button to each notification. Unset: no button, every send ends unconfirmed. |

### Delivery records

Every reminder occurrence (reminder + due time) gets one durable delivery
record with a stable delivery id, stored next to the reminders:
`data/jarvis-reminder-deliveries.json` (mode 0600) on JSON, the
`reminderDeliveries` table on Convex. A send is claimed in the record before
it leaves and completed after, so:

- a restart never sends the same occurrence twice;
- a crash between the send and the record is recovered once the two-minute
  claim runs out: the occurrence is sent again **with the same id**, and the
  record logs `claimed interrupted`;
- two Jarvis processes sharing a store cannot both send an occurrence;
- a reminder whose time passed while Jarvis or the internet was down is sent
  once when it is back, marked **late** ("You have a late reminder."), as long
  as it is less than 24 hours overdue. Older ones are recorded as expired, not
  sent;
- when tracking first starts (first run after this upgrade, or a corrupt
  delivery file that was moved aside), anything that fell due earlier is
  recorded as expired, never replayed.

Each record keeps its last 32 events. The service log has one line per event,
with ids and categories only, for example
`reminder-delivery sent delivery=… reminder=… detail=first`.

### Sending, acknowledging and retrying

Delivery and acknowledgement are separate.

- **Transport failures** (ntfy unreachable, 5xx, 408, 429, timeout) are retried
  with back-off from 30 seconds up to 5 minutes, for as long as the reminder is
  less than 24 hours overdue. A refusal (any other 4xx) is tried three times,
  then recorded as failed.
- **OK button**: tapping it records the reminder as acknowledged. It works over
  Tailscale only; the button carries the delivery id and nothing else.
- **No OK after 15 minutes**: a normal reminder is not sent again; it is
  recorded as unconfirmed. An important reminder is sent once more with the
  same id, and recorded as unconfirmed if there is still no OK 15 minutes
  later. Nothing is sent after that. An OK that arrives late still counts.

### Priority and delivery mechanism

Both are chosen when the reminder is created and never change:

- `priority`: `normal` (default) or `important` (critical and pilot test
  reminders).
- `deliveryMechanism`: `server` (default, this ntfy push) or
  `apple-reminders` (the iPhone's own Reminders app; Jarvis sends nothing for
  it and records no delivery).

### iPhone Shortcut: request a reminder

One Shortcut creates a reminder through
`POST https://<host>.<tailnet>.ts.net/api/v1/reminders` over Tailscale Serve:

1. **Ask for Input** (text): the reminder title.
2. **Ask for Input** (text): when, in your own words ("tomorrow 9am").
3. **Choose from Menu**: Normal / Important.
4. **Choose from Menu**: Phone push (server) / Apple Reminders.
5. If Apple Reminders: **Add New Reminder** with the title and time on the
   phone itself.
6. **Get Contents of URL**: method POST, header
   `Idempotency-Key: shortcut-<Current Date as yyyyMMddHHmmss>`, JSON body
   `{"title": …, "due": {"text": …}, "priority": "normal"|"important",
"deliveryMechanism": "server"|"apple-reminders"}`.

Retrying with the same Idempotency-Key returns the same reminder, also after a
server restart. A Shortcut retry therefore never makes a duplicate.

Rules:

- The ntfy URL must be `https` (plain `http` only for a server on the same
  machine), must name a topic, and must not carry a user name, password,
  query or fragment. `JARVIS_REMINDER_ACK_BASE_URL` must be a bare `https`
  origin. A bad value stops the service at start-up rather than leaving alerts
  silently off.
- Only reminders with an exact time alert. A reminder with due text but no
  time already shows the "will not go off" nudge.
- Moving a reminder to a new time makes a new occurrence with a new id.
  Dismissing or deleting it stops it.
- The loop only reads reminders. It never changes or deletes them.
- `nolan sec halt` stops the loop with the other runtimes, and resume starts
  it again.
- Backups (`npm run backup -- export|verify|restore`) include the delivery
  records. A restore keeps every delivery id and never replays a reminder that
  was already sent. Restoring a backup made before delivery tracking treats the
  backup time as the start of tracking.

### Not yet verified on real devices

Everything above is covered by automated tests with a controlled clock. None of
it has been witnessed on Benny's server and iPhone yet. In particular:

- whether the ntfy iPhone app shows and runs the **OK** (`http`) button. The
  ntfy docs describe `http` actions but do not say which platforms support
  them;
- that the phone reaches the OK endpoint through Tailscale Serve;
- the Shortcut itself;
- Apple Reminders firing with the server and internet down (test 8).

## 2. HUD speaks the reminder (when the HUD is open)

While `/hud` is open, it checks its reminder list every 5 seconds. A reminder
that fell due since the page opened, and within the last 2 minutes, is
announced once:

- a "Reminder: …" toast,
- a "Reminder due" line in the activity panel,
- NOLAN says "Reminder. <title>" in the same voice as replies (ElevenLabs,
  or the browser voice as fallback).

If NOLAN is mid-reply, the reminder waits up to a minute for the reply to
finish, then cuts in. A reminder that fell due before the page was opened or
reloaded is not announced there; the phone push, when set up, covers it. A browser may block
sound until the page has been tapped once after loading.

This part needs no settings. It runs on the HUD's normal snapshot refresh, so
a reminder made somewhere other than this HUD can be up to about a minute late
here. The phone push has no such delay.

# Reminder alerts

Until now a reminder only showed as overdue when the HUD was opened. Nothing
went off at the reminder's time. Reminder alerts close that gap in two places.

## 1. Phone push through ntfy (works with the HUD closed)

The HTTP service (`npm run start:http`) runs a small loop that reads the
reminder list every 30 seconds. When a reminder with an exact time falls due,
it sends one push to an [ntfy](https://ntfy.sh) topic. The ntfy app on your
phone shows it as a normal notification:

> **Jarvis reminder**
> Call Dave, due 7:00 am.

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

| Variable                            | Meaning                                                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `JARVIS_REMINDER_ALERT_NTFY_TOKEN`  | Access token for a protected topic or a self-hosted ntfy server. Sent as `Authorization: Bearer`.       |
| `JARVIS_REMINDER_ALERT_INTERVAL_MS` | How often reminders are checked, 5000 to 300000. Default 30000, so an alert is at most about 30 s late. |

Rules:

- The URL must be `https` (plain `http` only for a server on the same
  machine), must name a topic, and must not carry a user name, password,
  query or fragment. A bad value stops the service at start-up rather than
  leaving alerts silently off.
- Only reminders with an exact time alert. A reminder with due text but no
  time already shows the "will not go off" nudge.
- Each reminder alerts once per due time. Moving it to a new time alerts
  again at the new time; dismissing or deleting it stops it.
- A reminder that fell due while Jarvis was down is still sent if it is no
  more than 30 minutes late. Older ones stay on the overdue list and are not
  replayed.
- A failed push is retried on the next two checks, then dropped.
- Which alerts went out is kept in memory only. Restarting the service within
  30 minutes of a reminder can send that one reminder a second time.
- The loop only reads reminders. It never changes or deletes them.
- `nolan sec halt` stops the loop with the other runtimes, and resume starts
  it again.
- Only the reminder title and due time leave the machine, in the push body.

## 2. HUD speaks the reminder (when the HUD is open)

While `/hud` is open, it checks its reminder list every 5 seconds. A reminder
that fell due in the last 2 minutes is announced once:

- a "Reminder: …" toast,
- a "Reminder due" line in the activity panel,
- NOLAN says "Reminder. <title>" in the same voice as replies (ElevenLabs,
  or the browser voice as fallback).

If NOLAN is mid-reply, the reminder waits up to a minute for the reply to
finish, then cuts in. Announced reminders are remembered for the open page
only (the HUD keeps browser storage for display preferences), so reloading the
HUD within 2 minutes of a reminder can announce it again. A browser may block
sound until the page has been tapped once after loading.

This part needs no settings. It runs on the HUD's normal snapshot refresh, so
a reminder made somewhere other than this HUD can be up to about a minute late
here. The phone push has no such delay.

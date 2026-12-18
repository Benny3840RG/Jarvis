# NOLAN Persistent Presence v1: design for steps 5–7

Status: design only (17 Dec 2026). Nothing here is built, no permission has
been changed, and no account has been created. Each step below names the
decision it still needs from Benny. Steps 1–4 (delivery records,
acknowledgement, priority, delivery mechanism) are built and do not depend on
these.

## Step 5 (A): 17:00 check-in from Outlook

**Decision needed:** add the delegated Microsoft Graph permission
`Calendars.Read` to Jarvis's Outlook sign-in. Today the approved scopes are
`offline_access`, `Mail.ReadWrite`, `Mail.Send` and `User.Read`
(`typescript/src/auth/microsoftDelegatedOAuth.ts`). Adding a scope is a
permission change, so it is held. Benny would also have to consent again.

Design:

1. **Reader.** A read-only `OutlookCalendarReader` calls Graph `calendarView`
   for tomorrow 00:00 to 24:00 Australia/Melbourne. It returns either
   `{ ok: true, events }` or `{ ok: false, reason }`. It never returns an empty
   list for an error: a token failure, timeout, 4xx or 5xx is `ok: false`.
   Read-only by construction: GET only, no write scope requested.
2. **Schedule.** A `DailyCheckInRuntime` in the HTTP service. It computes 17:00
   Melbourne for today with the existing zone code in
   `src/reminders/due.ts`, so daylight-saving changes are handled the same way
   as reminders.
3. **One message a day, through the delivery record.** The check-in is an
   occurrence like a reminder, with key `checkin:YYYY-MM-DD` and due time
   17:00. It goes through the same claim, send, record, retry and late logic,
   so restarts and crashes cannot send it twice or lose it.
   - Success: "Your check-in for tomorrow is ready." This is sent even when
     nothing is on. The detail is on the HUD over Tailscale.
   - Unreadable calendar: "Check-in failed: the calendar could not be read."
     Recorded as a failed check-in, never as an empty day (owner decision 1).
4. **Measurement for test 1.** A check-in counts only if its record shows a
   successful calendar read and `firstSentAt ≤ 17:05`. A failure notice, a late
   send or no record counts against 14/14.

Open question: should the check-in be `important`, so it gets one OK retry?
Suggested: yes, because missing it is the failure test 1 measures.

## Step 6 (B): independent heartbeat with Healthchecks.io

Evaluated from healthchecks.io's own pages (pricing, docs, HTTP API,
configuring checks, self-hosting), read on 17 Dec 2026. **No account was
created.**

What the pages say:

- Free "Hobbyist" plan: $0, "Monitor 20 jobs", "100 log entries per job". No
  SMS credits are listed for it.
- Pinging is `GET/POST https://hc-ping.com/<uuid>`, with `/start`, `/fail` and
  `/<exit-status>` variants. No API key is needed to ping. The docs say to
  treat check UUIDs as secrets, and not to ping one check more than 5 times a
  minute.
- Checks have a period and a grace time. Alerts go out when the grace time
  ends. The pages state no minimum or maximum period or grace, and no alert
  latency guarantee.
- Notifications named: email, webhooks, SMS, Slack, PagerDuty, Pushover and
  others. **ntfy and Telegram are not named** on the pages read.
- Open source (BSD 3-clause) and self-hostable. Self-hosting at home would
  defeat the point; the hosted service is what makes it off-site.

Design:

- Jarvis pings `hc-ping.com/<uuid>` every 60 seconds from the HTTP service.
  The UUID lives in `.env.local` as a secret, never in the repository.
- Check period 5 minutes, grace 5 minutes. If pings stop, the alert should go
  out about 10 minutes after the last ping, inside the 15 minutes test 5
  allows. This is unverified until it is measured on a real outage.
- The alert must reach the iPhone **without the home internet**. Email or
  Pushover to the phone over mobile data does that. Delivering the alert
  through ntfy would need Healthchecks' webhook integration to POST to the
  ntfy topic; the docs read do not show that it works, so it must be tested.

Decisions needed: create the account (Benny); which alert channel (email,
Pushover, or webhook to ntfy).

## Step 7 (C): automated, encrypted, off-site, verified backups

Requirements from Benny: configurable schedule, hardware-independent,
encrypted off-site, and verified restoration.

Design:

1. **One command does the whole cycle:** `npm run backup -- scheduled <dir>`.
   It runs export (which now includes delivery records), then verify in
   isolated storage, then hands the verified file to an encryption-and-upload
   command named in configuration. A failure at any stage exits non-zero and
   logs which stage failed.
2. **The schedule is the operating system's**, not Jarvis's: systemd timer,
   launchd or Windows Task Scheduler, from examples in the operator docs. The
   command itself is the same everywhere.
3. **Encryption and off-site copy:** a configured command such as `restic` or
   `age` plus `rclone`. Which tool, and where the copy goes, is Benny's
   decision; nothing is chosen or installed here. Jarvis never stores the
   encryption key in the repository.
4. **Verified restoration:** every run verifies the archive before upload. A
   periodic restore drill (for example weekly) downloads the latest off-site
   copy, decrypts it and restores it into empty scratch storage. The
   heartbeat check from step 6 also gets a `/fail` ping when a backup run
   fails, so a broken backup alerts like a dead server.

Decisions needed: encryption tool, off-site destination, schedule.

Known gap: the classic backup covers the JSON or Convex core stores
(reminders, tasks, state, memory domains) and now delivery records. It does
not cover the business stores. That is archive v4's job, and v4 is still
partial (see `docs/operations/local-v1-recovery-gap-analysis.md`).

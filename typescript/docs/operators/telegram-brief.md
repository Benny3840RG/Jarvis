# Telegram morning brief

`npm run telegram:brief` reads NOLAN's daily brief from the local Jarvis HTTP
API (`GET /api/v1/brief`) and sends it as one plain-text message to your
Telegram chat. It is the first slice of the Telegram channel (#966).

**Read-only.** The brief changes nothing in Jarvis. To ask NOLAN questions by
text, see [Ask NOLAN by text](#ask-nolan-by-text) below (#968). To stage a task
or reminder for your approval, see
[Stage a change for approval](#stage-a-change-for-approval).

## What you get

```text
NOLAN brief, Mon 14 Dec

Today: 2 jobs
• Hedge trim, Kirsten
• Stump grind

Reminders due: 1
• Rego renewal

Quotes awaiting a reply: 1 ($1,850.00)
• Q-104 $1,850.00

Draft quotes to finish: 2
Later this week: 3 jobs
```

Sections only appear when they have something in them. Lists show up to 5
items, then `…and N more`. On a quiet day the message says `Nothing booked today
and nothing due.`

## What leaves your machine

The message goes to Telegram's servers. It contains:

- job titles;
- reminder titles;
- quote numbers and totals;
- counts of draft quotes, unpaid invoices and errands.

It contains no client names, addresses, phone numbers or emails, **unless you
typed them into a job or reminder title**. Whether Australian privacy law covers
this for your business has not been checked. Until it has, keep client details
out of titles.

## Set up (owner)

1. In Telegram, message `@BotFather`, send `/newbot` and follow the prompts. It
   gives you a bot token. Treat the token like a password.
2. Open a chat with your new bot and send it any message.
3. Find your chat id. One way is to open
   `https://api.telegram.org/bot<token>/getUpdates` in a browser and read
   `message.chat.id`. That puts the token in your browser history, so clear it
   afterwards.
4. Add both values to `typescript/.env.local` on the machine that runs Jarvis:

   ```text
   JARVIS_TELEGRAM_BOT_TOKEN=<token>
   JARVIS_TELEGRAM_OWNER_CHAT_ID=<chat id>
   ```

   `JARVIS_SERVICE_TOKEN` must already be set there, because the brief is read
   through the Jarvis HTTP API.

5. Start Jarvis HTTP as usual. Then send one brief by hand:

   ```bash
   cd typescript
   npm run telegram:brief
   ```

   On success it prints `NOLAN brief sent to Telegram (message <id>).`

## Every morning

The command sends once and exits, so any scheduler works. This means it moves
unchanged from the Lenovo to the final server.

A cron line for 6:30am, if the machine's clock is set to Melbourne time:

```text
30 6 * * * cd /path/to/Jarvis/typescript && npm run telegram:brief >> ~/.jarvis/telegram-brief.log 2>&1
```

Cron's `PATH` may not include the Node 24 from `nvm`. If the log says `npm: not
found`, use the full path to `npm`.

## Failures

| Exit and message                                                         | Meaning                                                                                                                                                          |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `... is off: set JARVIS_TELEGRAM_BOT_TOKEN and ...`                      | Neither variable is set. Nothing was sent.                                                                                                                       |
| `... is required when ... is set`                                        | Only one of the two is set.                                                                                                                                      |
| `... is not a Telegram bot token` / `must be a numeric Telegram chat id` | A value is malformed. The value is never printed.                                                                                                                |
| A Jarvis API error                                                       | Jarvis HTTP is not running, a store could not be read, or the service token is wrong. It tried four times over about four minutes. Nothing was sent to Telegram. |
| `Telegram refused sendMessage (401)`                                     | The bot token was revoked or mistyped.                                                                                                                           |
| `Telegram refused sendMessage (400): Bad Request: chat not found`        | Wrong chat id, or you never messaged the bot.                                                                                                                    |
| `Telegram sendMessage request failed: ...`                               | No network, or no answer within 15 seconds.                                                                                                                      |

The bot token never appears in any message or log line from this command.

## Ask NOLAN by text

`npm run telegram:listen` keeps running and answers your messages to the bot.
It uses the same two variables as the brief, and Jarvis HTTP must be running.

| You send                            | NOLAN replies with                                                         |
| ----------------------------------- | -------------------------------------------------------------------------- |
| `brief`, `today`, `what's on today` | the daily brief, as above                                                  |
| `tomorrow`, `what's on tomorrow`    | jobs booked for tomorrow (not done) and reminders due tomorrow, with times |
| `add task …`, `remind me to …`      | a proposal staged for your approval (see below)                            |
| `help`, `/start`                    | a short list of shortcuts                                                  |
| anything else                       | NOLAN's own answer, the same as talking to him on the HUD                  |

A shortcut counts only when it is the whole message, so `will it rain tomorrow?`
goes to NOLAN.

**Talking to him (25 Dec 2026).** Any other message goes to the same conversation
service as the HUD: he can answer questions, search the web, look up your jobs,
quotes, clients, tasks and reminders, and use and add to what he remembers about
you. He follows the thread until you leave it for 30 minutes or Jarvis restarts.
What he remembers lasts longer than that. Messages can be up to 2,000 characters.
Voice notes and photos are ignored.

**What leaves your machine now.** Before this change no AI model read your
messages. Now each one goes to Anthropic, with the records he looks up to answer
it, as HUD speech already does. His answers go through Telegram and stay in that
chat, and **they can include client names, contact details and prices if you ask
about them**. Telegram bot chats are not end-to-end encrypted. Whether Australian
privacy law covers this for your business has not been checked.

**Changes still wait for you.** However you word it, a change you text is only
staged, and you approve it on the Approvals page. He never saves it at once, as
speech on the HUD can. The one exception is his memory: `remember that…` and
`forget…` take effect straight away. Sending or marking quotes can't be done by text.

If Jarvis is down, the reply is `I can't reach Jarvis right now. Try again shortly.`

### Stage a change for approval

Two kinds of message stage a change. Neither changes anything until you approve
it on the Approvals page (`/settings/approvals` on Jarvis HTTP) with your
separate approval token. Telegram has no way to approve, so one message can
never both propose and approve a change.

| You send                             | Staged as                                                     |
| ------------------------------------ | ------------------------------------------------------------- |
| `add task Sharpen chainsaw`          | add task "Sharpen chainsaw", category personal                |
| `remind me to call Sam tomorrow 9am` | reminder "call Sam", due tomorrow 9am                         |
| `remind me to order bar oil`         | reminder "order bar oil" with no due time (the reply says so) |

- **Times it reads.** `tonight at 8` and similar go to NOLAN, who reads more
  ways of saying a time. The shortcut itself reads a day and a time at the end, such as `tomorrow 9am`,
  `today 3pm`, `monday 2:30pm`, or a date like `20/12/2026 9am`. An `at` before
  the time is fine. A time neither of them can read (`friday`,
  `in 2 hours`) stays in the title, and the reminder has no due time.
- **The time is fixed when it is staged.** `tomorrow 9am` means the day after
  you sent it, in `JARVIS_TIMEZONE`, even if you approve it later. Your wording
  is kept beside it.
- **Where it shows up.** On the capture project, `nolan-voice` (or
  `JARVIS_VOICE_PROJECT_KEY`), the same project voice uses. If that project is
  not commissioned yet, the reply is `Not staged: Jarvis isn't set up to take
proposals yet.` Run `npm run commission:voice-project` once.
- **No duplicates.** Each proposal is tied to your chat and the message id. If
  Telegram delivers the same message again, the reply is `Already staged for
your approval` and nothing new is staged.
- **Limits.** Titles up to 200 characters. Saying it another way works too
  (`we're out of bar oil`), including errands, tick-offs and cancelled reminders;
  NOLAN stages it the same way. Texting "yes" or "approve" approves nothing.

**When you decide.** After you approve, reject or revoke a proposal on the
Approvals page, or it expires, NOLAN tells you in Telegram, once:

```text
Approved: add task “Sharpen chainsaw”.
Check the Approvals page to see that it ran.
```

Rejected, expired and revoked proposals say that nothing was changed. An approval
notice does not say the change was made, because the proposal's state records the
approval, not the run. The Approvals page shows whether it ran.

- The listener checks each proposal it staged after every poll, about every 25
  seconds, with `GET /api/v1/projects/{projectId}/tool-actions/{actionId}`.
- It watches at most 20 proposals, dropping the oldest, and stops watching one
  after 7 days with no message.
- The list is kept in memory. After a restart, proposals staged before it get no
  notice. Check the Approvals page for those.
- If the notice can't be sent, or Jarvis can't be read, it tries again next round.
  A proposal that no longer exists is dropped quietly.

It goes through `POST /api/v1/capture/proposals` with the service token. The
proposal is a T1, non-destructive tool action, proposed by `user`.

**Who gets an answer.** Only text messages in your private chat with the bot,
from the chat id in `JARVIS_TELEGRAM_OWNER_CHAT_ID`. Anyone else who finds the
bot gets no reply. Their messages are not passed to Jarvis and their text is not
logged. Group chats are ignored, even yours.

**Stranger alerts.** When another account sends the bot a fresh private text
message, NOLAN tells you in your chat:

```text
An unknown Telegram account (id 555123) messaged NOLAN.
It was ignored and got no reply. Further messages from it today won't be reported.
```

The alert carries only the account's numeric id, never its name, username or
message text. You get at most one alert per account in 24 hours, and at most 5
alerts in 24 hours in total, so many accounts can't flood your chat; the log
notes when the limit is reached. Stale messages, group chats and non-text
messages from strangers raise no alert. If an alert fails to send, the log says
so and it is not retried. The alert count is kept in memory, so a restart can
repeat an alert. Nothing gives a stranger access: to change who can talk to the
bot, change `JARVIS_TELEGRAM_OWNER_CHAT_ID`.

**Delivery and restarts.** A message counts as handled once its reply is sent
(or once it is ignored). Telegram is told at the next poll. If a reply fails to
send, that message is kept and retried after the backoff below. If the listener
stops or crashes between sending a reply and its next poll, the last batch is
read again after a restart, so you may occasionally get the same answer twice.
Messages older than 10 minutes when the listener sees them are skipped. That
ends retries, and a restart doesn't answer a pile of old questions.

**How it connects.** It long-polls Telegram (`getUpdates`), so it only makes
outbound connections. There is no webhook and no open port. Only one listener
can poll a bot at a time. A second one, or a webhook set on the bot, makes
Telegram answer `409`, and the log says so.

### Keep it running

The listener backs off after errors (5 s, doubling to 60 s) and stops cleanly on
Ctrl-C or `SIGTERM`. A systemd user service is one way to keep it running:

```ini
# ~/.config/systemd/user/nolan-telegram.service
[Unit]
Description=NOLAN Telegram listener

[Service]
WorkingDirectory=/path/to/Jarvis/typescript
ExecStart=/path/to/node24/bin/npm run telegram:listen
Restart=on-failure
RestartSec=30

[Install]
WantedBy=default.target
```

Then `systemctl --user enable --now nolan-telegram`. Logs go to
`journalctl --user -u nolan-telegram`. They hold counts and errors only, never
message text.

## Revoke the bot

If you lose your phone, or think the token leaked:

1. In `@BotFather`, send `/revoke` and pick the bot. The old token stops working
   at once.
2. Put the new token in `.env.local`, or delete both variables to turn the brief
   off.

A leaked token can send messages as your bot and read messages sent to it.
It also lets someone fetch your updates before the listener does. It gives no
write access to Jarvis: the listener only answers your chat id, and changes are only staged. But whoever
holds the token could read what you and NOLAN have been saying.

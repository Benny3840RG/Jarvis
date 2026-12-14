# Telegram morning brief

`npm run telegram:brief` reads NOLAN's daily brief from the local Jarvis HTTP
API (`GET /api/v1/brief`) and sends it as one plain-text message to your
Telegram chat. It is the first slice of the Telegram channel (#966).

**Read-only.** It changes nothing in Jarvis and does not read messages you send
to the bot. Replies and changes are later slices.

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

| Exit and message                                                         | Meaning                                                                                  |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `... is off: set JARVIS_TELEGRAM_BOT_TOKEN and ...`                      | Neither variable is set. Nothing was sent.                                               |
| `... is required when ... is set`                                        | Only one of the two is set.                                                              |
| `... is not a Telegram bot token` / `must be a numeric Telegram chat id` | A value is malformed. The value is never printed.                                        |
| A Jarvis API error                                                       | Jarvis HTTP is not running, or the service token is wrong. Nothing was sent to Telegram. |
| `Telegram refused the message (401)`                                     | The bot token was revoked or mistyped.                                                   |
| `Telegram refused the message (400): Bad Request: chat not found`        | Wrong chat id, or you never messaged the bot.                                            |
| `Telegram request failed: ...`                                           | No network, or no answer within 15 seconds.                                              |

The bot token never appears in any message or log line from this command.

## Revoke the bot

If you lose your phone, or think the token leaked:

1. In `@BotFather`, send `/revoke` and pick the bot. The old token stops working
   at once.
2. Put the new token in `.env.local`, or delete both variables to turn the brief
   off.

A leaked token can send messages as your bot and read messages sent to it. In
this slice it gives no access to Jarvis.

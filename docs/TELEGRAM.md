# Messages in Telegram

The message about new concerts after a crawl (#9) can come in Telegram, besides or instead of
the one under the bell. It is the same message by the same conditions (Settings →
Notifications), with every artist's dates in it and a link to the list. Reminders of a saved trip come here as well
([TRIPS.md](TRIPS.md)), with a link to the trip. Without a bot the settings say that Telegram isn't set up, and nothing else changes.

## Setting it up

1. In Telegram, write to [@BotFather](https://t.me/BotFather): `/newbot`, a name, a user name
   that ends in `bot`. It answers with a token.
2. Give the web app `TELEGRAM_BOT_TOKEN` and `PUBLIC_URL` (the address users open the app at)
   in its environment. The token never goes into the database: a copy of the database must not
   be able to write to anybody.
3. Each user connects their own chat: Settings → Notifications → Connect Telegram.

**One bot per server.** Two servers that read one bot's messages take them from each other
(Telegram answers 409). The bot must not have a webhook either.

## How a chat is connected (`lib/telegramChat.ts`)

A bot can't write to a person first, so the person has to start. "Connect Telegram" makes a
random code that works once and for ten minutes; the database has only its hash. The link
`https://t.me/<bot>?start=<code>` opens the chat, and Start sends the code to the bot. While
the settings page waits, it asks `GET /api/settings/telegram` every three seconds, and that
reads the bot's new messages (`getUpdates`). So the server needs no address that Telegram can
reach, and asks for nothing when nobody is connecting. Codes from groups are ignored.

`TelegramChat` keeps the chat's id and the account's name, to show which one it is.
Disconnecting deletes the row.

## How a message is sent (`lib/telegramOutbox.ts`)

`tellUsers()` (the job `news`), and `tell()` for a trip, write one `Notification` for both channels. `inApp = false`: the user
switched the bell off, and it isn't shown there. `telegramAt`: to be sent, not before this
moment. Once a minute the app sends what is due (`lib/jobSchedule.ts`).

| Telegram answers | What happens |
|---|---|
| it arrived | `telegramAt = NULL` |
| 429, 5xx, nothing | again after 10, 20, 40, 80 and 160 minutes, or as long as they say |
| 400: can't read the formatting | once more as plain text |
| 403, or 400 "chat not found" | the user blocked the bot, or the token is another bot's: the chat is disconnected and the bell switched on |

What never arrives, or is more than a day old, is shown under the bell in the end, also to those
who have it switched off. Without a token everything goes there. `telegramAt` is moved on before each try, so a crash in between
sends a message twice at worst.

`INGEST_WORKER_ENABLED=false` turns the sending off along with the worker.

## Tests

`tests/fake-telegram.ts` stands in for Telegram: `tests/telegram.test.ts` (connecting, sending,
failures), `ui-tests/telegram.spec.ts` (the settings), `tests/telegram-text.test.ts` (the text).
`TELEGRAM_API_URL` points the app at it.

# A user's own backup

Settings → Backup: one file with everything that is the user's, and such a file back in, on this server or on another (#326).
The copy of the whole database is another thing (#171).

## What is in it, and what isn't

- **In it:** marks with notes and the private flag, followed artists with favorites and Last.fm's old play counts, countries, settings
  (home city, airports, news, trips, visas, privacy), saved trips and what the user wants to be told about them, what they turned down
  (weeks, artists, concerts for a trip), the plays collected from Spotify, and the concerts all that is about.
- **Not in it:** ways to sign in, connections and their tokens (Spotify, Google Calendar, Telegram), friends, notifications. The list with
  the reasons is `NOT_EXPORTED` in `lib/backup/export.ts`.
- **It can be read by whoever has it.** The visas are encrypted in the database with this server's secret, which no other server has; in
  the file they are open, as the notes are. The page says so.

`tests/backup-complete.test.ts` fails on a table of a user's, a column of one or a setting that nobody has decided about.

## The format (`lib/backup/format.ts`, an example: `tests/backup-v1.json`)

JSON, `{ app: "concert-tracker", version: 1, madeAt, settings, countries, artists, marks, trips, weeks, plays, concerts }`.

- **No ids of a server.** A concert is named by its page's address, an artist by name and MBID, a country by its code, a day as
  `2027-03-05`. Times are Unix seconds.
- `concerts` has each concert as the ingest takes it (`listing`), when the source last had it, whether it is gone, and the addresses of
  others that were merged into it.
- `plays`: `at` and `track` are as long as each other, `track` is a place in `tracks`. `files` are the times a history file covers.
- **The same data makes the same file**, but for `madeAt`.
- **Another version:** a server refuses a file of a newer one than it knows and reads all older ones. A new field that older servers may
  ignore needs no new version; whatever they would get wrong does. `tests/backup-v1.json` stays as it is, so that it can always be read.

## The import (`lib/backup/import.ts`)

First a dry run, which writes nothing and says what would change; then the same for real.

- **The newer one wins, nothing is deleted.** For marks, settings, follows and trips the time of the last change decides. An empty note
  never replaces one, a private mark never becomes public, and hiding the marks from friends is only ever switched on. A trip
  gets the concerts of both sides, whichever is newer: one may be missing only because that server didn't know it. One the user took
  out here, or that doesn't fit into the days and between the concerts it has here now, comes only with a newer file.
- **Friends see no mark they didn't see before.** If the file hides all marks from them and this server doesn't, the marks come in private.
- **Nor a trip:** whether friends see a trip (`Trip.shown`) isn't in the file. An imported one is shown to nobody until the user switches it on; one
  that is here already stays as it is. Who joined whose trip (`Trip.groupId`) is this server's own, so it isn't in the file either.
- **News in Telegram alone** become news under the bell in the file, because the chat isn't in it. A chat that is connected here stays on.
- **The same file a second time changes nothing.**
- **A concert** is found by the number in its address, also when it was merged into another since. One the server doesn't know is left out
  and named; only an admin's import stores it, with the ingest's own writer and in turns with it, because concerts belong to everybody.
- **Nobody gets a message** about imported concerts and marks: they count as old. A trip is news-free from its import on, as if it was
  planned then; what its user was told about a visa is in the file, so it isn't told again. The prices of its flights aren't: they are
  looked up anew.
- **Plays both servers have collected count once.** What a history file covers replaces what was collected in that time.
- **Broken off in the middle:** each piece is a transaction of its own, so what is stored is right, and the same file again does the rest.
- **It is a stranger's input.** An entry that can't be read is left out and counted; a file whose frame or plays are damaged is refused.
  Packed it has 9.5 MB at most, 40 MB unpacked, and one is read at a time.

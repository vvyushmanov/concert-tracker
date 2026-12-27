# A user's own backup

Settings → Backup: one file with everything that is the user's, and such a file back in, on this server or on another (#326).
The app can also put such a file on the user's Google Drive [once a day](#a-copy-on-google-drive-libdrivebackup).
The copy of the whole database is another thing (#171).

## What is in it, and what isn't

- **In it:** marks with notes and the private flag, followed artists with favorites and Last.fm's old play counts, countries, settings
  (home city, airports, news, trips, visas, privacy), saved trips with the flights, trains and buses chosen for them, what was paid for housing and what the user wants to be told about them, what they turned down
  (weeks, artists, concerts for a trip), the plays collected from Spotify, and the concerts all that is about.
- **Not in it:** ways to sign in, connections and their tokens (Spotify, Google Calendar, Google Drive, Telegram), friends, notifications. The list with
  the reasons is `NOT_EXPORTED` in `lib/backup/export.ts`.
- **It can be read by whoever has it.** The visas are encrypted in the database with this server's secret, which no other server has; in
  the file they are open, as the notes are. The page says so.

`tests/backup-complete.test.ts` fails on a table of a user's, a column of one or a setting that nobody has decided about.

## The format (`lib/backup/format.ts`, an example: `tests/backup-v2.json`)

JSON, `{ app: "concert-tracker", version: 2, madeAt, settings, countries, artists, marks, trips, weeks, plays, concerts }`.

- **No ids of a server.** An artist is named by name and MBID, a country by its code, a day as `2027-03-05`. Times are Unix seconds.
- `concerts` has each concert as it is shown (`listing`, in the form the ingest takes), when the source last had it, whether it is gone,
  and its `sources`: every listing it has, with what that one says itself and since when (#345). One that a search has found has the
  `artist` it was asked about by name, for the number in its id is this server's own, and the `pages` it was seen on.
- **A concert has a `name`**, by which the marks, trips and weeks call it: its day and address, and a number if that isn't enough. The
  address alone won't do, for a band's tour page is the page of all its dates (#345). The name means nothing outside the file.
- `plays`: `at` and `track` are as long as each other, `track` is a place in `tracks`. `files` are the times a history file covers.
- **The same data makes the same file**, but for `madeAt`.
- **Another version:** a server refuses a file of a newer one than it knows and reads all older ones. A new field that older servers may
  ignore needs no new version; whatever they would get wrong does. `tests/backup-v1.json` and
  `backup-v2.json` stay as they are, so that they can always be read. In version 1 a concert's address was its name, and nobody
  wrote down what each listing says.

## The import (`lib/backup/import.ts`)

First a dry run, which writes nothing and says what would change; then the same for real.

- **The newer one wins, nothing is deleted.** For marks, settings, follows and trips the time of the last change decides. An empty note
  never replaces one, a private mark never becomes public, and hiding the marks from friends is only ever switched on. A trip
  gets the concerts of both sides, whichever is newer: one may be missing only because that server didn't know it. One the user took
  out here, or that doesn't fit into the days and between the concerts it has here now, comes only with a newer file.
  The flights, trains and buses chosen for it, and what was paid for housing, are the newer side's; a file that has none takes none away.
- **Friends see no mark they didn't see before.** If the file hides all marks from them and this server doesn't, the marks come in private.
- **Nor a trip:** whether friends see a trip (`Trip.shown`) isn't in the file. An imported one is shown to nobody until the user switches it on; one
  that is here already stays as it is. Who joined whose trip (`Trip.groupId`) is this server's own, so it isn't in the file either.
- **News in Telegram alone** become news under the bell in the file, because the chat isn't in it. A chat that is connected here stays on.
- **The same file a second time changes nothing.**
- **A concert** is found by the number of one of its listings, also when it was merged into another since. Else by its
  days, city, venue and artists, by the ingest's own rules for what is one show (`lib/sameShow.ts`): this server may have it from
  elsewhere. Without a number the venue may have changed since: then its page, day, city and headliner say it. What a search has found
  is compared as a new answer of it would be (`lib/sameEvening.ts`); when this server's own search has found it in another city since, it
  stays there, and the mark comes to it. Two shows of one band on one day are two, as they are in the file. One the server doesn't
  know is left out and named; only an admin's import stores it, with the ingest's own writer and in turns with it, because concerts belong to everybody.
- **Nobody gets a message** about imported concerts and marks: they count as old. A trip is news-free from its import on, as if it was
  planned then; what its user was told about a visa is in the file, so it isn't told again. The prices of its flights aren't: they are
  looked up anew.
- **Plays both servers have collected count once.** What a history file covers replaces what was collected in that time.
- **Broken off in the middle:** each piece is a transaction of its own, so what is stored is right, and the same file again does the rest.
- **It is a stranger's input.** An entry that can't be read is left out and counted; a file whose frame or plays are damaged is refused.
  Packed it has 9.5 MB at most, 40 MB unpacked. One backup at a time is made or read on a server (`lib/backup/turn.ts`): a large one
  takes some hundred MB of memory meanwhile.

## A copy on Google Drive (`lib/driveBackup/`)

The user switches it on in Settings → Backup. Then the job `drive-backup` looks at each user's backup once a day and puts a copy on
their Google Drive if something of theirs has changed. Without an app at Google the settings say so, and the rest works as before.

### Setting it up

Once, by the owner of the server, on top of [Setting up Google](SIGN_IN.md#setting-up-google). In the same project:

1. [Switch on the Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com). Without it the settings say that
   it is not switched on.
2. **Google Auth Platform → Data access → Add or remove scopes**: add `https://www.googleapis.com/auth/drive.file`. Google doesn't count
   it as sensitive.
3. **Audience** has to say "In production". In "Testing" each permission ends after seven days.

### What is there

- A folder `Concert Tracker (<address of the server>)` with files `concert-tracker-<day>.json`, just as the download makes them. The user
  can read, move and download them; one they have changed doesn't count as a copy any more.
- `drive.file` is the narrowest permission there is: the app sees the files **the app at Google** has made, and nothing else. So a server
  with the same app sees the copies of the others and offers them for the import, with their address. One with an app of its own sees
  none: there the user downloads the file from their Drive and imports it.
- **What stays:** the last copy of each of the last ten days that have one, and the last one of each of the last twelve months that have
  one. So what is lost by mistake can be found for months, also after the next copies are made without it. Each server deletes only
  its own copies for this user, for good and not into the bin, and only once a new one has arrived.

### How a copy is made (`copy.ts`)

1. The next look is put an hour ahead (`DriveBackup.nextAt`), so that a crash doesn't begin it again at once, nor another process.
2. Google is asked what is there. Nothing about the copies is kept here: a deleted one, or a folder in the bin, is no special case.
3. The backup is made, and a sum of it, without the time and the concerts: these change with every crawl and aren't the user's. Each
   file has its sum in `appProperties`, which only this app sees. The same sum as the newest copy's: nothing is copied, unless that
   one is over 30 days old.
4. The text is read as an import would read it. What couldn't be imported is trouble now, not on the day it is needed.
5. It is uploaded, and Google's MD5 of it must be the right one.

A file is a copy if the MD5 it has now is the one this app has written on it.

`DriveBackup.state` says how it stands:

| State | Why | Then |
|---|---|---|
| `ok` | | again in 23 hours |
| `retry` | no answer, too many requests, an error at Google or here | again every hour; after two days without a good look the user is told |
| `refused` | their Drive is full, the API isn't switched on, the app's secret is wrong, or the backup is over 40 MB | again every six hours, and the user is told at once |
| `ended` | the permission was taken back or ran out | the user is told, and has to allow it again |
| `off` | switched off | the copies stay, and so does the token, to give the permission back with |

They are told once, by a notification that leads to the settings. A full Drive or a permission that is over is the user's own affair: the
job says `DONE`. Anything else is `PARTIAL`, an error of this server's `FAILED`.

**Copies from before** are found when it is switched on, on a new server for example. Then the settings offer them for the import first,
and the first new copy is made a day later. `DriveBackup.foundBefore` keeps that question open until Google has answered once.

**Switched off**, the app still has Google's permission, until the user disconnects Google under Account: [why](GOOGLE_CALENDAR.md#how-it-works-libgooglecalendar).

Tests: `tests/drive-backup.test.ts`, `ui-tests/drive-backup.spec.ts`. Google is `tests/fake-google.ts`.

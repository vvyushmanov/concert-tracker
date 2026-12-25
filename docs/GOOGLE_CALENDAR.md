# The calendar "Concerts" in Google Calendar

What a user marks as Going gets into their Google Calendar by itself, into a calendar of its own
called "Concerts" (#237, part of #195), and changes there when the concert does. It is switched on in
**Settings → Calendar**. Without an app at Google the settings say so, and nothing else changes. One
concert at a time, into any calendar, works without all this: the Calendar button of a concert (#232).

## Setting it up

Once, by the owner of the server, on top of [Setting up Google](SIGN_IN.md#setting-up-google). In the same project:

1. [Switch on the Google Calendar API](https://console.cloud.google.com/apis/library/calendar-json.googleapis.com).
   Without it the settings say that it is not switched on.
2. **Google Auth Platform → Data access → Add or remove scopes**: add
   `https://www.googleapis.com/auth/calendar.app.created`. If the page lists it as sensitive, Google
   shows a warning first ("Google hasn't verified this app"), and people go on by **Advanced**.
3. **Audience** has to say "In production". In "Testing" each permission ends after seven days.

Two servers can share the app. Then a user who disconnects Google on one of them takes the permission
from the other, too: Google knows only the app. A Google project for each server keeps them apart.

## What gets there

- Every concert to come that is marked Going: whole days, not busy, with the venue, the line-up, the
  link to the tickets and one back to this app.
- **Another date, place or line-up**: the entry changes. Only what is different is sent, so a start time,
  a color or a reminder the user has set there stays. Another date takes the start time away.
- **No longer listed** by the source: the entry stays, and its title says so.
- **The mark is taken off**: the entry goes. A concert that is over stays as it was.
- **The user deletes an entry there**: it stays away, until they take the mark off and set it again.

The permission is the narrowest there is for this: the app can make calendars and change those it has
made. It sees none of the user's others.

## How it works (`lib/googleCalendar/`)

| | |
|---|---|
| `api.ts` | the requests, and what an answer means |
| `entries.ts` | what an entry says, and what of it is different from what was sent |
| `sync.ts` | one user's calendar as it should be; everybody's, as the job `calendar` |
| `account.ts` | switching it on and off, what the settings show |

`syncCalendar()` compares the marks with `CalendarEntry`, where each row has what was sent last. If
nothing is different, Google isn't asked. It runs

- right after a click on a mark, in the background (`PATCH /api/concerts/{id}`),
- after each crawl, once duplicates are merged, and once a day (`lib/jobSchedule.ts`). Then it also looks
  whether the calendar is still there and the permission still good,
- from the settings, "Look now".

An entry's ID is made here and stored before it is sent. So if the answer gets lost, the next try finds
the entry there (409) and doesn't make a second one. One user's calendar is worked on by one run at a time.

`GoogleCalendar.state` says how it stands, and `nextAt` when a round tries it again after trouble. The
other calendars don't wait for that one. A click on a mark and "Look now" always try at once.
The job says `PARTIAL` for as long as one is in trouble, also between two tries.

| State | Why | Then |
|---|---|---|
| `ok` | | |
| `retry` | no answer, too many requests, an error at Google | again every hour; after two days the user is told |
| `refused` | the API isn't switched on, or the app's secret is wrong | again every six hours, and the user is told at once |
| `gone` | the user deleted the calendar there | left at that; the settings offer to make it again |
| `off` | switched off | switched on again, it goes on with the same calendar, unless that was deleted |
| `ended` | the permission was taken back or ran out | the user is told, and has to allow it again; the calendar goes on where it was |

They are told once, by a notification that leads to the settings, and not while it has never worked yet.

Switching it on is the way to Google of [SIGN_IN.md](SIGN_IN.md#how-it-works-liboauthflowts) with
`?to=calendar`. It asks for the account that signs the user in here, if there is one; else the account
signs them in from then on. The refresh token is stored encrypted (`lib/secretBox.ts`). When they switch
it off, they choose whether the calendar there stays. Disconnecting Google under Account switches it off,
too; the calendar stays.

**Only disconnecting Google gives the permission back** (`lib/google/disconnect.ts`). Google takes back
everything a user has allowed the app, whichever token it is told: if switching the calendar off did
that, the copies of their backup on Google Drive ([BACKUP.md](BACKUP.md)) would end with it. So the token stays until then, also
with what is switched off. A user whose
only way in is Google can't disconnect it here, but take the permission back
[in their Google account](https://myaccount.google.com/connections). An image from before #326 still
gives it back when the calendar is switched off.

Tests: `tests/google-calendar.test.ts`, `ui-tests/google-calendar.spec.ts`. Google is `tests/fake-google.ts`.

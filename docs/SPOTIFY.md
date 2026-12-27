# Spotify

A user can connect their Spotify account (#165, part of #16). What they listen to is then counted
for the artists they follow, and they can follow artists from there
(#179). They can also sign in with it (#196, [SIGN_IN.md](SIGN_IN.md)). Without it, or after it has gone, the app works as before with what it has.

## Listening on the page (#178)

`Artist.spotifyId` is the artist on Spotify. The metadata job takes it from the link MusicBrainz has
for the artist's MBID (`lib/metadata/spotifyIds.ts`), never from a search by name. MusicBrainz's search gives the links
of 50 artists at once, and a second request says which of them are still good. Those it has none for
are asked about one by one, 100 per run: whom somebody follows first, then who has an upcoming concert. "No link" is asked again after 30 days, a
failure with the next run. When the MBID turns out to be a stranger's, the ID goes
with it. An ID that a user chose (`spotifyIdSource` = `user`, below) stays.

With an ID, the artist's page has Spotify's embedded player, and a performer in a concert's line-up is
a button that opens it (`app/components/SpotifyPlayer.tsx`). It needs no account here and none of the
setup below: who is signed in to Spotify in that browser hears whole songs, others previews. Before
the button is pressed nothing is loaded from Spotify.

## Photos (#181)

With the server's key, the metadata job takes Spotify's photo of an artist with an ID, if fanart.tv has
none: [ARTIST_IMAGES.md](ARTIST_IMAGES.md). Nobody has to connect an account for that.

## Setting it up

1. The owner of the server needs Spotify Premium. On
   [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard) create an app with
   **Web API** ticked. It is on the Personal tier: for the owner and at most five more people.
2. Give it the redirect address `<where users open this app>/api/spotify/callback`. It must match
   to the letter. `https` is a must, except on one's own machine: there it is
   `http://127.0.0.1:3000/api/spotify/callback`, and the app has to be opened at `127.0.0.1` too.
   Spotify doesn't take `localhost`. An app can have several, such as one for staging.
3. Copy the client ID and the client secret into **Global settings**. (`SPOTIFY_CLIENT_ID` and
   `SPOTIFY_CLIENT_SECRET` in the environment fill them on the first start.)
4. Everybody else who wants to connect goes on the app's list, **User Management** in the dashboard.
5. Each user: Settings → Spotify → Connect Spotify.

The address is `PUBLIC_URL`. Without it, it is the one the browser asked for.

## Connecting (`lib/spotify/account.ts`)

`GET /api/spotify/connect` sends the user to Spotify, and they come back to `GET /api/spotify/callback`,
as with Google: [SIGN_IN.md](SIGN_IN.md). The code is exchanged for a refresh token, which is stored
encrypted (`lib/secretBox.ts`). Whoever signs in with Spotify later gives the connection a newer one. The key comes from `AUTH_SECRET`, so a copy of the database on
another server can't use it, and after a change of `AUTH_SECRET` everybody connects again.

The app asks for everything it can use at once (`SCOPES`), so that nobody has to connect again for
the next feature: to read plays, follows, top artists, the library and playlists, to follow artists,
and to make private playlists. Whoever connected before it asked for all of that goes on counting
plays; the settings say what is missing. The user's yes lasts 180 days and can't be made longer,
except by connecting again.

Every request for a user takes its access token from `lib/spotify/token.ts`. With a new one Spotify
may send a new refresh token, and then the old one stops working: two that refresh at the same
moment would take each other for the end of the connection.

## Collecting (`lib/spotify/collect.ts`, `job.ts`)

Spotify remembers the last 50 plays. The web process asks for them every half hour for each
connected user, and stores each play once in `SpotifyPlay`, for the track's first artist.
`SpotifyAccount.nextAt` is moved on before asking, so two pods never ask twice.

If the list is full and even its oldest play is newer than the newest one stored, some in between
may be lost. The settings say from when to when.

| Spotify answers | What happens |
|---|---|
| nothing, 5xx, 429, or something unreadable | `retry`: again in half an hour, or when `Retry-After` says. After a day without an answer the user is told |
| 403, 404, 410, or `invalid_client` | `refused`: the user is told, and it is asked once a day |
| `invalid_grant` | `ended`: the user is told, and it isn't asked again until they connect |

Each round in which somebody is due leaves a `JobRun` row (`job=spotify`), which the Deliveries page
and the metrics show. It is `PARTIAL` as long as somebody gets no answer, also between two tries.

Users are told once for each trouble, under the bell. A week before the 180 days are over they are
told too. Whatever happens, the plays and the numbers stay.

A wrong client ID makes Spotify answer `invalid_grant` as well. So the token is kept, and when an
admin saves another ID or secret, every connection is tried again.

## The history file (#180)

The API remembers 50 plays. Everything since the account exists comes in a file that a user asks
Spotify for: [the account's privacy page](https://www.spotify.com/account/privacy/), "Extended
streaming history". A zip with JSON files arrives by email within 30 days. The ordinary "Account data"
has one year without the tracks, and is refused with a word on what to ask for.

Settings → Spotify → **Choose the file**. It works without a connection too. The Artists page leads there
as long as somebody who has connected Spotify has loaded none (#395).

- **The browser reads it** (`lib/spotify/historyFile.ts`): the time, the length, the artist and the
  track. Addresses, devices and countries never leave the browser, and the file isn't stored.
- **A play** is 30 seconds or more of a song. Podcasts and audiobooks aren't counted.
- **It goes to the server in parts** of 5000 plays in order of time (`POST /api/spotify/history`,
  `lib/spotify/history.ts`), each in a transaction of its own. When it breaks off, what has
  arrived is right, and the same file again completes it.
- **None is counted twice.** The file and the API have the same plays with other seconds (one says
  when a play ended), so they can't be matched one by one. `SpotifyFileRange` holds what time the file
  covers: there, its plays replace the collected ones, and later collections add none. At the ends of
  it the same song within 15 minutes is the same play.
- A zip covers all from its first play to its last. JSON files chosen one by one cover their own time
  each: another may be missing between them.
- It has names without IDs. An artist whom Spotify writes differently is found all the same ("Counting" below).
- The file names the artist of the album. For a compilation that is "Various Artists": then the song's
  artist is taken from the collected plays it replaces or anybody else's, or asked for if the user is connected.

## Counting (`lib/spotify/count.ts`)

Until December 2026 Last.fm counted the plays (#77). Its last numbers are kept as they were:
`UserArtist.playcount` and `playcount12month`, read at `playcountAt`. What Spotify adds is beside them, in `extraPlays` and `extraPlays12`, and the pages
show the sum (`lib/plays.ts`).

- **All time:** Last.fm may have counted the same plays. So up to `playcountAt` the larger number
  counts, Last.fm's or Spotify's, and Spotify's plays since then are added.
- **12 months:** the larger of the two. Last.fm's number says nothing any more once it is a year
  old, and nobody sees it then, with Spotify or without. Until Spotify's own number has passed it, this one doesn't move. Once every play of the year is
  known, it is Spotify's own: the history file reaches back that far, and the plays were collected
  without a hole since before its end (`SpotifyAccount.wholeSince`). A week without an answer from
  Spotify, and it is the larger one again.

A play belongs to the followed artist with its Spotify ID, else to the one with its name; never to two. In
the history file the name comes first, as the file has no IDs. Spotify writes some names differently, in Latin
letters or longer (#394). So it is asked what it calls those with an ID of whom there is no play under our
name, and the file's plays of that name get the ID (`lib/spotify/names.ts`), unless two of them have the name. That happens after a file and with
each round, with the app's own key: nobody needs to be connected, and it keeps to the photos' pause and quota. An
artist without an ID here whose name differs isn't counted: nothing proves who it is.

Plays of artists nobody follows are kept
too: whoever follows one later sees them counted at once. Last.fm's numbers are put aside when the
user unfollows the artist (`UnfollowedPlays`, #279), and taken back when they follow them again.

## Artists from Spotify (#179)

**Picking them** (`/artists/spotify`, `lib/spotify/sources.ts`). The page reads the sources the user
presses, page by page: whom they follow there, their top artists, liked songs, saved albums, a
playlist, and whom they have listened to. A source that fails says so, keeps what it has given, and
goes on from there. Nobody is followed before the user says so.

**Who is who** (`lib/spotify/artists.ts`). The exact ID decides, else the name, as for the
performers of a concert. `Artist.name` is unique, so when our artist of that name is somebody else on
Spotify, the user's can't be followed. An artist we didn't have is made with the ID
(`spotifyIdSource` = `user`). The metadata job then asks MusicBrainz whose link that is, and only if
nobody's looks the name up. An artist we knew by name only doesn't get the ID: the name doesn't
prove it.

**Two lists in step** (`lib/spotify/follows.ts`). Two switches in the settings, both off at first:
follow here whom I start to follow there, and follow there whom I follow here. Once a day the
web process reads the whole list there and compares. It only ever adds, on either side.

- `SpotifyFollow` remembers everybody seen there or put there. Whoever was unfollowed on one side
  doesn't come back from the other, until the user follows them there anew.
- The first comparison after switching the first one on, or after connecting, follows nobody here:
  whom they followed there before is for them to pick.
- Half a list changes nothing. The failure is shown in the settings and is no trouble of the plays.
- New ones here are told under the bell.

`UserArtist.viaSpotify` marks the follows that came this way. Following the artist by hand or
marking them as a favorite makes them the user's own.

## Artists they play, but don't follow (#243)

Whom a user plays a lot, doesn't follow, and who has a concert in their countries is suggested to them
(`lib/hints.ts`): a list on the Artists page, and one line over the concerts until they have seen who it
is. It is worked out when a page asks. Nobody is followed before the user says so.

- **A lot** is 10 plays (`LEAST_PLAYS`) in the last 12 months, collected or from the history file. Or a
  place among their top artists on Spotify: those know what was played before the connection, too. It is
  the first 200 of the last half year and of the last year, and the first 50 of the last 4 weeks, where a
  new one shows up first (#249). `lib/spotify/top.ts` asks for them once a day and right after connecting,
  9 requests at most, and stores only the last complete answer (`SpotifyTop`). They come first, and whom
  only the 4 weeks know after the others: a place there may be a single play.
- **Not suggested:** "Various Artists", an artist whose name here belongs to somebody else ("Who is who"
  above), and anybody the user pressed "Not interested" for or has unfollowed (`ArtistHint.dismissed`).
  Following them by hand works as ever.
- **The history file** has names without IDs. Of two artists with one name it means the one among
  the user's top artists of the longer lists, else the one they have played most since.
- **Seen** is an `ArtistHint` row: the line on the Concerts page names only those without one.
- With "Count what I listen to" off, Spotify's list is no source and isn't asked for. The stored plays are.

## A playlist for a concert (#182)

"Make a playlist" on an upcoming concert's page, or in its panel over the list, makes a private one in
the user's Spotify, of the performers they follow or of all (`lib/spotify/playlist.ts`).

- **The songs** are those the band will probably play ([SETLISTS.md](SETLISTS.md)): the newest show's, and
  what at least two of five shows had. Without a setlist, ten best-known ones, as Spotify's search gives
  them. A hundred at most: up to 25 of one artist, and at a festival at least four of each, the followed
  ones first.
- **Which recording:** only one by the artist's exact ID, the original before a live version. What was
  found is kept for half a year in `SpotifySong`, "Spotify has none" for a month.
- **Kept up to date:** once a day until the concert is over, the Spotify job compares what the playlist
  was made from (`ConcertPlaylist.basis`) with what is known now, and fills it anew if that has changed.
  Songs the user has put in by hand are gone then. No answer: all of the user's are tried again in half
  an hour, or when Spotify says. The one that failed comes after the others, and if it fails twice in a
  row, a day later. The end of the connection is told here if nothing else uses it.
- **Deleted on Spotify**, it isn't made again by itself: the page says so and offers a new one.
- When duplicates of a concert are merged (`lib/duplicates.ts`), the playlist moves along.

## Disconnecting

The plays can stay, and are counted on, or go. Then nothing of Spotify's is left in the database
and only Last.fm's old numbers are left. The answers to suggested artists go with the plays, Spotify's list of top artists goes either way. That is possible later too, without a connection. The artists
taken from Spotify stay followed, unless the user ticks that they go too: then those with
`viaSpotify`, except favorites and those Last.fm has plays of.

## Tests

`tests/fake-spotify.ts` stands in for Spotify: `tests/spotify.test.ts` (connecting, collecting,
counting, failures), `tests/spotify-artists.test.ts` (sources, following, the two lists),
`tests/concert-playlist.test.ts` (songs and playlists), `tests/hints.test.ts` (who is suggested),
`tests/spotify-history-file.test.ts` and `tests/spotify-history.test.ts` (the history file),
`ui-tests/spotify.spec.ts` (the settings), `ui-tests/spotify-artists.spec.ts` (picking artists),
`ui-tests/concert-songs.spec.ts` (a concert's songs), `ui-tests/hints.spec.ts` (suggested artists),
`ui-tests/spotify-history.spec.ts` (loading the file). `SPOTIFY_ACCOUNTS_URL` and
`SPOTIFY_API_URL` point the app at it.

## The quota

Besides the usual rate limit, Spotify gives each developer account
[a quota](https://developer.spotify.com/personal/documentation/web-api/concepts/rate-limits-personal):

- It is shared by all apps of the account, so by staging and production, too.
- A request that names several artists costs one for each of them.
- The numbers aren't published. Measured in December 2026: after about 650 photos the answer was 429, with a
  `Retry-After` that ended 24 hours after the first one. Reading plays went on working: endpoints are in
  groups, each with a quota of its own.

Only the photos of artists (`lib/providers/spotifyPhotos.ts`) have come near it. The metadata job then pauses
Spotify (`ProviderCooldown`) for as long as it says; Global settings shows until when. A new server gets
its photos over some days, the artists people see first on the first one. A run that only waits for the quota
is `DONE`: nothing is wrong, and nobody is alerted.

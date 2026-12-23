# Setlists

An upcoming concert's page shows what the bands have played lately (#17), from
[setlist.fm](https://www.setlist.fm). The playlists of [SPOTIFY.md](SPOTIFY.md) are made of it.

## Setting it up

A key is free for non-commercial use: sign in at setlist.fm, then
[setlist.fm/settings/api](https://www.setlist.fm/settings/api). It goes into **Global settings**
(`SETLISTFM_API_KEY` in the environment fills it on the first start). Without a key the page shows no
setlists, and playlists have the artists' best-known songs.

## How it works (`lib/setlists/`)

- **Asked when somebody opens a concert** (its page, or its panel over the list) or a playlist is looked at, by `Artist.mbid`: nothing else is
  sent. One request gives an artist's 20 newest shows. The answer is kept for a week in
  `ArtistSetlist`, also "nothing known". No answer: again after an hour, and what was known stays.
  When the artist gets another MBID, the old one's songs go at once: they were somebody else's.
- **Nobody waits for it:** `/api/concerts/{id}/songs` answers with what is known, and `due` when setlist.fm
  has to be asked. Only then the browser asks again with `?ask=1`, and says that it is looking.
- **One request at a time**, 0.6 seconds apart: a key has two a second and 1,440 a day. A wrong key or
  three failures in a row, also of different pages, pause it (`ProviderCooldown`, `setlistfm`); a new key ends the pause.
- **What counts** (`expected.ts`): the ten newest shows of the same tour (none more than 400 days before
  the newest one) with at least four songs. Fewer means that nobody wrote the rest down. Music from tape
  is no song.
- **The concert** shows the newest show's songs in order, with how many of the shows had each, then what was
  played at the others. The user's followed performers, eight at most; if they follow nobody of the bill,
  the headliner. With the link to setlist.fm its terms ask for.

`tests/setlists.test.ts` checks the counting, `tests/concert-playlist.test.ts` the asking and keeping.
`SETLISTFM_API_URL` points the app at the tests' server.

# Artist images

The metadata job (after every crawl, after a new follow, or from the admin panel) looks for an image
for each artist with an MBID or a Spotify ID and none stored. The code is `lib/metadata/images.ts`.

It is shown with the artist, and stands in for the poster of a concert that has none (`lib/standIn.ts`).

## Sources, best first

| `Artist.imageSource` | Source | What it gives | Key |
|---|---|---|---|
| `fanart` | [fanart.tv](https://fanart.tv) | a photo, else a background, logo or album cover | `FANART_API_KEY` ([free](https://fanart.tv/get-an-api-key/)) |
| `spotify` | [Spotify](SPOTIFY.md), by `Artist.spotifyId` (#181) | a photo | the server's app at Spotify, `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` |
| `coverart` | [Cover Art Archive](https://coverartarchive.org), releases from MusicBrainz | the front cover of the artist's newest studio album (else an EP, a single…) | none |

Every source is asked by MBID, or by the ID on Spotify that belongs to it, never by name: a
namesake's picture can't be attached.

A run looks up the artists people see first: followed ones, then those with an upcoming concert,
then the newest. It takes 50 at a time: fanart.tv is asked about each, then Spotify in one request
about those it has nothing of, then the archive.

Spotify (`lib/providers/spotifyPhotos.ts`) needs no user to be connected. It has a
[quota](SPOTIFY.md#the-quota) that is used up after some 650 artists a day, so its answers are
stored before anything else is asked, and the first round of photos takes days. An artist without an
ID there, or a server without a key, counts as "nothing": the covers are looked up as before. Who
gets an ID later is asked about again, and so is everybody who has one when an admin saves another
key (`lib/spotify/photos.ts`).

A `spotify` or `coverart` image is a fallback. The better sources are asked again once
`Artist.imageCheckedAt` is 30 days old, and their image replaces it. The source of the stored image
itself isn't asked again, also when it has a newer one: that would cost Spotify's quota. An admin
can ask for it, with "Look for another image" on the artist's page, or for all photos from Spotify
in Global settings. Those artists get `imageCheckedAt` 0 (`ASK_AGAIN`) until every source has
answered, and come after the ones without a photo. If the source has none any more, the artist gets
one from the next source, or no image rather than a dead address. `imageCheckedAt` is set only when
every better source answered "nothing"; a source that failed or was paused leaves it empty, so the
next run asks again (`lib/providers/lookup.ts`). Without a fanart.tv key, an artist with no cover
either is asked about once a day, and a key added later takes effect within a day. Each provider has
its own rate limit and cooldown (`ProviderCooldown`: `fanart`, `spotify`, `musicbrainz`,
`coverartarchive`). A MusicBrainz that is only busy (503 with a short `Retry-After`, at times two
requests of three) is asked again after a second or a few, not paused (#157).

## Display

The database stores the address, never the picture. The site shows it through Next's
image optimizer, which keeps resized copies in a bounded disk cache for 30 days. A new
source's host must be added to `images.remotePatterns` in `next.config.js`.

Covers are linked at `archive.org/download/…`, not at `coverartarchive.org`: that address
only redirects there, and was slower than the optimizer's 7 s limit when measured.

## Sources considered (#69)

Measured in December 2026 on 200 random artists without an image, 145 of them with an MBID:

| Source | Found | Verdict |
|---|---|---|
| Cover Art Archive, by MBID | 106 of 145 | used. No key and no published limit; covers stay their owners' copyright, "use at your own risk" |
| TheAudioDB, by MBID | 17 of 145 | 1 more than the covers alone; its terms offer the free key for development projects |
| Wikidata P18 / Commons, by MBID | 6 of 145 | 1 more; most files need the author and licence shown next to the picture |
| Deezer, a single artist of exactly that name | 136 of 200 | its terms reserve the API for approved developers and forbid local copies; a name is not an identity |

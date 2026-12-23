# Configuration: which setting is whose

Settings live in the database: `Setting` holds the global ones (an admin edits them on
Global settings), `UserSetting` a user's own (Settings). An environment variable only
fills a global key the database doesn't have yet.

| Setting | Whose | If it isn't set |
|---|---|---|
| `LASTFM_USER` | the user's, never global | no Last.fm import for this user |
| `MIN_PLAYCOUNT` | the user's, never global | 1: every artist with a play is imported |
| `LASTFM_API_KEY` | the user's own, otherwise the global one | the Last.fm steps are skipped |
| `NEWS_RULES` | the user's | a message about every new concert on their list (`lib/newsRules.ts`) |
| `SETUP` | the user's | none: the setup of the first visit is over (`lib/setup.ts`). No setting to choose, only where a new user is in it |
| `FANART_API_KEY` | global | artists get a release cover at best |
| `TRAVELPAYOUTS_TOKEN`, `IGNAV_API_KEY` | global | that flight source is off ([FLIGHTS.md](FLIGHTS.md)) |
| `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET` | global | nobody can connect Spotify ([SPOTIFY.md](SPOTIFY.md)) or sign in with it |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | global | nobody can sign in with Google ([SIGN_IN.md](SIGN_IN.md)) |
| `SETLISTFM_API_KEY` | global | no songs to expect on a concert's page; playlists have the best-known songs ([SETLISTS.md](SETLISTS.md)) |
| `TELEGRAM_BOT_TOKEN`, `PUBLIC_URL` | the environment's, never in the database | no messages in Telegram; messages without a link ([TELEGRAM.md](TELEGRAM.md)) |

Countries are not a setting. `UserActiveCountry` lists each user's, and the agent's own
settings say which ones it crawls. `COUNTRY_CODES` (environment) only names the countries
an empty database starts with.

## A user's own `LASTFM_API_KEY`

A user who has a key of their own can use it instead of the shared one, so their import
doesn't count against the shared key's limits, and works when there is no shared key. It
is a `UserSetting` like the other two. `load_credentials(user_id=…)` takes it first and
falls back to the global key; an empty value counts as not set. The settings have no field
for it: the user sends it, signed in, to `PATCH /api/settings/user` as
`[{"key": "LASTFM_API_KEY", "value": "…", "valueType": "string"}]`. The jobs that serve
everybody (the metadata run after a crawl) always use the global key.

## In code

- Python: `load_credentials(user_id=None)` in `scripts/utils/credentials.py`. With a user it
  returns that user's settings with the fallback above, without one the global keys. Don't
  read a user's setting through `ConfigManager`: it only knows the global ones.
- The web app: `app/api/settings/user/route.ts` and `app/api/settings/global/route.ts`. The
  global route shows and saves only the keys in its `KEYS`.
- Tests: `scripts/tests/test_credentials.py`, `scripts/tests/test_sync_user_artists.py`.

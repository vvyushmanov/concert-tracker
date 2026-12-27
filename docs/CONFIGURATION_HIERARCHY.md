# Configuration: which setting is whose

Settings live in the database: `Setting` holds the global ones (an admin edits them on
Global settings), `UserSetting` a user's own (Settings). An environment variable only
fills a global key the database doesn't have yet.

| Setting | Whose | If it isn't set |
|---|---|---|
| `HOME_CITY` | the user's | no distances (`lib/homeCity.ts`) |
| `MAP_PRIVACY_GLOBAL` | the user's | false: friends see their concerts on the map |
| `NEWS_RULES` | the user's | a message about every new concert on their list (`lib/newsRules.ts`) |
| `TRIP_LIMITS` | the user's | rides of 6 hours, 16 days, €70 a night (`lib/trips/rules.ts`, [TRIPS.md](TRIPS.md)) |
| `TRIP_VISAS` | the user's, encrypted: their passport and visas | trips say nothing of visas (`lib/trips/visaSettings.ts`) |
| `SETUP` | the user's | none: the setup of the first visit is over (`lib/setup.ts`). No setting to choose, only where a new user is in it |
| `SPOTIFY_LISTED` | an admin's, about the user | none: not on the list of this server's app at Spotify, as far as anybody said (`lib/spotify/account.ts`). The setup offers Spotify only to who is |
| `CALENDAR_OFFERED` | the user's | none: the calendar "Concerts" wasn't offered to them yet (`lib/googleCalendar/account.ts`). No setting to choose |
| `FANART_API_KEY` | global | artists get a release cover at best |
| `TRAVELPAYOUTS_TOKEN`, `IGNAV_API_KEY` | global | that flight source is off ([FLIGHTS.md](FLIGHTS.md)) |
| `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET` | global | nobody can connect Spotify ([SPOTIFY.md](SPOTIFY.md)) or sign in with it |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | global | nobody can sign in with Google ([SIGN_IN.md](SIGN_IN.md)) |
| `SETLISTFM_API_KEY` | global | no songs to expect on a concert's page; playlists have the best-known songs ([SETLISTS.md](SETLISTS.md)) |
| `TRANSITOUS_CONTACT` | global | rides of a trip are estimated from the distance ([TRIPS.md](TRIPS.md)) |
| `CONCERT_SEARCH_KEY`, `CONCERT_SEARCH`, `CONCERT_SEARCH_MONTH_USD`, `CONCERT_SEARCH_PER_DAY`, `CONCERT_SEARCH_NEW_PER_USER`, `CONCERT_SEARCH_AT_ONCE`, `CONCERT_SEARCH_AT_ONCE_NEW_USER` | global | no concerts but those of the crawl ([CONCERT_SEARCH.md](CONCERT_SEARCH.md)) |
| `TELEGRAM_BOT_TOKEN`, `PUBLIC_URL` | the environment's, never in the database | no messages in Telegram; messages without a link ([TELEGRAM.md](TELEGRAM.md)) |
| `MONITORING_LINKS` | the environment's, never in the database | no links to dashboards and alerts on the page Deliveries |

Countries are not a setting. `UserActiveCountry` lists each user's, and the agent crawls
those of all users (its own settings have a list for when the app doesn't answer). `COUNTRY_CODES` (environment) only names the countries
an empty database starts with.

## In code

`app/api/settings/user/route.ts` and `app/api/settings/global/route.ts` show and save only the
keys listed in them. The user's other settings have routes of their own (`app/api/settings/`).

# Signing in

Three ways lead to the same profile (#196, part of #195): a username with a password, a Google
account, a Spotify account. Without an app at Google or Spotify there is only the password, as before.

What a user sees:

- **Settings → Account** has all three. An account connected there signs in from then on, whichever
  way they came in first. The last way in can't be taken away; "Set a password" makes another.
- **Spotify** is one connection for both: signing in with it connects it, so plays, follows and
  playlists work at once ([SPOTIFY.md](SPOTIFY.md)), and connecting it in the settings is enough to sign in with it.
- **An account nobody has connected** signs nobody in and makes no profile. The page says to sign in
  the usual way, and opens the settings then.
- **New people** need an invitation link.

## Setting up Google

Once, by the owner of the server. It costs nothing.

1. On [console.cloud.google.com](https://console.cloud.google.com) create a project, then open
   [Google Auth Platform](https://console.cloud.google.com/auth/overview) and press **Get started**.
   Name of the app, your address, audience **External**.
2. **Audience → Publish app**, so that it is "In production". In "Testing" only people on a list get in.
   Google checks nothing: the app asks only who somebody is (`openid email`). Leave the logo out, for
   a logo it would.
3. **Clients → Create client**, type **Web application**. Under **Authorized redirect URIs** put
   `<where users open this app>/api/google/callback`. It must match to the letter. An app can have
   several, such as one for staging. `https` and a real domain are a must; only `http://localhost:3000`
   works without.
4. Copy the client ID and the client secret into **Global settings**. Google shows the secret only
   once. (`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in the environment fill them on the first start.)

For the calendar "Concerts" there is a bit more to switch on ([GOOGLE_CALENDAR.md](GOOGLE_CALENDAR.md)), and for the
copies of a backup on Google Drive, too ([BACKUP.md](BACKUP.md#setting-it-up)).

The address is `PUBLIC_URL`. Without it, it is the one the browser asked for.

Spotify's app is set up as in [SPOTIFY.md](SPOTIFY.md). It lets in its owner and five more people, each
put on its list by hand. So for most people an invitation means Google.

Google usually refuses to sign anybody in inside another app's own browser, such as Telegram's. The invitation
and the sign-in page notice it and say to open the page in Safari or Chrome, with a button that copies the
address (`lib/embeddedBrowser.ts`, `app/components/OpenInBrowser.tsx`, #360). Most apps give themselves away in the
user agent; Telegram only by the object `TelegramWebviewProxy` it gives its pages, so without JavaScript it isn't
noticed. Not every app can be told apart, so it is a hint: the buttons still work.

## Invitations (`lib/invites.ts`)

Everybody makes their links on the **Friends** page, at most ten that nobody has used yet (#227). An
admin sees and takes back everybody's on the **Users** page. A link is for one person, works for
seven days and can be taken back. Whoever opens it picks a name and continues with Google or
Spotify. They get a profile without a password, the countries of whoever invited them, and are
friends with them. The link is shown once: the table has only its hash.

Somebody whose account is known already is signed in, and the invitation stays good. Who is signed in
gets no second profile.

## The first visit (`lib/setup.ts`, #198)

A new user, invited or made by an admin, is taken through at most five steps at `/welcome`: home city,
countries, artists, messages, and what is left (#359). Each can be skipped, and so can all of them: the
answers are ordinary settings, saved at once, and stay where they always were. Nobody is reminded of
what they skipped.

- **Artists:** from their Spotify, from the concerts that whoever invited them shows to friends (nothing
  private, and nothing of a friend who hides them), from who plays soon in their countries, or by a search.
- **Spotify is offered only to those it lets in.** Spotify doesn't say who is on its app's list, so an admin
  ticks them on the **Users** page, too (`SPOTIFY_LISTED` of `UserSetting`). Whoever joined with Spotify has it
  connected already. In the settings everybody can still try.
- **The last step** (`lib/setupMore.ts`) has only what isn't done yet, and with nothing left there is none:
  Google as a second way in, if this server has an app there, and the country of their passport, if they live
  somewhere and look at other countries. It answers at once where that passport takes a visa.

Only countries on somebody's list are crawled, twice a day. One that nobody had before says that its concerts are
on their way: in the setup, in the settings, and where the list would be empty (`lib/newCountries.ts`, #361). It
stops with the first page that is stored of it, or after a day and a half.
A country is found by the name people use ("England", "Holland") or its name in the browser's language, from a list
that narrows down while one types (`app/components/CountryField.tsx`, `lib/countryNames.ts`).

**Settings → Home and trips** has "Go through the setup again", and so has an empty list of concerts, from
the artists on. That is how somebody who was here before a step existed gets to see it.

The calendar "Concerts" ([GOOGLE_CALENDAR.md](GOOGLE_CALENDAR.md)) isn't in the setup, where it would be empty. It is
offered once, when somebody marks their first concert as Going (`offerCalendar`, `CALENDAR_OFFERED`).

The row `SETUP` of `UserSetting` says at which question they are, so a closed tab goes on there. It is
made with the user, or when they go through it again, and deleted at the end: whoever has none doesn't see the setup. Until then `/` leads
to it, and every other page and a link to a concert open as usual.

## How it works (`lib/oauth/flow.ts`)

`GET /api/<provider>/connect` sends the browser there, `GET /api/<provider>/callback` takes it back. What
it is for (connect, sign in, join) and the attempt's secrets are in an encrypted cookie, for ten minutes:
only the browser that began it can finish it. Another site can't begin it. The way back leads to where it
began: in the setup to the step that offers the provider, also when the ten minutes are over.

| Came back | Then |
|---|---|
| to connect, the account is free or theirs | `Identity` row; Spotify: `SpotifyAccount` too, in the same transaction |
| to connect, it is another user's here | nothing changes, the settings say so |
| to sign in, it is known | a session; Spotify: the connection gets the newer login, or is made anew if it was over |
| to sign in, it isn't | back to the sign-in page |
| with an invitation, it isn't | the new user, in one transaction with the used invitation |

- **Whose account it is** says the ID there (`Identity.subject`: Google's `sub`, Spotify's `account_id`),
  never an email address. Two profiles are never merged.
- **Google** is asked with PKCE, `state` and `nonce` (`lib/google/api.ts`, with `oauth4webapi`). No token
  of theirs is kept, unless they switch on the calendar "Concerts" ([GOOGLE_CALENDAR.md](GOOGLE_CALENDAR.md)) or the copies on Google Drive ([BACKUP.md](BACKUP.md)): one for each. The email address is stored only to show which account it is.
- **The session** is Auth.js's, the same as with a password. `flow.ts` gives the provider `identity` in
  `auth.ts` a ticket that never leaves the server and is good for a minute.
- **A session follows its user** (`lib/sessionUser.ts`): every request takes the name and the role from the
  database, and the session of a deleted account is over.
- **No password** is an empty `User.hashedPassword`. The sign-in refuses it like a wrong one.
- **Spotify asks again** ("Allow…?") when somebody connects or joins, so that a shared computer doesn't
  take the last person's account without a word. To sign in it doesn't, unless the last try went wrong.

Tests: `tests/identities.test.ts`, `tests/setup.test.ts`, `ui-tests/accounts.spec.ts`, `ui-tests/welcome.spec.ts`. The providers there are
`tests/fake-google.ts` and `tests/fake-spotify.ts`.

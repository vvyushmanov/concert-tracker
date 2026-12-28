---
paths:
  - "concert-tracker/app/**"
  - "concert-tracker/ui-tests/**"
  - "concert-tracker/ux/**"
  - "concert-tracker/auth.ts"
  - "concert-tracker/proxy.ts"
  - "concert-tracker/lib/{signIn*,identities,invites,users,account,setup*,marks,savedMarks,pageConcert}.ts"
  - "concert-tracker/lib/{oauth,google}/**"
  - "concert-tracker/tailwind.config.ts"
  - "concert-tracker/playwright.config.ts"
---
# Pages, API routes, signing in, UI tests

## A page
- `app/<name>/page.tsx` is a server component that asks `auth()` first, as `app/page.tsx` does; what is interactive goes into a client component beside it. The page goes into `ui-tests/pages.spec.ts` (a page it doesn't know fails it) and, if it has an entry in the navigation, into `app/components/nav.ts`.
- `AppShell.tsx` puts the bars around every page but `/login`. A page as tall as the screen uses `min-h-page` / `h-page` (the height between the bars), not `100vh`.
- Icons come from `lucide-react`, not emoji. Big headings use `font-head` (`h1` has it already). `Sheet.tsx` is the bottom sheet for filters and lists on narrow screens.
- Whatever waits uses `Waiting.tsx` (a line, a busy button, gray shapes, a bar); ESLint refuses a plain "Loading…".
- What the browser gets of a concert on the concerts page is `lib/pageConcert.ts`: a new field of a row goes there. The page starts with 50 rows and adds more on the way down (`app/useListRows.ts`, #12).

## An API route
- `app/api/<name>/route.ts`, with a comment that says what it takes and what it answers. `const session = await auth()` first; `proxy.ts` lets only `/login`, `/invite/`, `/api/auth` and the ways to Google and Spotify through without a session, and the ingest routes have tokens of their own. Every other API route answers 401 there, never a redirect: `fetch` would follow it and take the sign-in page for a yes (only a link somebody presses leads to the sign-in). So a caller checks `ok`, and says when it isn't.
- Whose rows are read and written is decided by the session's user, never by an ID from the request alone. Friends see no private marks (`UserConcert.isPrivate`), and none of a user with `MAP_PRIVACY_GLOBAL`.
- Marks, notes and privacy of a concert are stored through `lib/marks.ts`, which knows merged concerts. A new mark also sets flights and the Google Calendar going (`PATCH /api/concerts/[id]`).
- The bell asks for new notifications every 30 seconds (`AppShell.tsx`). A user keeps 100.

## Signing in (docs/SIGN_IN.md)
- Name and password (bcryptjs), Google or Spotify; JWT sessions, roles USER and ADMIN. An unknown account never makes a user: that takes an invitation. An account is never found by its email address, and the last way in can't be disconnected (`lib/identities.ts`).
- Failed attempts are limited (`lib/signInLimit.ts`, #146). An unknown name gets the same answers after the same work (`lib/signIn.ts`): keep it so.

## UI tests: every change of the interface has one
- **Enforced.** `tools/ui-tests-needed.py` compares the PR with its base. When files users see changed (`app/` without `app/api/`, `lib/` files it imports, the Tailwind config) and no `ui-tests/*.spec.ts` did, the hook blocks `gh pr create` and the CI job `check` fails. The only way around is a line in the PR's text, `No UI test: <reason>`, for a change nobody can see or a test covers already. Never write it to save the work. The review before a PR checks that the test is the right one.
- CI runs all of them on every PR (job `ui`): without them nothing is merged and no image is built. Locally:

```bash
tools/ui-tests.sh                          # database, production build, all tests
UI_BUILD=0 tools/ui-tests.sh marks         # the last build again, one file; any Playwright argument works
(cd concert-tracker && npx playwright show-report ui-tests/out/report)   # after a failure: screenshots, traces
```

- `import { test, expect } from './fixtures'`: every test gets a user of its own (`user`, a copy of the seed's admin) and a page signed in as that user. It fails on an error in the browser console (`allowErrors(/…/)` for expected ones) and on a request that leaves the machine. Each runs on a computer's and a phone's screen; `pages.spec.ts` also checks that nothing scrolls sideways and nothing is unreadable (axe).
- The concerts are made up (`ux/seed.ts`, dates counted from today). Need another case? Add it there. The concerts page starts with 50 rows, so what a test looks for must be among them.
- Wait for what the user sees (`expect(…).toBeVisible()`), never for time. A test that fails once in a while is a bug, in the test or in the app: `--repeat-each 20` shows which. The first such one was a real bug in the app.
- How fast is a page with a long list: `npm run ux:seed`, `npm run ux:seed-many -- 1000`, then `npm run ux:measure -- /` against a production build.

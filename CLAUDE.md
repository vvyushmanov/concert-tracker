# Concert Tracker: guide for Claude Code

A web app that shows the upcoming metal and rock concerts of the artists each user follows: list, calendar and map, friends, news by Telegram, trips with flights. A desktop agent crawls concerts-metal.com and delivers its pages; the app stores every concert once for everybody.

## Rule number one: automate it, don't write a rule

When something has to happen every time, make it happen by itself, or make it impossible to skip: a hook, a CI check, a GitHub Action, a setting. Write a rule in prose only where that can't be done, or to say what the automation does. A rule gets forgotten, and every session pays for reading it.

## Where the rest of this guide is

This file has what every task needs, and CI keeps it short (`tools/tests/test_guide.py`). What only some files need is in `.claude/rules/`. Claude Code loads each by itself when it opens a file the rule names; **before you change such files only through shell commands, or as another agent, read it yourself.**

| Read | Before you work on |
|---|---|
| `.claude/rules/web.md` | pages, components, the API routes, UI tests (`app/`, `ui-tests/`, `ux/`), signing in, a user's marks |
| `.claude/rules/database.md` | the schema and migrations, writing to the database |
| `.claude/rules/ingest.md` | how a crawled page is stored (`app/api/ingest/`, `lib/ingest/`, `scripts/`), vanished and double concerts |
| `.claude/rules/jobs.md` | background jobs, outside providers, messages |
| `.claude/rules/tests.md` | the unit and database tests, in TypeScript and Python |

How a feature works is in `docs/`: `SIGN_IN`, `SPOTIFY`, `GOOGLE_CALENDAR`, `TELEGRAM`, `FLIGHTS`, `TRIPS`, `BACKUP`, `SETLISTS`, `ARTIST_IMAGES`, `CONFIGURATION_HIERARCHY` (which setting is whose), `DEPLOYMENT_DATABASE` (grants, collation). The other files there are notes from when something was built; the code has moved on since. And nearly every file in `lib/` says at its top what it does and why: read that before asking elsewhere.

## The project

```
concert-tracker/          The app: Next.js (App Router), TypeScript, Tailwind, NextAuth, Prisma on MariaDB
├── app/                  Pages, components/ (nav.ts: the navigation), api/
├── lib/                  Everything the server does
│   ├── concerts.ts, concertFilters.ts, pageConcert.ts, concertDetail.ts    a user's concerts, what the browser gets of them
│   ├── ingest/, delisted.ts, duplicates.ts, sameShow.ts, dataSanity.ts     storing the crawl, and looking after it
│   ├── pageCheck/                                                          is a concert on this page? What a search finds is checked before it is stored (#342)
│   ├── jobRuns.ts, jobSchedule.ts, jobHealth.ts                            the background jobs
│   ├── metadata/, providers/, cityCoords.ts, placeSearch.ts                MBIDs, Spotify IDs, images, coordinates
│   ├── news*.ts, telegram*.ts, notifications.ts                            telling users about new concerts
│   ├── spotify/, plays.ts, hints.ts, setlists/                             plays, follows, playlists, suggested artists
│   ├── oauth/, google/, identities.ts, invites.ts, signIn*.ts, users.ts    signing in and joining
│   ├── googleCalendar/, calendarEvent.ts, concertLinks.ts                  calendars, links to maps and hotels
│   ├── backup/, driveBackup/                                               a user's own backup, and its copies on Google Drive
│   └── trips/, flights/                                                    trips and what they cost
├── prisma/               schema.prisma (the one description of the database), migrations/
├── scripts/              Python, on its way out (#71): ingest_json.py stores a page; startup.sh, mariadb.cnf
├── tests/                Unit and database tests (tsx); ui-tests/: the app in a real browser (Playwright)
└── ux/                   Made-up concerts for the UI tests, screenshots, measuring
agent/                    The Electron agent that crawls concerts-metal.com. A merge here rolls out to production at once
tools/                    What the hooks, CI and you run: tests, reviews, issues, releases
docker-compose.dev.yml    Local development; docker-compose.yml: the production image on one machine
```

## Commands

Python always through the project's virtual environment, `~/lastfm-parser/venv/bin/python`, never the system's.

```bash
tools/ts-tests.sh [word…] [-v]     # all TypeScript tests, or those with the word in their name; starts a database itself, < 1 min
tools/ui-tests.sh [playwright…]    # production build and UI tests (UI_BUILD=0: the last build again), ~1.5 min
eval "$(tools/test-db.sh up)" && ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/run_tests.py [word…]
(cd concert-tracker && npm run lint && npm run typecheck)

cp .env.example .env               # then: docker compose -f docker-compose.dev.yml up → http://localhost:3000
docker compose -f docker-compose.dev.yml logs web   # migrations and the seed run by themselves; README "First sign-in"
```

Without Docker's dev setup, `ux/` and `tools/ui-tests.sh` are the fastest way to see a page with data.

## What holds everywhere

- **One process, one database.** The web process also runs the ingest worker and all background jobs, one copy of them. MariaDB 11.8 is the only database; `DATABASE_URL` (`mysql://…`) is read by Prisma and by Python, so no Prisma-only parameters in it (`connection_limit`): pymysql refuses them.
- **Concerts belong to everybody, marks to one user.** `UserConcert` (mark, notes, private) and `UserArtist` (followed artists, plays, favorites) are each user's; whose countries count is `UserActiveCountry`. Private marks and `MAP_PRIVACY_GLOBAL` hold wherever friends see something.
- **Every write that reads first** goes through `retryWrite(() => prisma.$transaction(…))`: the ingest writes at the same time, and MariaDB refuses the slower of two. One piece of work per transaction, nothing in it waits for a network. Why: `.claude/rules/database.md`.
- **Play counts** are Last.fm's old ones plus Spotify's: read them through `lib/plays.ts` only.
- **Global settings** are rows of `Setting`; the seed fills an empty one from the environment. A new key also goes into `KEYS` of `app/api/settings/global/route.ts`, or the settings page neither shows nor saves it. All variables: `.env.example`.
- **A provider key is optional**, always: without it the app works, just with less.
- **Production and staging** run on k3s, rolled out by Flux from the fleet repo (README, "Staging and releases"). A new pod migrates while the old one still serves: a migration must not break the release before it.

## Git Workflow

Main branch: `main`
- Uses conventional commits
- Test before pushing
- Deploy: a merge to `main` goes to staging; a GitHub release `vX.Y.Z` promotes that commit's image to production (`.github/workflows/release.yml`, README "Staging and releases"). Check a change on staging before releasing it.
- **A release waits until the user is through with its checklist. Enforced:** it is an issue, `Release vX.Y.Z: checklist`, and `release.yml` gives production nothing while a box under "Before the release" is open, or when the list is for another build. A hook says so before that, and keeps everybody but the user from ticking. Preparing a release, write it: `tools/release-checklist.py write vX.Y.Z --commit <sha> --items <file>`. Into it goes only what a person has to see (a real account, a phone, how it looks), not what the tests cover: where to go, what to press, what to see. Under "After the release": what the user does in production.
- **A branch merged into `main` is deleted, always.** GitHub does it on origin: the repo has "Automatically delete head branches" on, so merging a PR removes its branch. Locally, after a merge: `git fetch --prune` and `git branch -d <branch>`, and remove the worktree it was checked out in. `-d` (not `-D`) refuses to delete unmerged work. Never keep a merged branch around "just in case": main has all of it.

Roadmap and backlog: GitHub Issues + the "Concert Tracker Roadmap" Project, not markdown files.

**Everything goes on GitHub, in English.** Every bug, feature and planned piece of work that comes up gets an issue in this repo. The issue is added to the "Concert Tracker Roadmap" project (`gh project item-add 3 --owner vvyushmanov --url <issue>`, Status `Todo`). It does not stay only in a chat, a report or a local file. Before filing, search the open issues so you don't create a duplicate. Use the existing shape (`## Why`, `## Scope` checkboxes, `## Done when`) and labels (`bug` / `enhancement` / `epic` / `cleanup`, plus `area:*`). Group bigger work as sub-issues of an epic. Everything written on GitHub is in English: issues, comments, commits, PR titles and bodies. The repo is public: never write down weaknesses of the running deployment (credentials, exposed ports and the like).

**Issues keep their own status** (`tools/issues.py`, a hook and the workflow `issues.yml`). What they need is the issue's number: `(#65)` in the commit's subject, `Closes #65` or `Part of #65` in the PR's text.
- The commit or the PR sets the issue and its parents In Progress.
- A box the PR completes goes into its text as `- [x] <start of the box>`; the merge ticks it in the issue.
- An issue whose boxes are all ticked and whose sub-issues are all closed is closed, then its parent. So whatever it still waits for (a look at production, a decision) is an unticked box in it, and a leftover nobody has started is an issue of its own.

## Subagents: which model does what

The main session's context is the scarce resource: every file dump read there stays until the next compaction. Subagents read in their own context and send back only a summary. A cheaper model runs the cheap work. These rules apply to subagents (the `Agent` tool, its `model` parameter); Codex keeps its own rules below.

| Who | Model | Use it for |
|---|---|---|
| Main session | the session's model (Opus) | Talking to the user, plans and design decisions, the hard code, integrating, checking subagent work, commits and PRs. |
| `Explore` subagent | `haiku` | Finding things: where X is defined or used, what calls an endpoint, which files a change touches. Returns `file:line` and one line each, never whole files. |
| `general-purpose` subagent | `haiku` | Running something and reporting only what matters: the test suite (failures only), `npm run lint`/`tsc` (errors only), `ux:capture`, long command output. |
| `general-purpose` subagent | `sonnet` | Well-specified implementation in files the main session isn't editing: a component to a written spec, tests for an agreed behaviour, a mechanical change across many call sites, fixing lint/type errors. |
| `fork` | inherits Opus | Rare: a side investigation that needs this whole conversation (a second hypothesis for a bug). Not for plain searches. |

Rules:
- **Don't delegate a handful of tool calls.** A subagent starts from nothing and costs its brief plus its own reading. If you already know the file, read it yourself.
- **Brief like a peer:** the goal, the files, what's already ruled out, what done looks like, and the shape of the answer ("a list of `file:line` — reason", "≤ 20 lines"). Give it the code, not your conclusion, when you want an independent read.
- **One writer per file.** A subagent that edits gets files nobody else touches at the same time. Read its diff before committing: a subagent's report says what it meant to do, the diff says what it did.
- **Independent work runs in parallel:** several subagents in one message.
- **Up a model only when the cheaper one failed** at that exact task (wrong answer, not just slow). Don't send Opus to search.
- Codex (below) is the second opinion and the PR gate; subagents are not reviewers of the main session's own work, except where Codex's fallback says so.

## Second Opinions and Log Triage

Two helpers besides Claude Code itself. Each has its own trigger and its own budget.

### Codex: independent review (`codex` CLI, ChatGPT Pro plan, no API credits)
A different model family, so it catches what Claude misses. Give it the code or the plan, **not my conclusions**: a reviewer given the answer tends to agree with it.
- **Before every PR (enforced).** The `.claude/hooks/codex-pr-gate.py` hook blocks `gh pr create` until `tools/codex-review.sh` has reviewed exactly what the PR proposes: the head branch's commit on origin against the PR's base, both read from origin at that moment. So review, push, then create the PR. The review runs in a clean temporary worktree, so uncommitted changes don't count. When the gate can't tell what a command would do (computed branch names, `--repo`, odd quoting), it blocks: write a plain `gh pr create --base … --head … --body-file …`. The review takes minutes: run it in the background. Fix each finding or say why not, and add a short "Codex review" section to the PR body (found / fixed / declined + why). After the fixes, run it again: it reviews only the new commits.
- **At most 3 review rounds per PR.** Codex keeps finding ever more exotic cases, and each round costs plan limits. Round 1 is a full review. After round 2, fix only what breaks real use (a wrong result for commands people or Claude actually run, data loss, security, money) and decline the rest in the PR body with a reason. After round 3, `tools/codex-review.sh` calls no reviewer and writes a marker that lists the later commits as not reviewed: name them in the PR body. `--force` adds a round only when the user asks.
- **Codex unavailable** (plan limit, no login, an outage): `tools/codex-review.sh` falls back by itself to Claude Opus 5.6 at xhigh effort, in a clean read-only context (`claude -p`, on the Claude plan). Same gate, same rounds, same rules for findings. The review names its reviewer and the reason: call the PR body section "Opus review" then. Nothing to switch back: every run tries Codex first. The other Codex jobs below (plan review, design critique) go to a fresh `general-purpose` subagent on Opus while Codex is out: give it the plan or the screenshots, not my conclusions.
- **Model per round** (`tools/codex-review.sh`). Round 1, the full review, runs on `gpt-6.3-astra` at high effort: it finds the most, so it gets the most thought. Follow-up rounds review a few fix commits on `gpt-6.2-sol` at medium effort. `CODEX_REVIEW_MODEL` / `CODEX_REVIEW_EFFORT` override both; the marker records what ran. Without these flags Codex defaults to `gpt-6.3-astra` with no reasoning effort.
- **Before implementing a non-trivial plan.** Schema or migration changes, a new subsystem, anything that touches the cluster or Flux. Use `/codex:adversarial-review <what to challenge>`, or `codex exec -s read-only "<plan + file paths>. What is wrong or missing?"`.
- **Stuck.** After two failed approaches to the same bug, hand it to `/codex:rescue` (in a separate worktree if it should edit).
- **Design and UI work.** Take before/after screenshots: headless Chromium for the web app, noVNC (`:6080`) for the agent window. Then `codex exec -s read-only -i before.png -i after.png "<what changed>. Critique layout, hierarchy, contrast, mobile."`.
- Don't turn on the plugin's Stop-hook review gate (`/codex:setup --enable-review-gate`): it can loop and burn the plan's limits.

### Log triage over the Claude API (prepaid credits: spend only where it pays)
- **A log over ~2000 lines or ~200 KB is never read raw into the session.** Compress it first, for free: `log-triage --show-compressed <file>` (local only; repeats grouped, line refs kept). If the result is small (under ~20 KB), read that instead.
- If it is still big, do the API pass: `log-triage <file>` or `kubectl logs … | log-triage -q "<question>"`. It runs on Haiku 5.5 by default, `--dry-run` prints the cost, and `--max-cost` (default $0.50) is a hard ceiling on what one run can spend. Then open only the cited lines (`sed -n '1200,1260p' file`).
- The key lives only in `~/.claude/secrets/anthropic-triage.key`. **Never set `ANTHROPIC_API_KEY`** in the shell profile or in Claude Code settings: Claude Code would switch itself to API billing.
- Nothing else spends API credits. There is no Claude review in CI; reviews run locally, on the Codex or Claude plan.

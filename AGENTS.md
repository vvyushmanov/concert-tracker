# For Codex and other agents

[CLAUDE.md](CLAUDE.md) describes the project: architecture, conventions, how to run the tests. Read it first.

## Review guidelines

Besides bugs, report these as P2 findings; the reviews run before every pull request, so nobody has to remember to look for them:

- **A change a user can see or click, without a UI test for it.** New or changed behaviour in `concert-tracker/app/` (a button, a filter, a view, what a page shows) needs a new or changed check in `concert-tracker/ui-tests/`. Name the check that is missing. Not for changes nobody can see (a refactoring, logging) or that an existing check already covers. (`tools/ui-tests-needed.py` checks that some UI test changed; you check that it is the right one.)
- **A bug fix without a test that failed before it.**

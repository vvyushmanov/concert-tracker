# Live-provider scripts

These call MusicBrainz, Last.fm, FlareSolverr and concerts-metal.com for real. Nothing runs
them for you: not CI, not `run_tests.py`. Use one to see what a provider answers today. What
our code does with an answer is tested offline in the folder above, with `fake_http.py`.

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/smoke/test_mb_service.py

Keys come from the shell or `.env` (`LASTFM_API_KEY`, `LASTFM_USER`, `FLARESOLVERR_URL`).
The database rule is the same as for every test: a test one, or none (see `testenv.py`).

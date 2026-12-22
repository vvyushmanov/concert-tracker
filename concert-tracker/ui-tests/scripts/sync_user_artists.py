"""Plays scripts/sync_user_artists.py for sync.spec.ts: says that it runs, and ends once the test
lets it. The files are in ui-tests/out/sync/, <user id>.running and <user id>.go."""
import pathlib
import sys
import time

user = sys.argv[sys.argv.index('--user-id') + 1]
files = pathlib.Path(__file__).parents[1] / 'out' / 'sync'
files.mkdir(parents=True, exist_ok=True)
(files / f'{user}.running').touch()
give_up = time.time() + 25
while not (files / f'{user}.go').exists():
    if time.time() > give_up:
        sys.exit(1)
    time.sleep(0.05)
print('SYNC_RESULT {"synced": 3, "created": 0, "updated": 3}')

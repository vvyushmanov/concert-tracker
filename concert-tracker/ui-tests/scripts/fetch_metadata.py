"""Plays scripts/fetch_metadata.py. A run for one artist or user ends at once. One for all artists, which only
deliveries.spec.ts starts, says how far it is and ends once the test lets it: ui-tests/out/refresh/go."""
import pathlib
import sys
import time

if '--artist-id' in sys.argv or '--user-id' in sys.argv:
    print('JOB_RESULT {"summary": "played by a test"}')
    sys.exit(0)
print('JOB_PROGRESS {"step": "images", "n": 4, "steps": 4, "done": 1204, "of": 5120, "found": 312}', flush=True)
go = pathlib.Path(__file__).parents[1] / 'out' / 'refresh' / 'go'
give_up = time.time() + 40
while not go.exists():
    if time.time() > give_up:
        sys.exit(1)
    time.sleep(0.05)
print('JOB_RESULT {"summary": "5 image(s) found"}')

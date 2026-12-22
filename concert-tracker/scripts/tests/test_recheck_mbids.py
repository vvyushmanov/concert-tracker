#!/usr/bin/env python3
"""
recheck_mbids.py (#78) against a test database, MusicBrainz canned. No network.

  - each verdict: confirmed, merged, replace, mismatch, namesake, ambiguous, no_match;
  - a dry run writes only its report; the suspicious artists come first;
  - it goes on where it stopped: after a limit, an outage, a half-written line;
  - an outage ends it with exit 2 and a cooldown, --wait sits the cooldown out;
  - --apply does what the report says, asks MusicBrainz nothing, clears the image
    only of a replaced artist, and leaves a row alone that changed meanwhile.

Needs a test database (tools/test-db.sh).

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_recheck_mbids.py
"""
import json
import os
import re
import sys
import tempfile
import time
from unittest import mock

import testenv

from fake_http import FakeHTTP, reply  # noqa: E402
from utils import setup_logging  # noqa: E402

setup_logging(verbose=False)

from sqlalchemy import text  # noqa: E402

import recheck_mbids  # noqa: E402
from database.artist_mbid import SOURCE_LASTFM, set_artist_mbid  # noqa: E402
from database.models import Artist  # noqa: E402
from services.metadata_service import ArtistMetadataService, MbidRepairReport  # noqa: E402
from services.provider_guard import ProviderGuard  # noqa: E402

PREFIX = '__test_recheck_'
failures = []
fx = testenv.Fixtures('recheck')
session = fx.session
tmp = tempfile.TemporaryDirectory()


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


def uuid(n):
    return f'eeeeeeee-0000-4000-8000-{n:012d}'


# name -> (stored MBID, mbidSource)
SEED = {
    'Same': (uuid(1), None),
    'Lastfm': (uuid(2), 'lastfm'),
    'Wrong': (uuid(3), None),        # the stored MBID is "Wrong Tribute"
    'Moved': (uuid(4), None),        # merged into 40
    'Gone': (uuid(5), None),         # deleted on MusicBrainz
    'Twin': (uuid(6), None),         # another "Twin" scores higher
    'Many': (uuid(7), None),         # "Many Others"; two artists of this name at the top score
    'Nobody': (uuid(8), None),       # "Someone"; no artist of this name
    'Nick': (uuid(10), None),        # "Someone Else"; this name is only another artist's alias
    'Howard': (uuid(14), None),      # "Stranger"; an alias scores above the artist of this name
    'Tied': (uuid(11), None),        # one of two of this name at the top score
    'Strivers & Søn': (uuid(12), None),  # "The Strivers and Son!": another spelling
    'Sirens': (uuid(13), None),      # "The Sirens!"; another artist is exactly "Sirens"
    'New': (uuid(9), 'musicbrainz'),  # checked under the current rules already
}


def mb_artist(n, name, score=100, **extra):
    return {'id': uuid(n), 'name': PREFIX + name, 'score': score, **extra}


STORED = {uuid(1): mb_artist(1, 'Same'), uuid(2): mb_artist(2, 'Lastfm'),
          uuid(3): mb_artist(3, 'Wrong Tribute', country='DE'), uuid(6): mb_artist(6, 'Twin'),
          uuid(7): mb_artist(7, 'Many Others'), uuid(8): mb_artist(8, 'Someone'),
          uuid(10): mb_artist(10, 'Someone Else'), uuid(11): mb_artist(11, 'Tied'),
          uuid(14): mb_artist(14, 'Stranger'), uuid(13): dict(mb_artist(13, ''), name=f'The {PREFIX}Sirens!'),
          uuid(12): dict(mb_artist(12, ''), name=f'The {PREFIX}Strivers and Son!')}
SEARCH = {'Same': [mb_artist(1, 'Same')], 'Lastfm': [mb_artist(2, 'Lastfm')],
          'Wrong': [mb_artist(3, 'Wrong Tribute'), mb_artist(30, 'Wrong', 98, type='Group')],
          # The merge target has the name as an alias only, an unrelated artist has it.
          'Moved': [mb_artist(40, 'Moved On', aliases=[{'name': PREFIX + 'Moved'}]), mb_artist(41, 'Moved', 95)],
          'Gone': [mb_artist(50, 'Gone')],
          'Twin': [mb_artist(60, 'Twin'), mb_artist(6, 'Twin', 95)],
          'Many': [mb_artist(70, 'Many'), mb_artist(71, 'Many')], 'Nobody': [mb_artist(8, 'Someone')],
          'Nick': [mb_artist(100, 'Nicholas', aliases=[{'name': PREFIX + 'Nick'}])],
          'Howard': [mb_artist(140, 'James Howard', aliases=[{'name': PREFIX + 'Howard'}]), mb_artist(141, 'Howard', 95)],
          'Tied': [mb_artist(11, 'Tied'), mb_artist(110, 'Tied')],
          'Strivers & Søn': [STORED[uuid(12)]], 'Sirens': [mb_artist(130, 'Sirens')]}
EXPECTED = {'Same': 'confirmed', 'Lastfm': 'confirmed', 'Wrong': 'replace', 'Moved': 'merged', 'Gone': 'replace',
            'Twin': 'namesake', 'Many': 'mismatch', 'Nobody': 'mismatch', 'Nick': 'mismatch', 'Howard': 'replace', 'Tied': 'ambiguous',
            'Strivers & Søn': 'no_match', 'Sirens': 'namesake'}
SUSPICIOUS = {'Howard', 'Wrong', 'Moved', 'Gone', 'Many', 'Nobody', 'Nick', 'Strivers & Søn', 'Sirens'}  # another name behind the MBID


def cleanup():
    session.rollback()
    session.query(Artist).filter(Artist.name.like(PREFIX.replace('_', r'\_') + '%')).delete(synchronize_session=False)
    session.execute(text('DELETE FROM ProviderCooldown'))
    session.commit()


def seed():
    cleanup()
    now = int(time.time()) - 100
    for name, (mbid, source) in SEED.items():
        session.add(Artist(name=PREFIX + name, mbid=mbid, mbidSource=source, imageUrl=f'https://img/{name}.jpg',
                           imageSource='coverart', imageCheckedAt=5, createdAt=now, updatedAt=now))
    session.commit()


def rows():
    session.commit()
    session.expire_all()
    found = session.query(Artist).filter(Artist.name.like(PREFIX.replace('_', r'\_') + '%'))
    return {a.name[len(PREFIX):]: (a.mbid, a.mbidSource, a.imageUrl, a.imageSource, a.imageCheckedAt) for a in found}


def search(params):
    """MusicBrainz's /artist search: by MBIDs, or by name."""
    query = params['query']
    if query.startswith('arid:'):
        ids = re.findall(r'[0-9a-f-]{36}', query)
        return reply(200, {'artists': [STORED[i] for i in ids if i in STORED]})
    name = re.match(r'artist:"(.*)"', query).group(1)
    return reply(200, {'artists': SEARCH.get(name.removeprefix(PREFIX), [])})


def run(path, *flags, answer=search):
    with FakeHTTP() as http:
        http.on('musicbrainz.org', answer)
        http.on(f'musicbrainz.org/ws/2/artist/{uuid(4)}', reply(200, {
            'id': uuid(40), 'name': PREFIX + 'Moved On', 'aliases': [{'name': PREFIX + 'Moved'}]}))
        http.on(f'musicbrainz.org/ws/2/artist/{uuid(5)}', reply(404, {'error': 'Not Found'}))
        # Only this test's artists: the database may hold others (CI runs the tests in one).
        with mock.patch.object(recheck_mbids, 'UNCHECKED',
                               recheck_mbids.UNCHECKED & Artist.name.like(PREFIX.replace('_', r'\_') + '%')):
            code = recheck_mbids.main(['--report', path, '--no-color-log', *flags])
    return code, http


def report(path):
    with open(path, encoding='utf-8') as f:
        return [json.loads(line) for line in f]


def verdicts(path):
    return {r['name'][len(PREFIX):]: r['verdict'] for r in report(path)}


def path(name):
    return os.path.join(tmp.name, name)


print('Dry run')
seed()
before = rows()
full = path('full.jsonl')
code, http = run(full)
check(code == 0 and verdicts(full) == EXPECTED, f'every verdict (exit {code}, got {verdicts(full)})')
check(rows() == before, 'the database is as it was')
order = [r['name'][len(PREFIX):] for r in report(full)]
check(set(order[:len(SUSPICIOUS)]) == SUSPICIOUS, f'another name behind the MBID: first (got {order})')
line = next(r for r in report(full) if r['name'] == PREFIX + 'Wrong')
check(line['new_mbid'] == uuid(30) and line['stored_artist'] == PREFIX + 'Wrong Tribute (DE)'
      and line['new_artist'] == PREFIX + 'Wrong (Group)', f'the line says who is who (got {line})')
code, http = run(full)
check(code == 0 and not http.calls and len(report(full)) == len(EXPECTED), 'run again: all checked, nobody asked')

print('Going on where it stopped')
part = path('part.jsonl')
code, _ = run(part, '--limit', '3')
check(code == 0 and len(report(part)) == 3, '--limit 3: three lines')
with open(part, 'ab') as f:
    f.write('{"id": 12, "name": "half an ü'.encode()[:-1])  # cut inside the character
code, _ = run(part)
check(code == 0 and verdicts(part) == EXPECTED and len(report(part)) == len(EXPECTED),
      'a half-written last line is dropped, the rest checked once')
with open(part, 'rb+') as f:
    f.truncate(os.path.getsize(part) - 1)
code, _ = run(part)
check(len(report(part)) == len(EXPECTED), 'a last line without a newline (an editor) is kept')
session.execute(text('UPDATE Artist SET mbid = :m WHERE name = :n'), {'m': uuid(2), 'n': PREFIX + 'Same'})
session.commit()
code, _ = run(part)
check(len(report(part)) == len(EXPECTED) + 1, 'an artist whose MBID changed since is checked again')

print('MusicBrainz down')
seed()
down = path('down.jsonl')
state = {'n': 0}


def flaky(params):
    """Answers the first name search, then 503."""
    if params.get('query', '').startswith('artist:'):
        state['n'] += 1
        if state['n'] > 1:
            return reply(503)
    return search(params)


code, _ = run(down, answer=flaky)
check(code == 2 and len(report(down)) == 1, f'exit 2, what was checked is kept (exit {code}, {len(report(down))} lines)')
session.commit()
check(session.execute(text("SELECT COUNT(*) FROM ProviderCooldown WHERE provider = 'musicbrainz'")).scalar() == 1,
      'a MusicBrainz cooldown is stored')
session.commit()
code, http = run(down)
check(code == 2 and not http.calls, 'in the cooldown: nobody asked, exit 2')
session.execute(text('DELETE FROM ProviderCooldown'))
session.commit()
code, _ = run(down)
check(code == 0 and verdicts(down) == EXPECTED, 'after it: the rest is checked')

print('Apply')


def fresh_report(name):
    """New rows (new ids) and the report on them."""
    seed()
    run(path(name))
    return path(name)


full = fresh_report('apply.jsonl')
before = rows()
code, http = run(full, '--apply')
now = rows()
check(code == 0 and not http.calls, 'asks MusicBrainz nothing')
check(now['Same'] == (uuid(1), 'musicbrainz', 'https://img/Same.jpg', 'coverart', 5), 'confirmed: only the source is set')
check(now['Wrong'] == (uuid(30), 'musicbrainz', None, None, None), f'replaced: new MBID, no image, no stamp (got {now["Wrong"]})')
check(now['Gone'][:3] == (uuid(50), 'musicbrainz', None), 'a deleted MBID: replaced too')
check(now['Moved'] == (uuid(40), 'musicbrainz', 'https://img/Moved.jpg', 'coverart', None),
      'merged: new MBID, the image stays, the stamp of the old MBID goes')
untouched = ('Twin', 'Tied', 'Strivers & Søn', 'Sirens', 'New')
mismatches = ('Many', 'Nobody', 'Nick')
check(all(now[k] == before[k] for k in untouched), 'namesake, ambiguous, no match: untouched')
check(all(now[k] == before[k] for k in mismatches), 'mismatch: untouched unless asked for')
code, _ = run(full, '--apply')
check(code == 0 and rows() == now, 'applied twice: no change')
run(full, '--apply', '--clear-mismatches')
now = rows()
check(all(now[k] == (None, 'rejected', None, None, None) for k in mismatches), '--clear-mismatches: no MBID, no image')
session.commit()
check(session.query(Artist).filter_by(name=PREFIX + 'Nobody').one().mbidCheckedAt is not None,
      'and MusicBrainz is not asked about them again right away')
check(all(now[k] == before[k] for k in untouched), 'the others stay')

print('A rejected MBID does not come back')


def look_up(name):
    """The metadata job's MBID lookup for one artist."""
    artist = session.query(Artist).filter_by(name=PREFIX + name).one()
    with FakeHTTP() as http:
        http.on('musicbrainz.org', search)
        ArtistMetadataService().lookup_mbids_on_musicbrainz(
            [artist], ProviderGuard('musicbrainz'), MbidRepairReport(), session)
    session.commit()


nick = session.query(Artist).filter_by(name=PREFIX + 'Nick').one()
check(not set_artist_mbid(session, nick, uuid(10), SOURCE_LASTFM), "Last.fm's MBID is refused")
session.commit()
look_up('Nick')
check(rows()['Nick'][:2] == (None, 'rejected'), 'an alias of somebody else does not fill it')
SEARCH['Nick'].append(mb_artist(101, 'Nick', 95))
look_up('Nick')
check(rows()['Nick'][:2] == (uuid(101), 'musicbrainz'), 'an artist of this very name on MusicBrainz does')
SEARCH['Nick'].pop()

full = fresh_report('changed.jsonl')
session.execute(text('UPDATE Artist SET mbid = :m WHERE name = :n'), {'m': uuid(31), 'n': PREFIX + 'Wrong'})
session.execute(text("UPDATE Artist SET mbidSource = 'musicbrainz' WHERE name = :n"), {'n': PREFIX + 'Gone'})
session.commit()
run(full, '--apply')
now = rows()
check(now['Wrong'][0] == uuid(31) and now['Wrong'][2], 'the MBID changed since the check: left alone')
check(now['Gone'][0] == uuid(5), 'the source changed since the check: left alone')
check(now['Same'][1] == 'musicbrainz', 'the other lines are applied')

print('A vetoed replacement')
full = fresh_report('veto.jsonl')
with open(full, encoding='utf-8') as f:
    lines = [line.replace('"verdict": "replace"', '"verdict": "keep"') if PREFIX + 'Wrong' in line else line for line in f]
with open(full, 'w', encoding='utf-8') as f:
    f.writelines(lines)
code, http = run(full)
check(code == 0 and not http.calls and verdicts(full)['Wrong'] == 'keep', 'is not checked again')
run(full, '--apply')
now = rows()
check(now['Wrong'][:3] == (uuid(3), None, 'https://img/Wrong.jpg') and now['Gone'][0] == uuid(50), 'is not applied, the others are')
check(run(path('missing.jsonl'), '--apply')[0] == 1, 'no report: exit 1')
with open(path('bad.jsonl'), 'w') as f:
    f.write('{"id": 1, "name": "x", "mbid": "nope", "verdict": "replace"}\n{}\n')
check(run(path('bad.jsonl'), '--apply')[0] == 1, 'a broken report: exit 1, nothing applied')

tmp.cleanup()
print()
if failures:
    print(f'❌ {len(failures)} check(s) failed:')
    for f in failures:
        print(f'   - {f}')
    sys.exit(1)
print('✅ all MBID re-check checks passed')

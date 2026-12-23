#!/usr/bin/env python3
"""
One-off: check the MBIDs stored before #64 against MusicBrainz (#78).

Before #64 the lookup took MusicBrainz's top-scored artist whatever its name, so
some stored MBIDs belong to somebody else, and with them the image. This looks
every artist with mbidSource NULL or 'lastfm' up by name under today's rules
(exact name or alias, score >= 90, not ambiguous) and compares.

Two steps. The first only reads the database:

    python recheck_mbids.py --report mbid-recheck.jsonl

It writes one JSON line per artist and prints the counts and the replacements.
Interrupted, or stopped by a MusicBrainz outage, it goes on where it was when run
again with the same file. MusicBrainz allows one request a second: a full pass over
6000 artists takes hours, but the artists whose stored MBID carries another name
come first, and only those can become replacements. Read the replacements and the
mismatches; to veto one, change its verdict in the file to "keep" (a deleted line would
only be checked again). Then:

    python recheck_mbids.py --report mbid-recheck.jsonl --apply

It does what the file says and asks MusicBrainz nothing. A row that changed since
(name, MBID or source) is left alone. The file is the log of old -> new MBIDs: keep it.

Add --clear-mismatches to also drop the MBIDs that belong to somebody else with no
replacement known, and their images: no image beats a stranger's.

Verdicts (`verdict` in the file):
    confirmed   the same MBID                           -> mbidSource = 'musicbrainz'
    merged      the same artist, MusicBrainz merged its
                MBID into another                       -> the new MBID; image kept, stamp cleared
    replace     another artist has this very name (an
                alias is not enough), and the stored
                one does not                            -> the new MBID; image and stamp cleared
    mismatch    the stored one is called something else
                (or was deleted), and nobody can
                replace it with confidence              -> kept; with --clear-mismatches no MBID, no image
    namesake    another artist of this name scored
                higher, but the stored one is called
                that too, give or take the spelling     -> kept
    ambiguous   several artists have this name          -> kept
    no_match    MusicBrainz finds nobody of exactly
                this name, but the stored one is close
                ("The Strivers" for "Strivers")         -> kept
    keep        your veto of a replace or a mismatch    -> kept

The next metadata run fetches the images of replaced artists.

Exit codes: 0 done, 1 failed, 2 MusicBrainz failed for some artists (run it again),
3 a metadata pass holds the lock (it uses the same one request a second).
"""

import argparse
import json
import os
import re
import sys
import time
from collections import Counter
from typing import Dict, List, Optional

from dotenv import load_dotenv
from sqlalchemy import case, or_, update
from sqlalchemy.orm import Session, sessionmaker

from database.artist_mbid import SOURCE_LASTFM, SOURCE_MUSICBRAINZ, SOURCE_REJECTED, clean_mbid
from database.config import get_engine
from database.models import Artist
from fetch_metadata import EXIT_BUSY, EXIT_PARTIAL, acquire_lock, release_lock
from services.musicbrainz_service import (
    MusicBrainzService, artist_names, is_named, normalize_name, pick_match)
from services.provider_guard import ProviderGuard
from services.spotify_ids import SOURCE_USER
from utils import get_logger, setup_logging

logger = get_logger(__name__)

CONFIRMED, MERGED, REPLACE, MISMATCH = 'confirmed', 'merged', 'replace', 'mismatch'
NAMESAKE, AMBIGUOUS, NO_MATCH = 'namesake', 'ambiguous', 'no_match'
KEEP = 'keep'  # written by hand over a "replace" or "mismatch"
VERDICTS = (CONFIRMED, MERGED, REPLACE, MISMATCH, NAMESAKE, AMBIGUOUS, NO_MATCH, KEEP)

# Rows this job may touch: an MBID that no current-rules MusicBrainz match stands behind.
UNCHECKED = or_(Artist.mbidSource.is_(None), Artist.mbidSource == SOURCE_LASTFM)


# -- the report file ---------------------------------------------------------------

def read_report(path: str) -> List[Dict]:
    """The report's lines; the last one wins for an artist checked twice. A half
    line at the end (the job was killed while writing) is dropped."""
    if not os.path.exists(path):
        return []
    rows: Dict[int, Dict] = {}
    with open(path, 'rb') as f:  # bytes: a torn line may end inside a character
        lines = f.read().split(b'\n')
    for n, line in enumerate(lines, 1):
        if not line.strip():
            continue
        try:
            row = json.loads(line.decode('utf-8'))
            if row['verdict'] not in VERDICTS or not isinstance(row['id'], int):
                raise ValueError('not a line of this report')
            if not row['name'] or not clean_mbid(row['mbid']):
                raise ValueError('no name or MBID')
            if row['verdict'] in (MERGED, REPLACE) and not clean_mbid(row['new_mbid']):
                raise ValueError('no new MBID')
        except (ValueError, KeyError, TypeError) as e:
            if n == len(lines):
                logger.warning(f'{path}: dropped an unfinished last line')
                continue
            raise ValueError(f'{path}, line {n}: {e}')
        rows[row['id']] = row
    return list(rows.values())


class ReportWriter:
    """Appends lines, each flushed: an interrupted run keeps what it checked."""

    def __init__(self, path: str):
        end = b''
        if os.path.exists(path):
            with open(path, 'rb+') as f:
                data = f.read()
                keep = data.rfind(b'\n') + 1
                if keep < len(data):  # no newline at the end
                    try:
                        json.loads(data[keep:])
                        end = b'\n'       # a whole line: an editor dropped the newline
                    except ValueError:
                        f.truncate(keep)  # half a line: the last run was killed
        self._file = open(path, 'a', encoding='utf-8')
        self._file.write(end.decode())

    def write(self, row: Dict) -> None:
        self._file.write(json.dumps(row, ensure_ascii=False) + '\n')
        self._file.flush()

    def close(self) -> None:
        self._file.close()


# -- checking ------------------------------------------------------------------------

def describe(artist: Optional[Dict]) -> Optional[str]:
    """'Fenris (NL, Group, black metal band)' for the report's reader."""
    if artist is None:
        return None
    facts = [artist.get('country'), artist.get('type'), artist.get('disambiguation')]
    facts = ', '.join(str(f) for f in facts if f)
    return artist['name'] + (f' ({facts})' if facts else '')


# Letters that Unicode does not split into a base letter and a mark.
_LETTERS = str.maketrans({'ø': 'o', 'ł': 'l', 'đ': 'd', 'ð': 'd', 'ħ': 'h', 'ı': 'i', 'æ': 'ae', 'œ': 'oe',
                          'þ': 'th', '&': ' and ', '+': ' and '})


def loose_name(name: str) -> str:
    """A name down to its letters and digits, without a leading "The". Only good
    for telling a different spelling from a different artist, not for matching."""
    plain = normalize_name(name)
    letters = ''.join(c for c in re.sub(r'^the ', '', plain.translate(_LETTERS)) if c.isalnum())
    return letters or plain


def is_spelled_like(artist: Dict, name: str) -> bool:
    return loose_name(name) in {loose_name(n) for n in artist_names(artist) if n}


def judge(name: str, mbid: str, stored: Optional[Dict], candidates: List[Dict]) -> Dict:
    """The verdict on one artist.

    ``stored``: the MusicBrainz artist behind the stored MBID (another ``id`` if it
    was merged), None if MusicBrainz has deleted it. ``candidates``: the hits of
    the search by name.
    """
    match, why = pick_match(name, candidates, MusicBrainzService.MIN_SCORE)
    row = {'new_mbid': None, 'stored_artist': describe(stored), 'new_artist': describe(match), 'detail': why}
    ours = stored is not None and is_spelled_like(stored, name)
    if ours and stored['id'] != mbid:
        # MusicBrainz says itself where the MBID went: no search needed.
        return {**row, 'verdict': MERGED, 'new_mbid': stored['id'], 'new_artist': describe(stored)}
    if match is not None:
        if stored is not None and match['id'] == stored['id']:
            return {**row, 'verdict': CONFIRMED}
        row['detail'] = f"score {match['score']}"
        if ours:
            # Both artists are called that: the search score says which is better
            # known, not which one plays our concerts.
            return {**row, 'verdict': NAMESAKE}
        if is_named(match, name, by_alias=False):
            return {**row, 'verdict': REPLACE, 'new_mbid': match['id']}
        # An alias may be anybody's nickname ("Howard" is a film composer's).
        row['detail'] += ', only by an alias'
    if not ours:
        return {**row, 'verdict': MISMATCH}
    return {**row, 'verdict': AMBIGUOUS if why.startswith('ambiguous') else NO_MATCH}


class Checker:
    """MusicBrainz behind the run's guard. With ``wait``, sits a cooldown out
    instead of ending the run."""

    def __init__(self, service: MusicBrainzService, guard: ProviderGuard, wait: bool):
        self.service, self.guard, self.wait = service, guard, wait

    def ready(self) -> bool:
        while self.guard.blocked():
            if not self.wait or self.guard.until is None:  # None: refused for good
                return False
            pause = max(1.0, self.guard.until - time.time() + 1)
            logger.info(f'MusicBrainz is paused: going on in {pause / 60:.0f} min')
            time.sleep(pause)
        return True

    def ask(self, call, *args):
        """The answer (a LookupResult), or None if MusicBrainz gave none."""
        if not self.ready():
            return None
        result = call(*args)
        self.guard.record(result)
        return None if result.failed else result

    BATCH_ROUNDS = 5

    def stored_artists(self, mbids: List[str]) -> Dict[str, Dict]:
        """The artists behind the MBIDs, MBIDS_PER_REQUEST at a time; a batch
        MusicBrainz did not answer is asked again later. An MBID missing from the
        result was merged, deleted or not answered: looked at on its own later."""
        size = self.service.MBIDS_PER_REQUEST
        batches = [mbids[i:i + size] for i in range(0, len(mbids), size)]
        known: Dict[str, Dict] = {}
        for _ in range(self.BATCH_ROUNDS):
            unanswered = []
            for batch in batches:
                answer = self.ask(self.service.artists_by_mbid, batch)
                if answer is None:
                    unanswered.append(batch)
                else:
                    known.update(answer.value)
            batches = unanswered
            if not batches or not self.ready():
                break
        logger.info(f'Names behind {len(known)} of {len(mbids)} stored MBIDs known')
        return known

    def check(self, name: str, mbid: str, stored: Optional[Dict]) -> Optional[Dict]:
        """The verdict on one artist, None if MusicBrainz did not answer."""
        if stored is None:
            answer = self.ask(self.service.get_artist, mbid)
            if answer is None:
                return None
            stored = answer.value if answer.found else None
        hits = self.ask(self.service.search_artists, name)
        return None if hits is None else judge(name, mbid, stored, hits.value)


def run_check(session: Session, path: str, limit: Optional[int], wait: bool) -> int:
    done = {(r['id'], r['name'], r['mbid']) for r in read_report(path)}
    rows = [(a.id, a.name, a.mbid) for a in
            session.query(Artist.id, Artist.name, Artist.mbid)
            .filter(UNCHECKED, Artist.mbid.isnot(None), Artist.mbid != '').order_by(Artist.id)]
    session.commit()  # no transaction stays open while MusicBrainz is asked
    todo = [r for r in rows if r not in done]
    logger.info(f'{len(rows)} stored MBIDs to check, {len(rows) - len(todo)} of them already in {path}')
    broken = [r for r in todo if not clean_mbid(r[2])]
    for artist_id, name, mbid in broken:
        logger.warning(f'{name} (id {artist_id}): {mbid!r} is not an MBID, not checked')
    todo = [r for r in todo if clean_mbid(r[2])]
    if not todo:
        return 0

    checker = Checker(MusicBrainzService(), ProviderGuard('musicbrainz', session, label='MusicBrainz'), wait)
    known = checker.stored_artists(sorted({r[2] for r in todo}))
    # Another name behind the stored MBID (or nobody): the only possible replacements.
    suspicious = [r for r in todo if r[2] not in known or not is_named(known[r[2]], r[1])]
    first = set(suspicious)
    logger.info(f'{len(suspicious)} of {len(todo)} have another name on MusicBrainz: checked first')
    todo = (suspicious + [r for r in todo if r not in first])[:limit]

    writer = ReportWriter(path)
    unanswered = 0
    try:
        for n, (artist_id, name, mbid) in enumerate(todo, 1):
            if not checker.ready():
                unanswered += len(todo) - n + 1
                break
            verdict = checker.check(name, mbid, known.get(mbid))
            if verdict is None:
                unanswered += 1
                continue
            writer.write({'id': artist_id, 'name': name, 'mbid': mbid, **verdict,
                          'checked_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())})
            if verdict['verdict'] in (REPLACE, MERGED, MISMATCH):
                logger.info(f"{verdict['verdict']}: {name}: {mbid} {verdict['stored_artist']} "
                            f"-> {verdict['new_mbid']} {verdict['new_artist']}")
            if n % 100 == 0:
                logger.info(f'{n}/{len(todo)} checked')
    finally:
        writer.close()
    if unanswered:
        logger.warning(f'{unanswered} artist(s) not checked, MusicBrainz did not answer: '
                       f'run it again with the same --report')
    return EXIT_PARTIAL if unanswered else 0


def summarize(rows: List[Dict]) -> str:
    """Counts, replacements and mismatches, for the log and the issue."""
    counts = Counter(r['verdict'] for r in rows)
    lines = [f'{len(rows)} checked: ' + ', '.join(f'{v} {counts[v]}' for v in VERDICTS)]
    for verdict in (REPLACE, MISMATCH):
        for row in sorted((r for r in rows if r['verdict'] == verdict), key=lambda r: r['name'].casefold()):
            lines.append(f"  {verdict}: {row['name']} (id {row['id']}): {row['mbid']} "
                         f"{row['stored_artist'] or '(deleted)'}"
                         + (f" -> {row['new_mbid']} {row['new_artist']}" if verdict == REPLACE else ''))
    return '\n'.join(lines)


# -- applying ------------------------------------------------------------------------

def apply_report(session: Session, rows: List[Dict], clear_mismatches: bool = False) -> Counter:
    """Write the verdicts that change something. Returns what happened, per verdict
    ('stale': the row is not as it was when checked, so it was left alone)."""
    done: Counter = Counter()
    for row in rows:
        verdict, now = row['verdict'], int(time.time())
        if verdict not in (CONFIRMED, MERGED, REPLACE) and not (verdict == MISMATCH and clear_mismatches):
            continue
        if verdict == CONFIRMED:
            values = {'mbidSource': SOURCE_MUSICBRAINZ}
        else:
            # The image stamp says that nobody had an image for the old MBID.
            # So does the one that nobody links to Spotify.
            values = {'imageCheckedAt': None, 'spotifyCheckedAt': None, 'updatedAt': now}
            if verdict == MISMATCH:  # MusicBrainz was just asked: not again for a while
                values.update(mbid=None, mbidSource=SOURCE_REJECTED, mbidCheckedAt=now)
            else:
                values.update(mbid=clean_mbid(row['new_mbid']), mbidSource=SOURCE_MUSICBRAINZ, mbidCheckedAt=None)
            if verdict != MERGED:
                # The Spotify link of the old MBID is the stranger's, like the image. An ID a
                # user chose (#179) never came from it.
                chosen = Artist.spotifyIdSource == SOURCE_USER
                values.update(imageUrl=None, imageSource=None, spotifyId=case((chosen, Artist.spotifyId)),
                              spotifyIdSource=case((chosen, Artist.spotifyIdSource)))
        changed = session.execute(
            update(Artist)
            .where(Artist.id == row['id'], Artist.name == row['name'], Artist.mbid == row['mbid'], UNCHECKED)
            .values(**values)
            .execution_options(synchronize_session=False)
        ).rowcount
        session.commit()  # short transactions: other jobs write artists too
        done[verdict if changed else 'stale'] += 1
        if changed and verdict != CONFIRMED:
            logger.info(f"{row['name']} (id {row['id']}): {row['mbid']} -> {row['new_mbid']} ({verdict})")
    return done


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description='Check the MBIDs stored before #64 against MusicBrainz (reads only, unless --apply)')
    parser.add_argument('--report', required=True, help='the JSON-lines file of verdicts, written and resumed')
    parser.add_argument('--apply', action='store_true', help='write the verdicts in --report to the database')
    parser.add_argument('--clear-mismatches', action='store_true',
                        help='with --apply: also drop the MBID and image of every "mismatch"')
    parser.add_argument('--limit', type=int, help='check at most this many artists')
    parser.add_argument('--wait', action='store_true', help='sit out a MusicBrainz cooldown instead of stopping')
    parser.add_argument('--db-path', help='SQLite database (default: DATABASE_URL)')
    parser.add_argument('--verbose', action='store_true')
    parser.add_argument('--no-color-log', action='store_true')
    args = parser.parse_args(argv)
    setup_logging(verbose=args.verbose, use_colors=not args.no_color_log)
    load_dotenv()

    session = sessionmaker(bind=get_engine(args.db_path))()
    try:
        if args.apply:
            rows = read_report(args.report)
            if not rows:
                logger.error(f'{args.report} has no verdicts: run without --apply first')
                return 1
            logger.info(summarize(rows))
            done = apply_report(session, rows, args.clear_mismatches)
            logger.info('Applied: ' + ', '.join(f'{k} {done[k]}' for k in (CONFIRMED, MERGED, REPLACE, MISMATCH))
                        + f"; {done['stale']} left alone, changed since the check")
            return 0
        lock = acquire_lock()
        if lock is None:
            logger.info('A metadata pass is running — exiting.')
            return EXIT_BUSY
        try:
            code = run_check(session, args.report, args.limit, args.wait)
        finally:
            release_lock(lock)
        logger.info(summarize(read_report(args.report)))
        logger.info('Nothing was written to the database. To write it: the same command with --apply')
        return code
    except (ValueError, OSError) as e:
        logger.error(str(e))
        return 1
    finally:
        session.close()


if __name__ == '__main__':
    sys.exit(main())

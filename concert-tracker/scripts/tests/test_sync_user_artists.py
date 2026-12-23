#!/usr/bin/env python3
"""
sync_user_artists.py: the rows upsert_lastfm_artists() writes, and the whole job with a
canned Last.fm library (fake_http.py).

Needs a test database (tools/test-db.sh):
    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_sync_user_artists.py
"""
import sys

import testenv
from fake_http import FakeHTTP, lastfm_library

from utils import get_logger, setup_logging
from database import ConcertDatabaseWriter
from database.models import Artist, UserArtist, UserSetting
import sync_user_artists
from sync_user_artists import upsert_lastfm_artists

logger = get_logger(__name__)
setup_logging(verbose=True)

PREFIX = "__test_sync_"
results = []


def check(cond, msg):
    results.append(cond)
    print(("  ✅ " if cond else "  ❌ ") + msg)


def whole_job(fx):
    print("sync_user_artists.py")
    mbid = "39a31de6-763d-48b6-a45c-f7cfad58ffd8"
    played, both, hyphen, rare, followed = (PREFIX + n for n in ("Played", "Both", "A-ha-ha", "Rare", "Followed"))
    user = fx.user("job")
    fx.session.add_all(UserSetting(userId=user.id, key=k, value=v, valueType="string") for k, v in (
        ("LASTFM_USER", "someone"), ("LASTFM_API_KEY", "their-own"), ("MIN_PLAYCOUNT", "40")))
    fx.follow(user, fx.artist(both), playcount=10, playcount12month=2)
    fx.follow(user, fx.artist(followed), playcount=5)
    with FakeHTTP() as http:
        http.on("audioscrobbler.com", lastfm_library(
            overall=[{"name": played, "playcount": "900", "mbid": mbid}, {"name": both, "playcount": "700", "mbid": ""},
                     {"name": hyphen, "playcount": "60", "mbid": ""}, {"name": rare, "playcount": "39", "mbid": ""}],
            month12=[{"name": played, "playcount": "120", "mbid": mbid}, {"name": hyphen, "playcount": "7", "mbid": ""},
                     {"name": rare, "playcount": "3", "mbid": ""}]))
        code = sync_user_artists.main(["--user-id", str(user.id), "--no-color-log"])
    check(code == 0, f"exit 0 (got {code})")
    check({p["api_key"] for _, _, p in http.calls} == {"their-own"}, "Last.fm is asked with the user's own key")
    rows = {a.name: (ua.playcount, ua.playcount12month, ua.recent, a.mbid) for ua, a in fx.fresh()
            .query(UserArtist, Artist).join(Artist, UserArtist.artistId == Artist.id).filter(UserArtist.userId == user.id)}
    check(rows.get(played) == (900, 120, True, mbid), f"playcounts, recent and MBID (got {rows.get(played)})")
    check(rows.get(hyphen) == (60, 7, True, None), f"a hyphen in a name doesn't make it an MBID (got {rows.get(hyphen)})")
    check(rows.get(both) == (700, 0, False, None), f"Last.fm's playcount wins over the stored one (got {rows.get(both)})")
    check(rows.get(followed, ())[:1] == (5,), "a follow Last.fm doesn't have stays as it was")
    check(set(rows) == {played, hyphen, both, followed}, f"nobody below the threshold, no artist named by an MBID (got {sorted(rows)})")


def main():
    fx = testenv.Fixtures('sync')
    whole_job(fx)
    user_id = fx.user().id

    # Synthetic Last.fm payload (mirrors LastFMService.fetch_all_user_artists shape:
    # overall_dict is keyed by BOTH lowercase name and mbid).
    name_a = PREFIX + "Aurora"
    name_m = PREFIX + "Manual"
    name_low = PREFIX + "LowPlay"
    mbid_a = "11111111-1111-1111-1111-111111111111"
    overall = {
        name_a.lower(): {"name": name_a, "playcount": 100, "mbid": mbid_a},
        mbid_a: {"name": name_a, "playcount": 100, "mbid": mbid_a},  # MBID-keyed dup → must be ignored
        name_m.lower(): {"name": name_m, "playcount": 80, "mbid": ""},
        name_low.lower(): {"name": name_low, "playcount": 5, "mbid": ""},  # below threshold
    }
    month12 = {name_a.lower(): {"playcount": 30}}

    writer = ConcertDatabaseWriter(user_id=user_id)
    synced = upsert_lastfm_artists(writer, overall, month12, min_playcount=40)
    check(synced == 2, f"synced 2 artists (got {synced}) — LowPlay below threshold + MBID dup excluded")

    rows = (
        writer.session.query(UserArtist, Artist)
        .join(Artist, UserArtist.artistId == Artist.id)
        .filter(UserArtist.userId == user_id)
        .all()
    )
    byname = {a.name: ua for ua, a in rows}
    check(set(byname.keys()) == {name_a, name_m}, f"UserArtist rows are exactly Aurora+Manual (got {sorted(byname)})")
    check(byname[name_a].playcount == 100 and byname[name_a].playcount12month == 30 and byname[name_a].recent is True,
          "Aurora: playcount=100, 12m=30, recent=True")
    check(byname[name_m].playcount == 80 and byname[name_m].recent is False,
          "Manual: playcount=80, recent=False (no 12m plays)")
    aurora = writer.session.query(Artist).filter_by(name=name_a).first()
    check(aurora.mbid == mbid_a, "Aurora Artist got its MBID stored")

    check(all(ua.playcountAt for ua in byname.values()), "and when Last.fm was read (#165)")

    # Update path: re-run with a higher playcount → updates, no duplicate row, and the user's own mark stays (#15)
    byname[name_a].favorite = True
    for ua in byname.values():
        ua.playcountAt = 1
    writer.session.commit()
    overall[name_a.lower()]["playcount"] = 150
    synced2 = upsert_lastfm_artists(writer, overall, month12, min_playcount=40, asked_at=1000)
    check(synced2 == 2, "re-sync processes the same 2 artists")
    ua_count = writer.session.query(UserArtist).filter_by(userId=user_id).count()
    check(ua_count == 2, f"still exactly 2 UserArtist rows after re-sync (got {ua_count}) — no duplicates")
    writer.session.expire_all()
    aurora_ua = (
        writer.session.query(UserArtist)
        .join(Artist, UserArtist.artistId == Artist.id)
        .filter(UserArtist.userId == user_id, Artist.name == name_a)
        .first()
    )
    check(aurora_ua.playcount == 150, f"Aurora playcount updated to 150 (got {aurora_ua.playcount})")
    check(aurora_ua.favorite is True, "Aurora is still a favorite after the sync")
    check([ua.playcountAt for ua in writer.session.query(UserArtist).filter_by(userId=user_id)] == [1000, 1000],
          "with the time Last.fm was asked, also for the one with the same number")
    writer.get_or_create_user_artist(writer.get_or_create_artist(PREFIX + "ByHand"))
    writer.session.flush()
    check(writer.session.query(UserArtist).filter_by(userId=user_id, playcountAt=None).count() == 1,
          "a follow without a number has no time")
    writer.session.rollback()

    passed = sum(1 for r in results if r)
    print(f"\n{'✅ PASS' if passed == len(results) else '❌ FAIL'} — {passed}/{len(results)} checks")
    return 0 if passed == len(results) else 1


if __name__ == "__main__":
    sys.exit(main())

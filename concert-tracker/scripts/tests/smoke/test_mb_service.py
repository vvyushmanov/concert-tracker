#!/usr/bin/env python3
"""Live MusicBrainz checks (network). The offline outcome tests are in
test_provider_outcomes.py."""

import sys
import os
import unittest
import time
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # tests/
import testenv

testenv.allow_network()
from services.musicbrainz_service import MusicBrainzService
from services.provider_result import Outcome

RATE_LIMIT_DELAY = 1.1


class TestMusicBrainzService(unittest.TestCase):
    def test_lookup_artist(self):
        mb_service = MusicBrainzService()
        time.sleep(RATE_LIMIT_DELAY)
        result = mb_service.lookup_artist("Sabaton")
        self.assertIs(result.outcome, Outcome.FOUND, result.detail)
        self.assertEqual(result.value["name"], "Sabaton")
        self.assertEqual(result.value["id"], "39a31de6-763d-48b6-a45c-f7cfad58ffd8")

    def test_lookup_nonexistent_artist(self):
        mb_service = MusicBrainzService()
        time.sleep(RATE_LIMIT_DELAY)
        result = mb_service.lookup_artist("Nonexistent Artist Qzxv Plorb")
        self.assertIs(result.outcome, Outcome.NOT_FOUND, result.detail)


if __name__ == "__main__":
    unittest.main()

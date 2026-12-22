"""
The User-Agent of every request to an outside API: it names the application, as
Nominatim's and MusicBrainz's usage policies ask, and never a person or an account.
"""

USER_AGENT = 'ConcertTracker/1.0'
HEADERS = {'User-Agent': USER_AGENT}

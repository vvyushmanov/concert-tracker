"""
The User-Agent of every request to an outside API: it names the application, as
Nominatim's and MusicBrainz's usage policies ask, and never a person or an account.

Not for the source site: HTTPClient sends a browser's there, and a client of an API
passes this one in its headers.
"""

USER_AGENT = 'ConcertTracker/1.0'
HEADERS = {'User-Agent': USER_AGENT}

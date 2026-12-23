"""
The User-Agent of every request to an outside API: it names the application, and never a
person or an account (#91). lib/providers/lookup.ts sends the same.
"""

USER_AGENT = 'ConcertTracker/1.0'
HEADERS = {'User-Agent': USER_AGENT}

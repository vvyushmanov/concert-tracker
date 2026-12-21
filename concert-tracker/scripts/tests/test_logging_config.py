#!/usr/bin/env python3
"""
One logging setup for every script (#62): LOG_LEVEL, logs on stderr (stdout is
the result), no colour codes off a terminal, credentials masked. No database.

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_logging_config.py
"""
import io
import logging
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from utils.logging_config import redact, setup_logging, level_from_env  # noqa: E402

failures = []


def check(cond, msg):
    print(f"  {'✅' if cond else '❌'} {msg}")
    if not cond:
        failures.append(msg)


print("redact")
check(redact('http://user:s3cret@1.2.3.4:8080') == 'http://***@1.2.3.4:8080', 'proxy URL userinfo')
check(redact('socks5://u:p@host:1080/x') == 'socks5://***@host:1080/x', 'any scheme')
check(redact('line user:pass@10.0.0.1:3128 bad') == 'line ***@10.0.0.1:3128 bad', 'bare proxy line')
check(redact('GET /2.0/?method=x&api_key=abc123&format=json') == 'GET /2.0/?method=x&api_key=***&format=json', 'api_key in a query string')
check(redact('download?token=XYZ&mode=direct') == 'download?token=***&mode=direct', 'token in a query string')
check(redact('Authorization: Bearer abcdefghijklmnop') == 'Authorization: Bearer ***', 'bearer token')
check(redact('https://musicbrainz.org/ws/2/artist/?query=a') == 'https://musicbrainz.org/ws/2/artist/?query=a', 'plain URL untouched')
check(redact('user@example.com wrote') == 'user@example.com wrote', 'an e-mail address untouched')
check(redact('404 for url: https://proxy.webshare.io/api/v2/proxy/list/download/abcTOKEN123/-/any/username/direct/-/')
      == '404 for url: https://proxy.webshare.io/api/v2/proxy/list/download/***/-/any/username/direct/-/', 'Webshare token in the URL path')

print("level")
os.environ['LOG_LEVEL'] = 'debug'
check(level_from_env() == logging.DEBUG, 'LOG_LEVEL=debug')
os.environ['LOG_LEVEL'] = 'nonsense'
check(level_from_env() == logging.INFO, 'unknown LOG_LEVEL: INFO')
os.environ.pop('LOG_LEVEL')
check(level_from_env() == logging.INFO, 'unset: INFO')

print("output")
out, err = io.StringIO(), io.StringIO()
real_out, real_err = sys.stdout, sys.stderr
sys.stdout, sys.stderr = out, err
try:
    os.environ['LOG_LEVEL'] = 'WARNING'
    setup_logging()
    log = logging.getLogger('demo')
    log.info('hidden at WARNING')
    log.warning('proxy http://u:pw@h:1 failed')
    try:
        raise RuntimeError('boom with ?api_key=zzz')
    except RuntimeError:
        log.error('failed', exc_info=True)
finally:
    sys.stdout, sys.stderr = real_out, real_err
    os.environ.pop('LOG_LEVEL', None)
text = err.getvalue()
check(out.getvalue() == '', 'nothing on stdout')
check('hidden at WARNING' not in text, 'LOG_LEVEL respected')
check(text.startswith('WARNING [test_logging_config]: proxy http://***@h:1 failed'), f'level first, credentials masked: {text.splitlines()[0]!r}')
check('api_key=***' in text and 'zzz' not in text, 'traceback masked too')
check('\x1b[' not in text, 'no colour codes off a terminal')

setup_logging(verbose=True)
check(logging.getLogger().level == logging.DEBUG, '--debug/--verbose wins')

print(f"\n{'FAILED: ' + str(len(failures)) if failures else 'All checks passed'}")
sys.exit(1 if failures else 0)

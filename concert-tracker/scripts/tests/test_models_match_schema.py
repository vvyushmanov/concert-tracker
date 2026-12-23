#!/usr/bin/env python3
"""
The SQLAlchemy models say what the migrated database has (#68).

Prisma owns the schema; `database/models.py` is a second description of it, and a wrong
one lets the Python side write what MariaDB then refuses, or delete what Prisma keeps.
Plain indexes aren't compared: they change no result.

    ~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_models_match_schema.py
"""
import os
import sys
import tempfile

import testenv

from sqlalchemy import Enum, MetaData, inspect, text  # noqa: E402

from config import ConfigManager  # noqa: E402
from database.models import Artist, Base, get_session  # noqa: E402

# In the database only: the web app's own columns. A new one belongs here or in the model.
NOT_IN_MODELS = {
    ('Country', 'active'),  # until the last step of #70 drops it
    ('User', 'lastLoadAt'), ('User', 'seenUntil'), ('User', 'notifiedUntil'),
    ('UserArtist', 'extraPlays'), ('UserArtist', 'extraPlays12'), ('UserArtist', 'viaSpotify'),  # Spotify's (#165, #179)
    ('UserConcert', 'interested'),  # until step 3 of #86 drops it
}
failures = []


def check(cond, msg):
    if not cond:
        failures.append(msg)
        print(f'  ❌ {msg}')


def kind(column_type):
    """A type as both sides name it: ('VARCHAR', 255), ('ENUM', ('NONE', …))."""
    if isinstance(column_type, Enum):
        return 'ENUM', tuple(column_type.enums)
    name = str(column_type).split('(')[0].split(' ')[0]
    name = {'TINYINT': 'BOOLEAN', 'DOUBLE': 'FLOAT', 'INT': 'INTEGER'}.get(name, name)
    return name, getattr(column_type, 'length', None)


def on_delete(options):
    """MariaDB's default is RESTRICT, and Prisma writes it out."""
    return {None: 'RESTRICT', 'NO ACTION': 'RESTRICT'}.get(options, options)


fx = testenv.Fixtures('schema')
engine = fx.engine
db = inspect(engine)

for table in Base.metadata.sorted_tables:
    name = table.name
    print(name)
    if name not in db.get_table_names():
        check(False, f'{name} is not in the database')
        continue
    there = {c['name']: c for c in db.get_columns(name)}
    for column in table.columns:
        real = there.pop(column.name, None)
        if real is None:
            check(False, f'{name}.{column.name} is not in the database')
            continue
        check(kind(column.type) == kind(real['type']),
              f"{name}.{column.name} is {kind(real['type'])}, the model says {kind(column.type)}")
        check(column.nullable == real['nullable'],
              f"{name}.{column.name} nullable={real['nullable']}, the model says {column.nullable}")
    for extra, real in there.items():
        check((name, extra) in NOT_IN_MODELS, f'{name}.{extra} is not in the model')
        check(real['nullable'] or real['default'] is not None,
              f'{name}.{extra} is not in the model and has no default: every insert from Python fails')

    unique = {tuple(i['column_names']) for i in db.get_indexes(name) if i['unique']}
    ours = {(c.name,) for c in table.columns if c.unique}
    ours |= {tuple(c.name for c in u.columns) for u in table.constraints if u.__visit_name__ == 'unique_constraint'}
    check(unique == ours, f'{name}: unique {sorted(unique)}, the model says {sorted(ours)}')

    keys = {(tuple(k['constrained_columns']), k['referred_table'], on_delete(k['options'].get('ondelete')))
            for k in db.get_foreign_keys(name)}
    ours = {(tuple(c.name for c in k.columns), k.referred_table.name, on_delete(k.ondelete))
            for k in table.foreign_key_constraints}
    check(keys == ours, f'{name}: foreign keys {sorted(keys)}, the model says {sorted(ours)}')

# Prisma offers to drop a column its schema no longer lists in whatever migration comes next,
# while the release before still selects it.
for table, column in sorted(NOT_IN_MODELS):
    check(column in {c['name'] for c in db.get_columns(table)},
          f'{table}.{column} is gone: if its issue says it is time to drop it, take it out of NOT_IN_MODELS too')

# "Düsseldorf" and "Dusseldorf" are two spellings with a mapping each (a hand-written migration;
# Prisma can't say it, so a rebuilt table would lose it). Every other text compares without accents.
with engine.connect() as connection:
    collation = connection.execute(text(
        "SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() "
        "AND TABLE_NAME = 'CityMapping' AND COLUMN_NAME = 'originalCity'")).scalar()
check(collation == 'utf8mb4_bin', f'CityMapping.originalCity compares as {collation}, not utf8mb4_bin')

# session.delete(row) must do what DELETE does: take along what the foreign key takes along.
for mapper in Base.registry.mappers:
    for rel in mapper.relationships:
        if rel.direction.name != 'ONETOMANY':
            continue
        fk = next(iter(rel.remote_side)).foreign_keys
        cascades = any(on_delete(k.ondelete) == 'CASCADE' for k in fk)
        check(rel.cascade.delete == cascades,
              f"{mapper.class_.__name__}.{rel.key}: the ORM {'deletes' if rel.cascade.delete else 'keeps'} the rows, "
              f"the database {'deletes' if cascades else 'refuses while there are any'}")

# On an empty MariaDB the scripts create nothing: the migrations would refuse it afterwards.
created = []
real_create_all = MetaData.create_all
MetaData.create_all = lambda self, bind, **_: created.append(bind.dialect.name)
get_session().close()
ConfigManager()
check(created == [], f'get_session() and ConfigManager() create tables in {created}')
MetaData.create_all = real_create_all
with tempfile.TemporaryDirectory() as folder:
    scratch = get_session(os.path.join(folder, 'scratch.db'))
    check(scratch.query(Artist).count() == 0, 'a scratch SQLite file gets its tables')
    scratch.close()

print(f"\n{'FAILED: ' + str(len(failures)) if failures else 'ALL PASSED'}")
sys.exit(1 if failures else 0)

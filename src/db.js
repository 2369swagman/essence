import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password TEXT NOT NULL,
  pen_name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  is_admin INTEGER NOT NULL DEFAULT 0,
  suspended INTEGER NOT NULL DEFAULT 0,
  adult_confirmed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS prompts (id INTEGER PRIMARY KEY, text TEXT NOT NULL, last_used TEXT);
CREATE TABLE IF NOT EXISTS weeks (week TEXT PRIMARY KEY, prompt TEXT NOT NULL); -- week = its Sunday
CREATE TABLE IF NOT EXISTS pals (            -- one exchange between two people; a < b
  id INTEGER PRIMARY KEY,
  a INTEGER NOT NULL REFERENCES users(id),
  b INTEGER NOT NULL REFERENCES users(id),
  opened_day TEXT NOT NULL,
  connected INTEGER NOT NULL DEFAULT 0,      -- both chose to stay in touch after the week
  closed INTEGER NOT NULL DEFAULT 0,
  CHECK (a < b)
);
CREATE TABLE IF NOT EXISTS letters (
  id INTEGER PRIMARY KEY,
  author INTEGER NOT NULL REFERENCES users(id),
  pal_id INTEGER REFERENCES pals(id),        -- empty until a first letter is paired
  round INTEGER,                             -- 1 to 4 in the weekly exchange; empty once connected
  week TEXT,                                 -- first letters only: which week's prompt
  prompt TEXT,
  body TEXT NOT NULL,
  day TEXT NOT NULL,                         -- when it was written
  arrives TEXT NOT NULL,                     -- the earliest morning it can be delivered
  -- waiting: goes in a coming mail. held: needs review. declined: reviewed, not sent.
  -- returned: could not be delivered because the exchange closed.
  status TEXT NOT NULL CHECK (status IN ('waiting','held','delivered','declined','returned')),
  held_for TEXT,
  host_note TEXT,
  delivered_day TEXT,
  is_read INTEGER NOT NULL DEFAULT 0
);
-- A declined letter doesn't use up the person's turn.
CREATE UNIQUE INDEX IF NOT EXISTS one_first ON letters(author, week) WHERE week IS NOT NULL AND status != 'declined';
CREATE UNIQUE INDEX IF NOT EXISTS one_per_round ON letters(author, pal_id, round) WHERE round IS NOT NULL AND status != 'declined';
CREATE UNIQUE INDEX IF NOT EXISTS one_per_day ON letters(author, pal_id, day) WHERE round IS NULL AND status != 'declined';
CREATE TABLE IF NOT EXISTS stays (           -- "I'd like to stay connected"
  pal_id INTEGER NOT NULL REFERENCES pals(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY (pal_id, user_id)
);
CREATE TABLE IF NOT EXISTS reveals (
  pal_id INTEGER NOT NULL REFERENCES pals(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  text TEXT NOT NULL,
  PRIMARY KEY (pal_id, user_id)
);
CREATE TABLE IF NOT EXISTS blocks (
  blocker INTEGER NOT NULL REFERENCES users(id),
  blocked INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY (blocker, blocked)
);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY,
  letter_id INTEGER NOT NULL REFERENCES letters(id),
  reporter INTEGER NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL,
  note TEXT NOT NULL,
  day TEXT NOT NULL,
  outcome TEXT,
  UNIQUE (letter_id, reporter)
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const raw = new DatabaseSync(path);
  raw.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  raw.exec(SCHEMA);
  return {
    get: (sql, ...p) => raw.prepare(sql).get(...p),
    all: (sql, ...p) => raw.prepare(sql).all(...p),
    run: (sql, ...p) => raw.prepare(sql).run(...p),
    tx(fn) {
      raw.exec('BEGIN IMMEDIATE');
      try { const r = fn(); raw.exec('COMMIT'); return r; }
      catch (e) { raw.exec('ROLLBACK'); throw e; }
    },
    close: () => raw.close(),
  };
}

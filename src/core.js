// The rules of the app: accounts, letters, the morning mail, reveals, blocks, reports.
//
// The week, for one pair:   write        arrives
//   letter 1 (the prompt)   Sunday       Monday
//   letter 2                Mon-Tue      Wednesday
//   letter 3                Wed-Thu      Friday
//   letter 4                Fri-Sat      Sunday
// Nothing is tied to weekday names. A round opens the morning both letters of the previous
// round have arrived; it's due the next day and arrives the day after. A late letter goes in the
// next morning's mail, so a late pair simply runs a little behind.
import { randomBytes, randomInt, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { countWords, crisisMatch, contactMatch } from './safety.js';

/** A problem worth showing to the person, in words meant for them. */
export class Oops extends Error {}

export const REPORT_REASONS = {
  worried: "I'm worried about this person's safety",
  harassment: 'Cruel, threatening or harassing',
  sexual: 'Unwanted sexual content',
  hate: 'Hateful',
  minor: 'This person may be under 18',
  spam: 'Spam, selling or asking for money',
  other: 'Something else',
};

const hashToken = (t) => createHash('sha256').update(t).digest('hex');
export function hashPassword(pw) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(pw, salt, 64).toString('hex')}`;
}
function passwordMatches(pw, stored) {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(scryptSync(pw, Buffer.from(salt, 'hex'), 64), Buffer.from(hash, 'hex'));
}
const DUMMY = hashPassword('nobody');

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

export function addDays(day, n) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
}
/** The Sunday that starts this day's week. */
export const weekOf = (day) => addDays(day, -new Date(`${day}T00:00:00Z`).getUTCDay());
const later = (x, y) => (x > y ? x : y);

export function createCore(db, settings, realNow = Date.now) {
  // ---- time ----
  const meta = (k) => db.get('SELECT value FROM meta WHERE key = ?', k)?.value;
  const setMeta = (k, v) => db.run('INSERT INTO meta VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, String(v));
  const now = () => realNow() + (settings.practiceMode ? Number(meta('practice_offset') || 0) : 0);
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: settings.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  });
  function clock(ms = now()) {
    const p = Object.fromEntries(fmt.formatToParts(ms).map((x) => [x.type, x.value]));
    return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
  }
  const today = () => clock().day;

  // ---- accounts ----
  function signUp({ email, password, penName, birthDate }) {
    email = (email || '').trim(); penName = (penName || '').trim().replace(/\s+/g, ' ');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw new Oops('Please enter a valid email address.');
    if ((password || '').length < 10 || password.length > 200) throw new Oops('Please use a password of at least 10 characters.');
    const born = /^(\d{4})-(\d\d)-(\d\d)$/.exec(birthDate || '');
    const t = today();
    if (!born || birthDate < '1900-01-01' || birthDate > t) throw new Oops('Please enter your date of birth.');
    // Comparing "YYYY-MM-DD" text works like comparing dates.
    if (`${Number(born[1]) + 18}-${born[2]}-${born[3]}` > t) throw new Oops('Sorry, you need to be 18 or older to join.');
    if (!/^[\p{L}\p{N}][\p{L}\p{N} .'-]{1,22}[\p{L}\p{N}.]$/u.test(penName))
      throw new Oops('Pen names are 3 to 24 letters, numbers or spaces.');
    if (/\d{5,}/.test(penName) || contactMatch(penName)) throw new Oops("Please don't put contact details in your pen name.");
    const squashed = penName.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    if (/admin|moderator|alxx/.test(squashed)) throw new Oops('That pen name is reserved. Please pick another.');
    if (db.get('SELECT 1 FROM users WHERE pen_name = ?', penName)) throw new Oops('Someone already has that pen name. Please pick another.');
    if (db.get('SELECT 1 FROM users WHERE email = ?', email)) throw new Oops('There is already an account with that email. Try signing in.');
    // The date of birth itself is not kept, only that the person passed the check.
    return Number(db.run('INSERT INTO users (email, password, pen_name, adult_confirmed_at) VALUES (?, ?, ?, ?)',
      email, hashPassword(password), penName, t).lastInsertRowid);
  }
  function logIn(email, password) {
    const u = db.get('SELECT * FROM users WHERE email = ?', (email || '').trim());
    const ok = passwordMatches((password || '').slice(0, 200), u?.password || DUMMY);
    if (!u || !ok) throw new Oops("That email and password don't match.");
    return u.id;
  }
  function startSession(userId) {
    if (db.get('SELECT suspended FROM users WHERE id = ?', userId)?.suspended)
      throw new Oops(`This account has been paused by ${settings.hostName}.`);
    const token = randomBytes(32).toString('base64url');
    db.run('DELETE FROM sessions WHERE expires < ?', realNow());
    db.run('INSERT INTO sessions VALUES (?, ?, ?)', hashToken(token), userId, realNow() + 30 * 864e5);
    return token;
  }
  const userForToken = (token) => token && db.get(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires > ? AND u.suspended = 0`, hashToken(token), realNow());
  const endSession = (token) => db.run('DELETE FROM sessions WHERE token_hash = ?', hashToken(token || ''));

  // ---- prompts ----
  function thisWeeksPrompt() {
    const week = weekOf(today());
    const known = db.get('SELECT prompt FROM weeks WHERE week = ?', week);
    if (known) return known.prompt;
    // Unused prompts first, then whichever was used longest ago.
    const p = db.get('SELECT * FROM prompts ORDER BY last_used IS NOT NULL, last_used, id LIMIT 1');
    if (!p) return "What's something you are struggling with right now?";
    db.tx(() => {
      db.run('INSERT INTO weeks VALUES (?, ?)', week, p.text);
      db.run('UPDATE prompts SET last_used = ? WHERE id = ?', week, p.id);
    });
    return p.text;
  }
  function addPrompt(text) {
    text = (text || '').trim();
    if (!text || text.length > 300) throw new Oops('A prompt needs to be between 1 and 300 characters.');
    db.run('INSERT INTO prompts (text) VALUES (?)', text);
  }

  // ---- pen pals ----
  /** The exchange as seen by one of its two people, or null for anyone else. */
  function palFor(palId, userId) {
    const p = db.get('SELECT * FROM pals WHERE id = ? AND (a = ? OR b = ?)', palId, userId, userId);
    if (!p) return null;
    const otherId = p.a === userId ? p.b : p.a;
    const letters = db.all("SELECT author, round, day, status, delivered_day, is_read FROM letters WHERE pal_id = ? AND status != 'declined'", palId);
    const arrived = letters.filter((l) => l.status === 'delivered');
    const n = (id) => arrived.filter((l) => l.author === id).length;

    // Which round are they on, and when did it open?
    let round = 1, opened = p.opened_day;
    while (round <= settings.lettersPerWeek) {
      const both = arrived.filter((l) => l.round === round);
      if (both.length < 2) break;
      opened = later(both[0].delivered_day, both[1].delivered_day);
      round++;
    }
    const finished = round > settings.lettersPerWeek;
    const myTurn = !p.closed && (p.connected
      ? !letters.some((l) => l.author === userId && l.round === null && l.day === today())
      : !finished && !letters.some((l) => l.author === userId && l.round === round));

    const reveals = db.all('SELECT * FROM reveals WHERE pal_id = ?', palId);
    const mine = reveals.find((r) => r.user_id === userId)?.text;
    const theirs = reveals.find((r) => r.user_id === otherId)?.text;
    const revealed = !!(mine && theirs);
    return {
      ...p, otherId, round, finished, myTurn,
      due: p.connected || finished ? null : addDays(opened, 1),
      otherName: db.get('SELECT pen_name FROM users WHERE id = ?', otherId).pen_name,
      unread: arrived.filter((l) => l.author === otherId && !l.is_read).length,
      canReveal: Math.min(n(userId), n(otherId)) >= settings.lettersBeforeReveal,
      myReveal: mine, revealed,
      theirReveal: revealed ? theirs : undefined, // never handed over early, not even as a hint
      iStay: !!db.get('SELECT 1 FROM stays WHERE pal_id = ? AND user_id = ?', palId, userId),
    };
  }
  const palsOf = (userId) => db.all('SELECT id FROM pals WHERE a = ? OR b = ? ORDER BY id DESC', userId, userId)
    .map((p) => palFor(p.id, userId));
  /** Delivered letters both ways, plus this person's own that are still on the way. */
  const lettersIn = (palId, userId) => db.all(
    `SELECT l.*, u.pen_name AS author_name FROM letters l JOIN users u ON u.id = l.author
     WHERE l.pal_id = ? AND (l.status = 'delivered' OR l.author = ?)
     ORDER BY coalesce(l.delivered_day, '9999'), l.id`, palId, userId);
  const markRead = (palId, userId) =>
    db.run("UPDATE letters SET is_read = 1 WHERE pal_id = ? AND author != ? AND status = 'delivered'", palId, userId);

  // ---- writing ----
  /** A first letter (no palId) or a letter to a pen pal. */
  function writeLetter(userId, body, palId = null) {
    body = (body || '').replace(/\r\n/g, '\n').trim();
    const day = today();
    const crisis = crisisMatch(body);
    let pal = null, round = 1, arrives = addDays(day, 1);
    if (palId) {
      pal = palFor(palId, userId);
      if (!pal) throw new Oops("We couldn't find that pen pal.");
    }
    // Crisis language comes before every other rule, so nobody in trouble meets
    // "too long" or "not your turn" instead of help.
    const refuse = (message) => { if (crisis) return { held: true, saved: false }; throw new Oops(message); };
    if (pal?.closed) return refuse('This exchange has closed.');
    if (pal && !pal.myTurn) return refuse(pal.connected
      ? "You've already written to them today. You can write again tomorrow."
      : "It isn't your turn yet. You can write once their next letter arrives.");
    if (!body) throw new Oops('Your letter is empty.');
    if (!crisis) {
      const words = countWords(body);
      if (words > settings.maxWords) throw new Oops(`Your letter is ${words} words. The limit is ${settings.maxWords}.`);
      if (body.length > settings.maxWords * 12) throw new Oops('Your letter is too long.');
      const contact = !pal?.revealed && contactMatch(body);
      if (contact) throw new Oops(`Your letter seems to include ${contact}. Please take it out: contact details stay private until you both choose to share them.`);
    }
    if (pal) {
      round = pal.connected ? null : pal.round;
      if (pal.due) arrives = later(arrives, addDays(pal.due, 1));
    }
    if (!pal && firstLetter(userId)) return refuse("You've already answered this week's prompt.");
    db.run('INSERT INTO letters (author, pal_id, round, week, prompt, body, day, arrives, status, held_for) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      userId, palId, round, pal ? null : weekOf(day), pal ? null : thisWeeksPrompt(), body, day, arrives, crisis ? 'held' : 'waiting', crisis);
    return { held: !!crisis, saved: true };
  }
  /** This week's answer to the prompt, if there is one (a declined letter can be rewritten). */
  const firstLetter = (userId) => db.get(
    "SELECT * FROM letters WHERE author = ? AND week = ? AND status != 'declined'", userId, weekOf(today()));
  /** The writer's own letters that haven't reached anyone. */
  const outbox = (userId) => db.all(
    `SELECT l.*, u.pen_name AS to_name FROM letters l
     LEFT JOIN pals p ON p.id = l.pal_id
     LEFT JOIN users u ON u.id = CASE WHEN p.a = l.author THEN p.b WHEN p.b = l.author THEN p.a END
     WHERE l.author = ? AND (l.status IN ('waiting','held') OR (l.status = 'declined' AND l.day >= ?))
     ORDER BY l.id DESC`, userId, addDays(today(), -14));

  // ---- the morning mail ----
  function choosePairs(letters) {
    const key = (x, y) => (x < y ? `${x}-${y}` : `${y}-${x}`);
    const never = new Set(db.all('SELECT blocker, blocked FROM blocks').map((b) => key(b.blocker, b.blocked)));
    const met = new Set();
    for (const p of db.all(`SELECT a, b, closed, connected,
        (SELECT count(*) FROM letters l WHERE l.pal_id = pals.id AND l.round = ? AND l.status = 'delivered') AS last_round
        FROM pals`, settings.lettersPerWeek)) {
      const busy = !p.closed && (p.connected || p.last_round < 2); // already writing to each other
      (busy ? never : met).add(key(p.a, p.b));
    }
    // Try many random arrangements. Keep the one that delivers most letters, then leaves out
    // the fewest already-delayed letters, then introduces the most strangers.
    const newest = letters.reduce((m, l) => (l.day > m ? l.day : m), '');
    let best = { pairs: [], score: [-1, 0, 0] };
    const tries = letters.length > 500 ? 5 : 200;
    for (let t = 0; t < tries; t++) {
      const left = shuffle(letters), pairs = [], used = new Set();
      while (left.length > 1) {
        const one = left.pop();
        const ok = (l) => l.author !== one.author && !never.has(key(l.author, one.author)) && !used.has(key(l.author, one.author));
        let i = left.findIndex((l) => ok(l) && !met.has(key(l.author, one.author)));
        if (i < 0) i = left.findIndex(ok);
        if (i < 0) continue;
        const two = left.splice(i, 1)[0];
        used.add(key(one.author, two.author));
        pairs.push([one, two]);
      }
      const score = [pairs.length,
        pairs.flat().filter((l) => l.day < newest).length,
        pairs.filter(([x, y]) => !met.has(key(x.author, y.author))).length];
      const i = score.findIndex((s, n) => s !== best.score[n]);
      if (i >= 0 && score[i] > best.score[i]) best = { pairs, score };
    }
    return best.pairs;
  }
  /** Delivers everything due this morning. Safe to run twice. */
  function runMail() {
    return db.tx(() => {
      const day = today();
      db.run("UPDATE letters SET status = 'returned' WHERE status = 'waiting' AND pal_id IN (SELECT id FROM pals WHERE closed = 1)");
      const replies = db.run(
        "UPDATE letters SET status = 'delivered', delivered_day = ?1 WHERE status = 'waiting' AND pal_id IS NOT NULL AND arrives <= ?1", day).changes;
      const pairs = choosePairs(db.all(
        `SELECT l.id, l.author, l.day FROM letters l JOIN users u ON u.id = l.author
         WHERE l.pal_id IS NULL AND l.status = 'waiting' AND l.arrives <= ? AND u.suspended = 0`, day));
      for (const [x, y] of pairs) {
        const [a, b] = [x.author, y.author].sort((m, n) => m - n);
        const palId = db.run('INSERT INTO pals (a, b, opened_day) VALUES (?, ?, ?)', a, b, day).lastInsertRowid;
        for (const l of [x, y])
          db.run("UPDATE letters SET status = 'delivered', delivered_day = ?, pal_id = ? WHERE id = ?", day, palId, l.id);
      }
      // Quietly end exchanges that stalled, unless a letter is still on its way.
      db.run(`UPDATE pals SET closed = 1 WHERE closed = 0 AND connected = 0 AND opened_day <= ?
          AND (SELECT count(*) FROM letters l WHERE l.pal_id = pals.id AND l.round = ? AND l.status = 'delivered') < 2
          AND NOT EXISTS (SELECT 1 FROM letters l WHERE l.pal_id = pals.id AND l.status IN ('waiting','held'))`,
        addDays(day, -settings.giveUpAfterDays), settings.lettersPerWeek);
      setMeta('last_mail', day);
      return { pairs: pairs.length, replies: Number(replies) };
    });
  }
  /** Called every minute; also catches up if the app was off at mail time. */
  function runMailIfDue() {
    const { day, hour } = clock();
    if (hour >= settings.mailHour && meta('last_mail') !== day) return runMail();
    return null;
  }
  function jumpToTomorrow() {
    if (!settings.practiceMode) throw new Oops('Only available in practice mode.');
    const start = today();
    let ms = now();
    do ms += 36e5; while (clock(ms).day === start || clock(ms).hour < settings.mailHour);
    setMeta('practice_offset', ms - realNow());
    return runMailIfDue();
  }

  // ---- reveal, block, report ----
  function offerReveal(userId, palId, text) {
    const pal = palFor(palId, userId);
    if (!pal || pal.closed) throw new Oops('This exchange has closed.');
    if (!pal.canReveal) throw new Oops(`You can share this after ${settings.lettersBeforeReveal} letters each.`);
    if (pal.revealed) throw new Oops("You've already shared with each other.");
    text = (text || '').trim();
    if (!text || text.length > 200) throw new Oops('Please write between 1 and 200 characters.');
    if (crisisMatch(text)) throw new Oops('Please use this box only for a name or social account. If you are struggling, you can call or text 988 any time.');
    db.run('INSERT INTO reveals VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET text = excluded.text', palId, userId, text);
  }
  function withdrawReveal(userId, palId) {
    const pal = palFor(palId, userId);
    if (pal && !pal.revealed) db.run('DELETE FROM reveals WHERE pal_id = ? AND user_id = ?', palId, userId);
  }
  /** Both must say yes. Until then, neither is told what the other chose. */
  function setStay(userId, palId, yes) {
    const pal = palFor(palId, userId);
    if (!pal || pal.closed) throw new Oops('This exchange has closed.');
    if (!pal.finished) throw new Oops('You can choose this once your last letters have arrived.');
    if (pal.connected) return;
    db.tx(() => {
      if (yes) db.run('INSERT OR IGNORE INTO stays VALUES (?, ?)', palId, userId);
      else db.run('DELETE FROM stays WHERE pal_id = ? AND user_id = ?', palId, userId);
      if (db.get('SELECT count(*) n FROM stays WHERE pal_id = ?', palId).n === 2)
        db.run('UPDATE pals SET connected = 1 WHERE id = ?', palId);
    });
  }
  function closePal(palId) {
    db.run('UPDATE pals SET closed = 1 WHERE id = ?', palId);
    db.run("UPDATE letters SET status = 'returned' WHERE pal_id = ? AND status = 'waiting'", palId);
  }
  function block(userId, palId) {
    const pal = palFor(palId, userId);
    if (!pal) throw new Oops("We couldn't find that pen pal.");
    db.tx(() => {
      db.run('INSERT OR IGNORE INTO blocks VALUES (?, ?)', userId, pal.otherId);
      // They may have been paired in more than one week.
      for (const p of db.all('SELECT id FROM pals WHERE a = ? AND b = ?', pal.a, pal.b)) closePal(p.id);
    });
  }
  /** A delivered letter this person received (not one they wrote). */
  const receivedLetter = (letterId, userId) => db.get(
    `SELECT l.*, u.pen_name AS author_name FROM letters l JOIN pals p ON p.id = l.pal_id JOIN users u ON u.id = l.author
     WHERE l.id = ?1 AND l.status = 'delivered' AND l.author != ?2 AND (p.a = ?2 OR p.b = ?2)`, letterId, userId);
  function report(userId, letterId, reason, note) {
    if (!receivedLetter(letterId, userId)) throw new Oops("We couldn't find that letter.");
    if (!Object.hasOwn(REPORT_REASONS, reason || '')) throw new Oops('Please choose a reason.');
    db.run('INSERT OR IGNORE INTO reports (letter_id, reporter, reason, note, day) VALUES (?, ?, ?, ?, ?)',
      letterId, userId, reason, (note || '').trim().slice(0, 1000), today());
  }

  // ---- the host's desk ----
  const heldLetters = () => db.all(
    `SELECT l.*, u.pen_name AS author_name FROM letters l JOIN users u ON u.id = l.author WHERE l.status = 'held' ORDER BY l.id`);
  function reviewHeld(letterId, send, note) {
    const r = db.run("UPDATE letters SET status = ?, host_note = ? WHERE id = ? AND status = 'held'",
      send ? 'waiting' : 'declined', (note || '').trim().slice(0, 1000) || null, letterId);
    if (!r.changes) throw new Oops('That letter has already been reviewed.');
  }
  const openReports = () => db.all(
    `SELECT r.*, l.body, l.author, w.pen_name AS author_name, w.suspended, s.pen_name AS reporter_name,
       (SELECT count(*) FROM reports r2 JOIN letters l2 ON l2.id = r2.letter_id WHERE l2.author = l.author) AS total
     FROM reports r JOIN letters l ON l.id = r.letter_id JOIN users w ON w.id = l.author JOIN users s ON s.id = r.reporter
     WHERE r.outcome IS NULL ORDER BY r.reason != 'worried', r.id`);
  function closeReport(reportId, suspend) {
    const r = db.get('SELECT r.*, l.author FROM reports r JOIN letters l ON l.id = r.letter_id WHERE r.id = ? AND r.outcome IS NULL', reportId);
    if (!r) throw new Oops('That report has already been handled.');
    if (suspend) setSuspended(r.author, true);
    db.run('UPDATE reports SET outcome = ? WHERE id = ?', suspend ? 'paused' : 'no action', reportId);
  }
  function setSuspended(userId, on) {
    const u = db.get('SELECT * FROM users WHERE id = ?', userId);
    if (!u) throw new Oops("We couldn't find that person.");
    if (u.is_admin) throw new Oops("You can't pause a host account.");
    db.tx(() => {
      db.run('UPDATE users SET suspended = ? WHERE id = ?', on ? 1 : 0, userId);
      if (!on) return;
      db.run('DELETE FROM sessions WHERE user_id = ?', userId);
      for (const p of db.all('SELECT id FROM pals WHERE a = ? OR b = ?', userId, userId)) closePal(p.id);
    });
  }

  return {
    today, now, clock, setMeta, signUp, logIn, startSession, userForToken, endSession, thisWeeksPrompt, addPrompt,
    palFor, palsOf, lettersIn, markRead, writeLetter, firstLetter, outbox, runMail, runMailIfDue, jumpToTomorrow,
    offerReveal, withdrawReveal, setStay, block, receivedLetter, report, heldLetters, reviewHeld, openReports, closeReport, setSuspended,
    prompts: () => db.all('SELECT * FROM prompts ORDER BY last_used IS NOT NULL, last_used, id'),
    removePrompt: (id) => db.run('DELETE FROM prompts WHERE id = ?', id),
    people: () => db.all('SELECT id, pen_name, suspended, is_admin FROM users ORDER BY id'),
    deskCount: () => db.get("SELECT (SELECT count(*) FROM letters WHERE status = 'held') + (SELECT count(*) FROM reports WHERE outcome IS NULL) AS n").n,
  };
}

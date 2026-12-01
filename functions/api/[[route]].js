// Server für die Mannschaftsseite (Cloudflare Pages Functions + D1-Datenbank "DB").
// Die PIN wird nie an die Seite zurückgegeben. Gespeichert wird nur ein gesalzener Hash.

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const out = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: JSON_HEADERS });
const fail = (error, message, status = 400) => out({ ok: false, error, message }, status);

// ---- Automatische Termine von mytischtennis.de (Kalender-Export) ----
const SCHEDULE_TEAMS = [
  { key: 't1', id: 3092318, club: 'TV Mettlach 1885' },
  { key: 't2', id: 3092343, club: 'TV Mettlach 1885 II' },
];
const FRESH_MS = 3 * 60 * 60 * 1000;   // Termine höchstens alle 3 Stunden neu holen
const RETRY_MS = 15 * 60 * 1000;       // nach einem Fehler frühestens nach 15 Minuten wieder versuchen

export function parseIcs(raw) {
  const text = raw.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '');
  const clubM = text.match(/^NAME:Termine von (.+)$/m);
  if (!clubM) throw new Error('Kein Mannschaftsname im Kalender');
  const club = clubM[1].trim();
  const unesc = (s) => s.replace(/\\,/g, ',').replace(/\\n/g, ' ').replace(/\\;/g, ';').trim();
  const iso = (s) => s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8) + 'T' + s.slice(9, 11) + ':' + s.slice(11, 13);
  const games = [];
  let league = '';
  for (const m of text.matchAll(/BEGIN:VEVENT\n([\s\S]*?)\nEND:VEVENT/g)) {
    const f = {};
    for (const line of m[1].split('\n')) {
      const i = line.indexOf(':');
      if (i > 0) f[line.slice(0, i).split(';')[0]] = line.slice(i + 1);
    }
    if (!f.SUMMARY || !f.UID || !f.DTSTART || !f.DTEND) continue;
    let summ = unesc(f.SUMMARY).replace(/\s+/g, ' ');
    const lg = summ.match(/\(([^)]*)\)\s*$/);
    if (lg && !league) league = lg[1];
    summ = summ.replace(/\s*\([^)]*\)\s*$/, '');
    const parts = summ.split(' vs ').map((x) => x.trim());
    if (parts.length !== 2) continue;
    const home = parts[0] === club;
    let loc = unesc(f.LOCATION || '').replace(/\s+/g, ' ');
    const unclear = loc.includes('? unbekannt ?');
    loc = loc.replace(', ? unbekannt ?', '').replace(', Deutschland', '').replace(' , ', ', ').trim();
    games.push({ id: f.UID, start: iso(f.DTSTART), end: iso(f.DTEND), home, opp: home ? parts[1] : parts[0], hall: loc, unclear, round: unesc(f.DESCRIPTION || '') });
  }
  games.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  return { club, league, games };
}

async function syncTeam(env, t) {
  const now = Date.now();
  const row = await env.DB.prepare('SELECT val, at, ok_at, err FROM sync WHERE k = ?').bind(t.key).first();
  const fresh = row && ((row.ok_at && now - row.ok_at < FRESH_MS && !row.err) || (row.err && now - row.at < RETRY_MS));
  if (!fresh) {
    let val = row ? row.val : null, okAt = row ? row.ok_at : null, err = null;
    try {
      const res = await fetch('https://www.mytischtennis.de/community/exportICSCalendar?teamIds=' + t.id, {
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; TVMettlachSeite/1.0)', accept: 'text/calendar, text/plain, */*' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error('mytischtennis.de antwortet mit Fehler ' + res.status);
      const parsed = parseIcs(await res.text());
      if (parsed.club !== t.club) throw new Error('Falscher Kalender: "' + parsed.club + '" statt "' + t.club + '"');
      if (!parsed.games.length) throw new Error('Der Kalender enthält keine Spiele');
      val = JSON.stringify(parsed); okAt = now;
    } catch (e) { err = String(e && e.message ? e.message : e).slice(0, 200); }
    await env.DB.prepare('INSERT OR REPLACE INTO sync (k, val, at, ok_at, err) VALUES (?, ?, ?, ?, ?)').bind(t.key, val, now, okAt, err).run();
    return { t, val, okAt, err };
  }
  return { t, val: row.val, okAt: row.ok_at, err: row.err };
}

async function readSchedule(env) {
  const out = [];
  for (const t of SCHEDULE_TEAMS) {
    const r = await syncTeam(env, t);
    const p = r.val ? JSON.parse(r.val) : null;
    out.push({ key: t.key, club: p ? p.club : t.club, league: p ? p.league : '', games: p ? p.games : [], okAt: r.okAt, error: r.err });
  }
  return { ok: true, teams: out };
}

// ---- Ergebnisse, Tabellen und Bilanz (vom Admin hochgeladen) ----
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const int = (v) => (Number.isFinite(v) ? Math.max(-9999, Math.min(9999, Math.trunc(v))) : 0);
const pair = (v) => (typeof v === 'string' && /^\d{1,4}:\d{1,4}$/.test(v) ? v : '');
function cleanLeague(d) {
  if (!d || typeof d !== 'object' || !Array.isArray(d.table) || !Array.isArray(d.rows)) return null;
  if (d.table.length < 2 || d.table.length > 24 || d.rows.length > 400) return null;
  const table = d.table.map((r) => ({ rank: int(r.rank), name: str(r.name, 60), played: int(r.played), w: int(r.w), d: int(r.d), l: int(r.l), goals: pair(r.goals), diff: int(r.diff), pts: pair(r.pts) }));
  if (table.some((r) => !r.name || !r.goals || !r.pts)) return null;
  const rows = d.rows.map((r) => ({ date: str(r.date, 10), time: str(r.time, 5), home: str(r.home, 60), guest: str(r.guest, 60),
    res: Array.isArray(r.res) && r.res.length === 2 ? [int(r.res[0]), int(r.res[1])] : null, na: r.na === true }));
  if (rows.some((r) => !r.home || !r.guest)) return null;
  return { title: str(d.title, 80), asOf: str(d.asOf, 20), table, rows };
}
function cleanBilanz(d) {
  if (!d || typeof d !== 'object' || !Array.isArray(d.einzel) || !Array.isArray(d.doppel) || !d.tot) return null;
  if (d.einzel.length > 40 || d.doppel.length > 80) return null;
  const einzel = d.einzel.map((r) => ({ rank: str(r.rank, 8), name: str(r.name, 60), n: int(r.n), pos: Array.isArray(r.pos) ? r.pos.slice(0, 6).map((x) => pair(x)) : [], sum: pair(r.sum) }));
  while (einzel.some((r) => r.pos.length < 6)) einzel.forEach((r) => { while (r.pos.length < 6) r.pos.push(''); });
  const doppel = d.doppel.map((r) => ({ pair: str(r.pair, 120), n: int(r.n), sum: pair(r.sum) }));
  const t = d.tot, tot = { einzel: pair(t.einzel), doppel: pair(t.doppel), gesamt: pair(t.gesamt) };
  if (pair(t.kampflosE)) tot.kampflosE = t.kampflosE;
  if (pair(t.kampflosD)) tot.kampflosD = t.kampflosD;
  if (!tot.einzel || !tot.doppel || !tot.gesamt || einzel.some((r) => !r.name) || doppel.some((r) => !r.pair)) return null;
  return { einzel, doppel, tot, asOf: str(d.asOf, 20) };
}
async function readLeague(env) {
  const { results } = await env.DB.prepare("SELECT k, val, at FROM sync WHERE k IN ('league0','league1','bilanz0','bilanz1')").all();
  const m = {}; results.forEach((r) => { try { m[r.k] = { data: JSON.parse(r.val), at: r.at }; } catch (e) { /* ignorieren */ } });
  return { ok: true, teams: [0, 1].map((i) => ({ league: m['league' + i] ? m['league' + i].data : null, leagueAt: m['league' + i] ? m['league' + i].at : null,
    bilanz: m['bilanz' + i] ? m['bilanz' + i].data : null, bilanzAt: m['bilanz' + i] ? m['bilanz' + i].at : null })) };
}

const EVENT_KINDS = ['weihnacht', 'feier', 'stammtisch', 'sitzung', 'training', 'turnier', 'arbeit', 'sonst'];
const ISO_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d$/;
function cleanEvent(b) {
  const title = typeof b.title === 'string' ? b.title.trim().replace(/\s+/g, ' ') : '';
  if (!title || title.length > 60) return { err: 'Bitte einen Titel eintragen (höchstens 60 Zeichen).' };
  if (!EVENT_KINDS.includes(b.kind)) return { err: 'Bitte eine Art wählen.' };
  if (typeof b.start !== 'string' || !ISO_RE.test(b.start) || isNaN(Date.parse(b.start + ':00Z'))) return { err: 'Bitte Datum und Uhrzeit eintragen.' };
  let end = '';
  if (b.end) {
    if (typeof b.end !== 'string' || !ISO_RE.test(b.end) || isNaN(Date.parse(b.end + ':00Z'))) return { err: 'Das Ende ist ungültig.' };
    if (b.end <= b.start) return { err: 'Das Ende muss nach dem Beginn liegen.' };
    end = b.end;
  }
  const place = typeof b.place === 'string' ? b.place.trim().slice(0, 100) : '';
  const descr = typeof b.descr === 'string' ? b.descr.trim().slice(0, 400) : '';
  if (!['all', '0', '1'].includes(b.aud)) return { err: 'Bitte wählen, für wen der Termin ist.' };
  return { title, kind: b.kind, start: b.start, end, place, descr, aud: b.aud };
}

const MAX_PLAYERS = 80;
const MAX_TRIES = 10;
const LOCK_MS = 10 * 60 * 1000;

function slug(name) {
  return name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
async function sha(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((x) => x.toString(16).padStart(2, '0')).join('');
}
const newSalt = () => Array.from(crypto.getRandomValues(new Uint8Array(8))).map((x) => x.toString(16).padStart(2, '0')).join('');
const isPin = (p) => typeof p === 'string' && /^\d{4}$/.test(p);
const isStr = (s, max) => typeof s === 'string' && s.length > 0 && s.length <= max;

// Zu viele falsche Versuche sperren kurz (gegen Durchprobieren).
async function locked(env, key) {
  const r = await env.DB.prepare('SELECT n, since FROM attempts WHERE k = ?').bind(key).first();
  if (!r) return false;
  if (Date.now() - r.since > LOCK_MS) { await env.DB.prepare('DELETE FROM attempts WHERE k = ?').bind(key).run(); return false; }
  return r.n >= MAX_TRIES;
}
async function bad(env, key) {
  const r = await env.DB.prepare('SELECT n, since FROM attempts WHERE k = ?').bind(key).first();
  if (!r || Date.now() - r.since > LOCK_MS) await env.DB.prepare('INSERT OR REPLACE INTO attempts (k, n, since) VALUES (?, 1, ?)').bind(key, Date.now()).run();
  else await env.DB.prepare('UPDATE attempts SET n = n + 1 WHERE k = ?').bind(key).run();
}
const good = (env, key) => env.DB.prepare('DELETE FROM attempts WHERE k = ?').bind(key).run();

// Prüft Name + PIN. Gibt den Spieler zurück oder eine fertige Fehlerantwort.
async function checkPlayer(env, id, pin) {
  if (!isStr(id, 60) || !isPin(pin)) return { err: fail('input', 'Bitte Name und PIN (4 Ziffern) angeben.') };
  const key = 'p:' + id;
  if (await locked(env, key)) return { err: fail('locked', 'Zu viele falsche Versuche. Bitte warte 10 Minuten.', 429) };
  const p = await env.DB.prepare('SELECT id, name, salt, pin FROM players WHERE id = ?').bind(id).first();
  if (!p) return { err: fail('unknown', 'Diesen Namen gibt es nicht (mehr). Bitte neu anlegen.', 404) };
  if ((await sha(p.salt + ':' + pin)) !== p.pin) { await bad(env, key); return { err: fail('pin', 'Die PIN stimmt nicht.', 401) }; }
  await good(env, key);
  return { p };
}
async function checkAdmin(env, password) {
  if (!env.ADMIN_PASSWORD) return fail('noadmin', 'Es ist noch kein Admin-Passwort eingerichtet.', 500);
  if (typeof password !== 'string' || !password) return fail('pin', 'Bitte das Admin-Passwort eingeben.', 401);
  if (await locked(env, 'admin')) return fail('locked', 'Zu viele falsche Versuche. Bitte warte 10 Minuten.', 429);
  if ((await sha('admin:' + password)) !== (await sha('admin:' + env.ADMIN_PASSWORD))) { await bad(env, 'admin'); return fail('pin', 'Das Passwort stimmt nicht.', 401); }
  await good(env, 'admin');
  return null;
}

async function readAll(env) {
  const [pl, re, no] = await env.DB.batch([
    env.DB.prepare('SELECT id, name FROM players'),
    env.DB.prepare('SELECT game_id, pid, name, status, at FROM responses'),
    env.DB.prepare('SELECT id, game_id, pid, name, text, at FROM notes ORDER BY at'),
  ]);
  const players = {}; pl.results.forEach((r) => { players[r.id] = { name: r.name }; });
  const responses = {}; re.results.forEach((r) => { responses[r.game_id + '__' + r.pid] = { gameId: r.game_id, pid: r.pid, name: r.name, status: r.status, at: r.at }; });
  const notes = {}; no.results.forEach((r) => { notes[r.id] = { gameId: r.game_id, pid: r.pid, name: r.name, text: r.text, at: r.at }; });
  const events = {};
  try {
    const ev = await env.DB.prepare('SELECT id, title, kind, start, end, place, descr, aud FROM events ORDER BY start').all();
    ev.results.forEach((r) => { events[r.id] = { title: r.title, kind: r.kind, start: r.start, end: r.end || '', place: r.place || '', descr: r.descr || '', aud: r.aud }; });
  } catch (e) { /* Tabelle "events" gibt es noch nicht – dann einfach keine Termine */ }
  return { ok: true, players, responses, notes, events };
}

export async function onRequest({ request, env, params }) {
  const route = [].concat(params.route || []).join('/');
  try {
    if (request.method === 'GET' && route === 'data') return out(await readAll(env));
    if (request.method === 'GET' && route === 'schedule') return out(await readSchedule(env));
    if (request.method === 'GET' && route === 'league') return out(await readLeague(env));
    if (request.method !== 'POST') return fail('method', 'Nicht erlaubt.', 405);
    let b;
    try { b = await request.json(); } catch (e) { return fail('input', 'Ungültige Anfrage.'); }
    if (!b || typeof b !== 'object') return fail('input', 'Ungültige Anfrage.');

    if (route === 'register') {
      const name = typeof b.name === 'string' ? b.name.trim().replace(/\s+/g, ' ') : '';
      const id = slug(name);
      if (name.length < 2 || name.length > 40 || !id) return fail('input', 'Bitte gib deinen Namen ein.');
      if (!isPin(b.pin)) return fail('input', 'Die PIN besteht aus 4 Ziffern.');
      const n = await env.DB.prepare('SELECT COUNT(*) AS c FROM players').first();
      if (n.c >= MAX_PLAYERS) return fail('full', 'Es sind schon zu viele Namen angelegt. Bitte beim Admin melden.');
      if (await env.DB.prepare('SELECT 1 FROM players WHERE id = ?').bind(id).first()) return fail('exists', 'Diesen Namen gibt es schon. Melde dich damit an.', 409);
      const salt = newSalt();
      await env.DB.prepare('INSERT INTO players (id, name, salt, pin, created) VALUES (?, ?, ?, ?, ?)').bind(id, name, salt, await sha(salt + ':' + b.pin), Date.now()).run();
      return out({ ok: true, id, name });
    }
    if (route === 'login') {
      const r = await checkPlayer(env, b.id, b.pin);
      return r.err || out({ ok: true, id: r.p.id, name: r.p.name });
    }
    if (route === 'answer') {
      const r = await checkPlayer(env, b.id, b.pin);
      if (r.err) return r.err;
      if (!isStr(b.gameId, 200)) return fail('input', 'Ungültiges Spiel.');
      if (b.status === null) await env.DB.prepare('DELETE FROM responses WHERE game_id = ? AND pid = ?').bind(b.gameId, r.p.id).run();
      else if (b.status === 'yes' || b.status === 'no') await env.DB.prepare('INSERT OR REPLACE INTO responses (game_id, pid, name, status, at) VALUES (?, ?, ?, ?, ?)').bind(b.gameId, r.p.id, r.p.name, b.status, Date.now()).run();
      else return fail('input', 'Ungültige Antwort.');
      return out({ ok: true });
    }
    if (route === 'note') {
      const r = await checkPlayer(env, b.id, b.pin);
      if (r.err) return r.err;
      const text = typeof b.text === 'string' ? b.text.trim().slice(0, 200) : '';
      if (!isStr(b.gameId, 200) || !text) return fail('input', 'Bitte eine Mitteilung schreiben.');
      await env.DB.prepare('INSERT INTO notes (id, game_id, pid, name, text, at) VALUES (?, ?, ?, ?, ?, ?)').bind(crypto.randomUUID(), b.gameId, r.p.id, r.p.name, text, Date.now()).run();
      return out({ ok: true });
    }
    if (route === 'note-delete') {
      const r = await checkPlayer(env, b.id, b.pin);
      if (r.err) return r.err;
      if (!isStr(b.noteId, 80)) return fail('input', 'Ungültige Mitteilung.');
      await env.DB.prepare('DELETE FROM notes WHERE id = ? AND pid = ?').bind(b.noteId, r.p.id).run();
      return out({ ok: true });
    }
    if (route === 'admin') {
      const bad401 = await checkAdmin(env, b.password);
      if (bad401) return bad401;
      if (b.op === 'check') return out({ ok: true });
      if (b.op === 'saveLeague' || b.op === 'saveBilanz') {
        const team = b.team === 0 || b.team === 1 ? b.team : -1;
        if (team < 0) return fail('input', 'Ungültige Mannschaft.');
        const clean = b.op === 'saveLeague' ? cleanLeague(b.data) : cleanBilanz(b.data);
        if (!clean) return fail('input', 'Die Daten sind unvollständig oder ungültig.');
        const key = (b.op === 'saveLeague' ? 'league' : 'bilanz') + team;
        await env.DB.prepare('INSERT OR REPLACE INTO sync (k, val, at, ok_at, err) VALUES (?, ?, ?, ?, NULL)').bind(key, JSON.stringify(clean), Date.now(), Date.now()).run();
        return out({ ok: true });
      }
      if (b.op === 'saveEvent') {
        const c = cleanEvent(b);
        if (c.err) return fail('input', c.err);
        let id = b.id;
        if (id !== undefined && id !== null && id !== '') {
          if (!isStr(id, 60)) return fail('input', 'Ungültiger Termin.');
          if (!(await env.DB.prepare('SELECT 1 FROM events WHERE id = ?').bind(id).first())) return fail('unknown', 'Diesen Termin gibt es nicht (mehr).', 404);
          await env.DB.prepare('UPDATE events SET title = ?, kind = ?, start = ?, end = ?, place = ?, descr = ?, aud = ? WHERE id = ?').bind(c.title, c.kind, c.start, c.end, c.place, c.descr, c.aud, id).run();
        } else {
          const n = await env.DB.prepare('SELECT COUNT(*) AS c FROM events').first();
          if (n.c >= 200) return fail('full', 'Es gibt schon sehr viele Termine. Bitte alte löschen.');
          id = crypto.randomUUID().slice(0, 8);
          await env.DB.prepare('INSERT INTO events (id, title, kind, start, end, place, descr, aud, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(id, c.title, c.kind, c.start, c.end, c.place, c.descr, c.aud, Date.now()).run();
        }
        return out({ ok: true, id });
      }
      if (b.op === 'deleteEvent') {
        if (!isStr(b.id, 60)) return fail('input', 'Ungültiger Termin.');
        await env.DB.batch([
          env.DB.prepare('DELETE FROM responses WHERE game_id = ?').bind('ev:' + b.id),
          env.DB.prepare('DELETE FROM notes WHERE game_id = ?').bind('ev:' + b.id),
          env.DB.prepare('DELETE FROM events WHERE id = ?').bind(b.id),
        ]);
        return out({ ok: true });
      }
      if (!isStr(b.id, 60)) return fail('input', 'Ungültiger Name.');
      if (b.op === 'setpin') {
        if (!isPin(b.pin)) return fail('input', 'Die neue PIN besteht aus 4 Ziffern.');
        const salt = newSalt();
        const res = await env.DB.prepare('UPDATE players SET salt = ?, pin = ? WHERE id = ?').bind(salt, await sha(salt + ':' + b.pin), b.id).run();
        await env.DB.prepare('DELETE FROM attempts WHERE k = ?').bind('p:' + b.id).run();
        return res.meta && res.meta.changes === 0 ? fail('unknown', 'Diesen Namen gibt es nicht.', 404) : out({ ok: true });
      }
      if (b.op === 'remove') {
        await env.DB.batch([
          env.DB.prepare('DELETE FROM responses WHERE pid = ?').bind(b.id),
          env.DB.prepare('DELETE FROM players WHERE id = ?').bind(b.id),
        ]);
        return out({ ok: true });
      }
      return fail('input', 'Unbekannte Aktion.');
    }
    return fail('notfound', 'Unbekannt.', 404);
  } catch (e) {
    return fail('server', 'Auf dem Server ist ein Fehler passiert. Versuche es gleich noch einmal.', 500);
  }
}

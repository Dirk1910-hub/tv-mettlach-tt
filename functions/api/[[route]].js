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

// Feste Spiel-Kennung: unabhängig von der UID im Kalender (die kann sich bei jedem Abruf ändern)
const gslug = (x) => String(x || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
export function stableId(tkey, g) {
  return tkey + '-' + (gslug(g.round) || g.start.slice(0, 10)) + '-' + (g.home ? 'h' : 'a') + '-' + gslug(g.opp);
}
// Gibt die Spiele mit festen Kennungen zurück und eine Liste alt -> neu für geänderte Kennungen
export function normalizeGames(tkey, games) {
  const seen = {}; const map = {};
  const out = games.map((g) => {
    let id = stableId(tkey, g);
    if (seen[id]) id += '-' + g.start.slice(0, 10);
    seen[id] = true;
    if (g.id !== id) map[g.id] = id;
    return Object.assign({}, g, { id });
  });
  return { games: out, map };
}
async function migrateIds(env, map) {
  for (const [from, to] of Object.entries(map)) {
    if (!from || from === to || from.startsWith('ev:')) continue;
    await env.DB.batch([
      env.DB.prepare('UPDATE OR IGNORE responses SET game_id = ? WHERE game_id = ?').bind(to, from),
      env.DB.prepare('DELETE FROM responses WHERE game_id = ?').bind(from),
      env.DB.prepare('UPDATE notes SET game_id = ? WHERE game_id = ?').bind(to, from),
    ]);
  }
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
      const n = normalizeGames(t.key, parsed.games); parsed.games = n.games;
      val = JSON.stringify(parsed); okAt = now;
    } catch (e) { err = String(e && e.message ? e.message : e).slice(0, 200); }
    await env.DB.prepare('INSERT OR REPLACE INTO sync (k, val, at, ok_at, err) VALUES (?, ?, ?, ?, ?)').bind(t.key, val, now, okAt, err).run();
    if (err) val = await normalizeCached(env, t, val);
    return { t, val, okAt, err };
  }
  return { t, val: await normalizeCached(env, t, row.val), okAt: row.ok_at, err: row.err };
}

// Alte Kennungen im Zwischenspeicher einmalig auf feste Kennungen umstellen (Zu-/Absagen wandern mit)
async function normalizeCached(env, t, val) {
  if (!val) return val;
  try {
    const p = JSON.parse(val);
    const n = normalizeGames(t.key, p.games || []);
    if (Object.keys(n.map).length) {
      await migrateIds(env, n.map);
      p.games = n.games; val = JSON.stringify(p);
      await env.DB.prepare('UPDATE sync SET val = ? WHERE k = ?').bind(val, t.key).run();
    }
  } catch (e) { /* im Zweifel unverändert lassen */ }
  return val;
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

// ---- Erinnerungs-Mails (Brevo) ----
const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;
const DOW = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const esc = (x) => String(x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function berlinNow() {
  const o = {};
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date()).forEach((q) => { o[q.type] = q.value; });
  return o.year + '-' + o.month + '-' + o.day + 'T' + o.hour + ':' + o.minute;
}
// Fenster: ab jetzt bis Dienstag 23:59 der Folgewoche
function windowEnd(nowIso) {
  const [y, m, d] = nowIso.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = (dt.getUTCDay() + 6) % 7;
  dt.setUTCDate(dt.getUTCDate() + (6 - dow) + 2);
  return dt.toISOString().slice(0, 10) + 'T23:59';
}
function dayText(iso) {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return DOW[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] + ' ' + iso.slice(8, 10) + '.' + iso.slice(5, 7) + '. ' + iso.slice(11, 16) + ' Uhr';
}
function mailBody(name, items, site, unsub) {
  const lines = items.map((i) => dayText(i.start) + ' – ' + i.text);
  const text = 'Hallo ' + name + ',\n\nfür die nächsten Tage fehlt noch deine Zu- oder Absage:\n\n' + lines.map((l) => '• ' + l).join('\n') +
    '\n\nBitte kurz antworten: ' + site + '\n\nDanke und viele Grüße\nTV Mettlach Tischtennis\n\nKeine Erinnerungen mehr? ' + unsub + '\n';
  const html = '<div style="font-family:Arial,sans-serif;font-size:16px;color:#1b2733"><p>Hallo ' + esc(name) + ',</p><p>für die nächsten Tage fehlt noch deine Zu- oder Absage:</p><ul>' +
    lines.map((l) => '<li>' + esc(l) + '</li>').join('') + '</ul><p><a href="' + esc(site) + '" style="background:#1a4f86;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Jetzt antworten</a></p>' +
    '<p>Danke und viele Grüße<br>TV Mettlach Tischtennis</p><p style="font-size:12px;color:#667"><a href="' + esc(unsub) + '">Keine Erinnerungen mehr</a></p></div>';
  return { text, html };
}
async function sendMail(env, to, name, subject, body) {
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST', headers: { 'api-key': env.BREVO_KEY, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender: { name: 'TV Mettlach Tischtennis', email: env.MAIL_FROM }, to: [{ email: to, name }], subject, textContent: body.text, htmlContent: body.html }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error('Brevo ' + res.status);
}
// opts: { send, only, force, now }
export async function runRemind(env, origin, opts) {
  const nowIso = opts.now || berlinNow();
  const today = nowIso.slice(0, 10);
  if (opts.send && !opts.only && !opts.force) {
    const last = await env.DB.prepare("SELECT val FROM sync WHERE k = 'remind_last'").first();
    if (last && last.val === today) return { ok: true, skipped: 'Heute wurde schon erinnert.', sent: 0, failed: 0, list: [] };
  }
  if (opts.send && (!env.BREVO_KEY || !env.MAIL_FROM)) return { ok: false, error: 'nomail', message: 'Der E-Mail-Versand ist noch nicht eingerichtet (BREVO_KEY / MAIL_FROM fehlen).' };
  const end = windowEnd(nowIso);
  const sched = await readSchedule(env);
  const items = [];
  sched.teams.forEach((t, i) => (t.games || []).forEach((g) => {
    if (g.start >= nowIso && g.start <= end) items.push({ id: g.id, start: g.start, team: i, aud: String(i), text: (g.home ? 'Heim gegen ' : 'Auswärts bei ') + g.opp + ' (' + (i + 1) + '. Herren)' });
  }));
  try {
    const ev = await env.DB.prepare('SELECT id, title, start, aud FROM events').all();
    ev.results.forEach((e) => { if (e.start >= nowIso && e.start <= end) items.push({ id: 'ev:' + e.id, start: e.start, aud: e.aud, text: e.title }); });
  } catch (e) { /* noch keine Termine-Tabelle */ }
  const cs = await env.DB.prepare("SELECT c.pid, c.teams, c.email, c.token, p.name FROM contacts c JOIN players p ON p.id = c.pid WHERE c.remind = 1 AND c.email != ''").all();
  const rs = await env.DB.prepare('SELECT game_id, pid FROM responses').all();
  const answered = new Set(rs.results.map((r) => r.game_id + '__' + r.pid));
  const site = origin + '/';
  const list = []; let sent = 0, failed = 0;
  for (const c of cs.results) {
    if (opts.only && c.pid !== opts.only) continue;
    const mine = items.filter((i) => (i.aud === 'all' || c.teams.includes(i.aud)) && !answered.has(i.id + '__' + c.pid)).sort((a, b) => a.start.localeCompare(b.start));
    if (!mine.length) continue;
    const entry = { name: c.name, email: c.email, items: mine.map((i) => dayText(i.start) + ' – ' + i.text) };
    if (opts.send) {
      try { await sendMail(env, c.email, c.name, 'Tischtennis: bitte Zu- oder Absage', mailBody(c.name, mine, site, origin + '/api/unsub?t=' + c.token)); sent++; entry.sent = true; }
      catch (e) { failed++; entry.sent = false; }
    }
    list.push(entry);
  }
  if (opts.send && !opts.only && !opts.force && failed === 0) await env.DB.prepare("INSERT OR REPLACE INTO sync (k, val, at, ok_at, err) VALUES ('remind_last', ?, ?, ?, NULL)").bind(today, Date.now(), Date.now()).run();
  return { ok: true, window: nowIso + ' bis ' + end, sent, failed, list };
}
function cleanContact(b) {
  const teams = Array.isArray(b.teams) ? [...new Set(b.teams.filter((x) => x === 0 || x === 1))].sort().join('') : '';
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  if (!teams) return { err: 'Bitte wähle mindestens eine Mannschaft.' };
  if (email && (email.length > 120 || !EMAIL_RE.test(email))) return { err: 'Die E-Mail-Adresse sieht nicht richtig aus.' };
  return { teams, email, remind: email && b.remind !== false ? 1 : 0 };
}
const newToken = () => Array.from(crypto.getRandomValues(new Uint8Array(16))).map((x) => x.toString(16).padStart(2, '0')).join('');
async function saveContact(env, pid, c) {
  const old = await env.DB.prepare('SELECT token FROM contacts WHERE pid = ?').bind(pid).first();
  await env.DB.prepare('INSERT OR REPLACE INTO contacts (pid, teams, email, remind, token, updated) VALUES (?, ?, ?, ?, ?, ?)').bind(pid, c.teams, c.email, c.remind, old ? old.token : newToken(), Date.now()).run();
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
  try {
    /* Mannschaft je Spieler (nur 1./2., keine E-Mail) – für "Noch offen" auf dem Startbildschirm */
    const cs = await env.DB.prepare('SELECT pid, teams FROM contacts').all();
    cs.results.forEach((r) => { if (players[r.pid]) players[r.pid].teams = r.teams; });
  } catch (e) { /* Tabelle "contacts" gibt es noch nicht */ }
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
    if (request.method === 'GET' && route === 'ticker') {
      const row = await env.DB.prepare("SELECT val FROM sync WHERE k = 'ticker'").first();
      return out({ ok: true, text: row ? row.val : '' });
    }
    if (request.method === 'GET' && route === 'walnut') {
      const row = await env.DB.prepare("SELECT val, at FROM sync WHERE k = 'walnut'").first();
      let w = null; try { w = row ? JSON.parse(row.val) : null; } catch (e) { /* ignorieren */ }
      return out({ ok: true, walnut: w, at: row ? row.at : 0 });
    }
    if (route === 'unsub' && request.method === 'GET') {
      const tk = new URL(request.url).searchParams.get('t') || '';
      const res = tk.length === 32 ? await env.DB.prepare('UPDATE contacts SET remind = 0 WHERE token = ?').bind(tk).run() : null;
      const ok = res && res.meta && res.meta.changes > 0;
      return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:sans-serif;max-width:30em;margin:2em auto;padding:0 1em"><h2>' + (ok ? 'Erledigt' : 'Link ungültig') + '</h2><p>' +
        (ok ? 'Du bekommst keine Erinnerungs-Mails mehr. Du kannst sie auf der Seite jederzeit wieder einschalten.' : 'Dieser Abmelde-Link ist nicht gültig.') + '</p><p><a href="/">Zur Spielplan-Seite</a></p></body>', { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
    }
    if (route === 'remind') {
      const u = new URL(request.url);
      const key = u.searchParams.get('key') || '';
      if (!env.REMIND_KEY) return fail('nokey', 'Auf dem Server ist REMIND_KEY noch nicht angekommen (nicht gesetzt oder noch nicht neu bereitgestellt).', 500);
      if (key.length < 8 || (await sha('remind:' + key)) !== (await sha('remind:' + env.REMIND_KEY))) return fail('key', 'Falscher Schlüssel.', 401);
      return out(await runRemind(env, u.origin, { send: !u.searchParams.get('dry'), only: u.searchParams.get('only') || '', force: !!u.searchParams.get('force') }));
    }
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
      let contact = null;
      if (b.teams !== undefined) { contact = cleanContact(b); if (contact.err) return fail('input', contact.err); }
      const salt = newSalt();
      await env.DB.prepare('INSERT INTO players (id, name, salt, pin, created) VALUES (?, ?, ?, ?, ?)').bind(id, name, salt, await sha(salt + ':' + b.pin), Date.now()).run();
      if (contact) { try { await saveContact(env, id, contact); } catch (e) { /* Tabelle fehlt noch */ } }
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
      if (b.status !== null && !b.gameId.startsWith('ev:')) {
        try {
          const c = await env.DB.prepare('SELECT teams FROM contacts WHERE pid = ?').bind(r.p.id).first();
          if (c) {
            const sched = await readSchedule(env);
            const ti = sched.teams.findIndex((t) => (t.games || []).some((g) => g.id === b.gameId));
            if (ti >= 0 && !c.teams.includes(String(ti))) return fail('team', 'Du bist nicht für die ' + (ti + 1) + '. Herren eingetragen. Ändere das oben bei "Mannschaft und E-Mail".', 403);
          }
        } catch (e) { /* im Zweifel erlauben */ }
      }
      if (b.status === 'yes' && !b.gameId.startsWith('ev:')) {
        try {
          const sched = await readSchedule(env);
          const all = sched.teams.flatMap((t) => t.games || []);
          const me = all.find((g) => g.id === b.gameId);
          if (me) {
            const same = all.filter((g) => g.id !== me.id && g.start.slice(0, 10) === me.start.slice(0, 10)).map((g) => g.id);
            if (same.length) {
              const ys = await env.DB.prepare("SELECT game_id FROM responses WHERE pid = ? AND status = 'yes'").bind(r.p.id).all();
              if (ys.results.some((y) => same.includes(y.game_id))) return fail('double', 'Du hast an diesem Tag schon für die andere Mannschaft zugesagt. Sag dort zuerst ab.', 409);
            }
          }
        } catch (e) { /* im Zweifel erlauben */ }
      }
      if (b.status === null) await env.DB.prepare('DELETE FROM responses WHERE game_id = ? AND pid = ?').bind(b.gameId, r.p.id).run();
      else if (b.status === 'yes' || b.status === 'no') await env.DB.prepare('INSERT OR REPLACE INTO responses (game_id, pid, name, status, at) VALUES (?, ?, ?, ?, ?)').bind(b.gameId, r.p.id, r.p.name, b.status, Date.now()).run();
      else return fail('input', 'Ungültige Antwort.');
      return out({ ok: true });
    }
    if (route === 'profile-get' || route === 'profile-save') {
      const r = await checkPlayer(env, b.id, b.pin);
      if (r.err) return r.err;
      try {
        if (route === 'profile-save') {
          const c = cleanContact(b);
          if (c.err) return fail('input', c.err);
          await saveContact(env, r.p.id, c);
        }
        const row = await env.DB.prepare('SELECT teams, email, remind FROM contacts WHERE pid = ?').bind(r.p.id).first();
        return out({ ok: true, profile: row ? { teams: row.teams.split('').map(Number), email: row.email, remind: !!row.remind } : null });
      } catch (e) { return fail('server', 'Das Profil kann gerade nicht gespeichert werden.', 500); }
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
      if (b.op === 'contacts') {
        const cs = await env.DB.prepare('SELECT c.pid, c.teams, c.email, c.remind, p.name FROM contacts c JOIN players p ON p.id = c.pid ORDER BY p.name').all().catch(() => ({ results: [] }));
        return out({ ok: true, contacts: cs.results.map((c) => ({ pid: c.pid, name: c.name, teams: c.teams, email: c.email, remind: !!c.remind })), mailReady: !!(env.BREVO_KEY && env.MAIL_FROM), cronReady: !!env.REMIND_KEY });
      }
      if (b.op === 'remind') return out(await runRemind(env, new URL(request.url).origin, { send: b.send === true, force: true }));
      if (b.op === 'saveTicker') {
        const text = typeof b.text === 'string' ? b.text.trim().replace(/\s+/g, ' ') : null;
        if (text === null || text.length > 300) return fail('input', 'Der Text darf höchstens 300 Zeichen lang sein.');
        if (!text) await env.DB.prepare("DELETE FROM sync WHERE k = 'ticker'").run();
        else await env.DB.prepare("INSERT OR REPLACE INTO sync (k, val, at, ok_at, err) VALUES ('ticker', ?, ?, ?, NULL)").bind(text, Date.now(), Date.now()).run();
        return out({ ok: true, text });
      }
      if (b.op === 'saveWalnut') {
        let val;
        if (b.kind === 'image') {
          if (typeof b.data !== 'string' || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(b.data)) return fail('input', 'Das Bild ist ungültig.');
          if (b.data.length > 900000) return fail('input', 'Das Bild ist zu groß.');
          val = { kind: 'image', data: b.data };
        } else if (b.kind === 'video') {
          let u = null; try { u = new URL(String(b.url || '')); } catch (e) { /* ungültig */ }
          if (!u || u.protocol !== 'https:' || String(b.url).length > 300) return fail('input', 'Der Video-Link muss mit https:// beginnen.');
          val = { kind: 'video', url: u.href };
        } else return fail('input', 'Unbekannte Art.');
        if (typeof b.caption === 'string' && b.caption.trim()) val.caption = b.caption.trim().slice(0, 100);
        await env.DB.prepare("INSERT OR REPLACE INTO sync (k, val, at, ok_at, err) VALUES ('walnut', ?, ?, ?, NULL)").bind(JSON.stringify(val), Date.now(), Date.now()).run();
        return out({ ok: true });
      }
      if (b.op === 'deleteWalnut') {
        await env.DB.prepare("DELETE FROM sync WHERE k = 'walnut'").run();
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
        try { await env.DB.prepare('DELETE FROM contacts WHERE pid = ?').bind(b.id).run(); } catch (e) { /* Tabelle fehlt noch */ }
        return out({ ok: true });
      }
      return fail('input', 'Unbekannte Aktion.');
    }
    return fail('notfound', 'Unbekannt.', 404);
  } catch (e) {
    return fail('server', 'Auf dem Server ist ein Fehler passiert. Versuche es gleich noch einmal.', 500);
  }
}

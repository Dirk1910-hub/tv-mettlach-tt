import re
s = open("template.html", encoding="utf-8").read()

def cut(start, end, new):
    global s
    i = s.index(start); j = s.index(end, i)
    s = s[:i] + new + s[j:]

API = r'''
/* ---------- Server (Cloudflare) ---------- */
async function api(path, body) {
  try {
    const res = await fetch('/api/' + path, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await res.json();
    return j;
  } catch (e) { return { ok: false, error: 'net', message: 'Keine Verbindung. Versuche es gleich noch einmal.' }; }
}
function saveCred(id, pin) { try { if (id) { localStorage.setItem('mettlach-player', id); localStorage.setItem('mettlach-pin', pin); } else { localStorage.removeItem('mettlach-player'); localStorage.removeItem('mettlach-pin'); } } catch (e) { /* ignorieren */ } }
function loadPin() { try { return localStorage.getItem('mettlach-pin') || ''; } catch (e) { return ''; } }
let lastData = '';
function applyData(j) {
  const txt = JSON.stringify([j.players, j.responses, j.notes, j.events]);
  if (txt === lastData) return false;
  lastData = txt;
  state.players = j.players; state.responses = j.responses; state.notes = j.notes; state.events = j.events || {};
  if (state.meId && !state.players[state.meId]) { state.meId = null; state.mePin = ''; saveCred(null); }
  return true;
}
let lastSched = 0;
function fmtTime(ms) { try { return new Date(ms).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }); } catch (e) { return ''; } }
function updateFooter() {
  const f = document.querySelector('footer');
  if (!f) return;
  const ok = (state.sync || []).map((t) => t.okAt).filter(Boolean);
  const bad = (state.sync || []).some((t) => t.error);
  const base = 'Ergebnisse, Tabellen und Bilanz: Stand 30.11.2026 (von mytischtennis.de, werden von Hand nachgetragen).';
  if (ok.length) f.textContent = 'Termine werden automatisch von mytischtennis.de geholt, zuletzt am ' + fmtTime(Math.max.apply(null, ok)) + (bad ? ' (beim letzten Versuch gab es ein Problem).' : '.') + ' ' + base;
  else f.textContent = 'Termine: Stand 30.11.2026 (automatische Aktualisierung gerade nicht möglich). ' + base;
}
async function loadSchedule() {
  lastSched = Date.now();
  const j = await api('schedule');
  if (!j.ok) { updateFooter(); return; }
  state.sync = j.teams;
  let changed = false;
  j.teams.forEach((t, i) => {
    const T = TEAMS[i];
    if (!T || !t.games || !t.games.length || t.club !== T.club) return;
    const merged = t.games.map((g) => {
      const o = T.games.find((x) => x.id === g.id) || T.games.find((x) => x.home === g.home && x.opp === g.opp);
      return o && o.result ? Object.assign({}, g, { result: o.result }, o.na ? { na: true } : {}) : g;
    });
    if (JSON.stringify(merged) !== JSON.stringify(T.games)) { T.games = merged; changed = true; }
  });
  updateFooter();
  if (changed || state.admin) render();
}
async function refresh(force) {
  if (state.busy && !force) return;
  const j = await api('data');
  if (!j.ok) { if (!state.loaded) setStatus('Die Zu- und Absagen konnten nicht geladen werden.'); return; }
  state.loaded = true; setStatus('');
  if (applyData(j) || force) render();
}
'''

cut("async function login(", "function logout()", r'''async function login(id, pin) {
  if (!state.players[id]) { state.error = 'Bitte wähle deinen Namen aus.'; return render(); }
  if (!/^\d{4}$/.test(pin)) { state.error = 'Die PIN besteht aus 4 Ziffern.'; return render(); }
  state.busy = true; render();
  const j = await api('login', { id, pin });
  state.busy = false;
  if (!j.ok) { state.error = j.message; return render(); }
  state.meId = id; state.mePin = pin; state.error = ''; saveCred(id, pin); render();
}
async function register(name, pin) {
  name = name.trim().replace(/\s+/g, ' ');
  if (name.length < 2) { state.error = 'Bitte gib deinen Namen ein.'; return render(); }
  if (!/^\d{4}$/.test(pin)) { state.error = 'Die PIN besteht aus 4 Ziffern.'; return render(); }
  if (!state.reg.teams.length) { state.error = 'Bitte wähle deine Mannschaft (1., 2. oder beide).'; return render(); }
  state.busy = true; render();
  const j = await api('register', { name, pin, teams: state.reg.teams, email: state.reg.email });
  if (!j.ok) { state.busy = false; state.error = j.message; return render(); }
  state.meId = j.id; state.mePin = pin; state.mode = 'login'; state.error = ''; saveCred(j.id, pin); state.reg = { teams: [], email: '' };
  state.busy = false; await refresh(true);
}
''')
s = s.replace("function logout() { state.meId = null; saveMe(null);", "function logout() { state.meId = null; state.mePin = ''; saveCred(null);", 1)

cut("async function answer(", "/* ---------- Spiele ---------- */", r'''async function answer(gameId, status) {
  if (state.busy || !state.meId) return;
  setStatus('');
  const current = state.responses[gameId + '__' + state.meId];
  state.busy = true; render();
  const j = await api('answer', { id: state.meId, pin: state.mePin, gameId, status: current && current.status === status ? null : status });
  if (!j.ok) setStatus(j.message);
  state.busy = false; await refresh(true);
}

''')

cut("async function postNote(", "function notesBlock(", r'''async function postNote(gameId, text) {
  text = text.trim().slice(0, 200);
  if (!text || !state.meId || state.busy) return;
  setStatus('');
  state.busy = true; state.openNotes.add(gameId); render();
  const j = await api('note', { id: state.meId, pin: state.mePin, gameId, text });
  if (j.ok) delete state.drafts[gameId]; else setStatus(j.message);
  state.busy = false; await refresh(true);
}
async function deleteNote(id) {
  if (state.busy) return;
  setStatus('');
  state.busy = true; render();
  const j = await api('note-delete', { id: state.meId, pin: state.mePin, noteId: id });
  if (!j.ok) setStatus(j.message);
  state.busy = false; await refresh(true);
}
''')

cut("async function adminSetPin(", "function renderAdmin()", r'''function adminPw() { try { return sessionStorage.getItem('mettlach-admin') || ''; } catch (e) { return ''; } }
async function adminLogin(pw) {
  state.adminMsg = '';
  state.busy = true; render();
  const j = await api('admin', { password: pw, op: 'check' });
  state.busy = false;
  if (!j.ok) { state.adminMsg = j.message; return render(); }
  try { sessionStorage.setItem('mettlach-admin', pw); } catch (e) { /* ignorieren */ }
  state.admin = true; state.adminOpen = true; render();
}
function adminLogout() { try { sessionStorage.removeItem('mettlach-admin'); } catch (e) { /* ignorieren */ } state.admin = false; state.adminOpen = false; state.adminMsg = ''; render(); }
async function adminSetPin(id, pin) {
  if (state.busy) return;
  state.adminMsg = '';
  if (!/^\d{4}$/.test(pin)) { state.adminMsg = 'Die neue PIN besteht aus 4 Ziffern.'; return render(); }
  state.busy = true; render();
  const j = await api('admin', { password: adminPw(), op: 'setpin', id, pin });
  if (j.ok) { delete state.drafts['pin_' + id]; state.adminMsg = 'Neue PIN für ' + state.players[id].name + ' ist gespeichert.'; } else state.adminMsg = j.message;
  state.busy = false; render();
}
async function adminRemove(id) {
  if (state.busy) return;
  const name = state.players[id] ? state.players[id].name : id;
  state.adminMsg = '';
  state.busy = true; render();
  const j = await api('admin', { password: adminPw(), op: 'remove', id });
  if (j.ok) { state.confirmDel = null; state.adminMsg = name + ' wurde entfernt.'; } else state.adminMsg = j.message;
  state.busy = false; await refresh(true);
}
''')
s = s.replace("  if (!state.db || !state.admin) return;", r'''  if (!state.db) return;
  if (!state.admin) {
    const pw = h('input', { class: 'field', id: 'adminpw', type: 'password', autocomplete: 'off', placeholder: 'Admin-Passwort', 'aria-label': 'Admin-Passwort' });
    const d0 = h('details', { class: 'card admin', ontoggle: (e) => { state.adminOpen = e.target.open; } }, h('summary', null, 'Verwaltung'),
      h('form', { class: 'row', onsubmit: (e) => { e.preventDefault(); adminLogin(pw.value); } }, pw, h('button', { class: 'btn primary', type: 'submit', disabled: state.busy }, 'Öffnen')),
      state.adminMsg ? h('p', { class: 'msg' }, state.adminMsg) : null);
    if (state.adminOpen) d0.setAttribute('open', '');
    box.append(d0);
    return;
  }''', 1)
s = s.replace("h('summary', null, 'Verwaltung (nur für dich) · '", "h('summary', null, 'Verwaltung · '", 1)
old_ = "  if (state.adminOpen) d.setAttribute('open', '');\n  if (state.adminMsg) d.append("
assert old_ in s
s = s.replace(old_, "  if (state.adminOpen) d.setAttribute('open', '');\n  d.append(h('button', { class: 'btn', type: 'button', onclick: adminLogout }, 'Als Admin abmelden'));\n  if (state.adminMsg) d.append(", 1)

i = s.index("/* ---------- Start ---------- */")
s = s[:i] + API + r'''
/* ---------- Start ---------- */
function boot() {
  const clubEl = $('club');
  clubEl.setAttribute('role', 'button'); clubEl.setAttribute('tabindex', '0'); clubEl.setAttribute('title', 'Zurück zum Start');
  const heroEl = document.querySelector('.hero');
  heroEl.style.cursor = 'pointer'; heroEl.addEventListener('click', goHome);
  clubEl.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goHome(); } });
  loadTeam();
  setupWalnut();
  state.db = true; state.canWrite = true;
  try { if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {}); } catch (e) { /* ignorieren */ }
  state.meId = loadMe(); state.mePin = loadPin();
  render();
  setStatus('Zu- und Absagen werden geladen …');
  refresh(true);
  loadSchedule();
  setInterval(() => { if (!document.hidden) refresh(false); }, 15000);
  setInterval(() => { if (!document.hidden) loadSchedule(); }, 30 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { refresh(false); if (Date.now() - lastSched > 10 * 60 * 1000) loadSchedule(); } });
}
boot();
</script>'''  + s[s.index("</script>", i) + len("</script>"):]
s = s.replace("admin: false, adminOpen", "mePin: '', admin: false, adminOpen", 1)
s = s.replace("Die PIN schützt vor Versehen, nicht vor Absicht.", "Die PIN schützt vor Versehen. Nach 10 falschen Versuchen gibt es eine kurze Sperre.", 1)

# Anmelde- und Verwaltungsfeld nur bei "Nächste Spiele" zeigen
s = s.replace("  $('upcoming').hidden = state.view !== 'next';", "  $('account').hidden = state.view !== 'next';\n  $('walnut-btn').hidden = state.view !== 'next';\n  $('upcoming').hidden = state.view !== 'next';", 1)

MOBILE = """.tabs.sub { flex-wrap: nowrap; }
.tabs.sub .tab { flex: 0 1 auto; white-space: nowrap; padding: 6px 20px; }
@media (max-width: 380px) { .tabs.sub .tab { font-size: 0.76rem; padding: 6px 5px; } }
.tbl.bil table:not(.dbl) th:nth-child(n+3), .tbl.bil table:not(.dbl) td:nth-child(n+3):not([colspan]) { text-align: center; }
.tbl.bil table:not(.dbl) th:nth-child(10), .tbl.bil table:not(.dbl) td:nth-child(10) { text-align: right; }
.tbl.bil table:not(.dbl) th:nth-child(4), .tbl.bil table:not(.dbl) td:nth-child(4) { border-left: 1px solid var(--line); }
.tbl.bil table:not(.dbl) th:nth-child(10), .tbl.bil table:not(.dbl) td:nth-child(10) { border-left: 1px solid var(--line); }
.tbl.bil tr.sub td:last-child, .tbl.bil tr.sum td:last-child { text-align: right; border-left: 0; }
@media (max-width: 640px) {
  .tbl { padding: 12px 8px; }
  .tbl h3, .tbl .rank, .tbl .asof { padding-inline: 4px; }
  .tbl table { font-size: 0.72rem; }
  .tbl th, .tbl td { padding: 4px 2px; }
  .tbl th { font-size: 0.64rem; }
  .tbl:not(.bil) th:nth-child(8), .tbl:not(.bil) td:nth-child(8) { display: none; }
  .tbl.bil .rk { display: none; }
  .tbl.bil table:not(.dbl) th:nth-child(3) { font-size: 0.56rem; letter-spacing: -0.02em; }
  .tbl.bil td:nth-child(2), .tbl.bil th:nth-child(2) { white-space: nowrap; }
  .tbl.bil table:not(.dbl) th, .tbl.bil table:not(.dbl) td { padding: 4px 1px; }
  .tbl.bil .dbl td:first-child { white-space: normal; }
  .tbl.bil .dbl td:nth-child(2), .tbl.bil .dbl th:nth-child(2) { white-space: nowrap; }
  .tabs { gap: 6px; flex-wrap: nowrap; }
  .tab { flex: 1 1 0; min-width: 0; padding: 6px 4px; min-height: 40px; font-size: 0.82rem; line-height: 1.15; }
  .tabs.sub { margin-top: 6px; }
  .tabs .tab { white-space: nowrap; }
  .tabs.sub .tab { flex: 1 1 auto; padding: 6px 8px; display: flex; align-items: center; justify-content: center; }
  .hero { padding: 18px 16px 20px; min-height: 0; }
  .hero h1, .hero .season { font-size: clamp(2rem, 9vw, 2.6rem); }
  .hero { padding-bottom: 28px; }
}
"""
s = s.replace("</style>", MOBILE + "</style>", 1)
s = s.replace('<meta name="claude:viewport-fit-sides" content="cover">', "", 1)
old2_ = "  if (!names.length) d.append(h('p', { class: 'note' }, 'Noch niemand angemeldet.'));"
assert old2_ in s
s = s.replace(old2_, "  (state.sync || []).forEach((t) => d.append(h('p', { class: 'note' }, 'Termine ' + t.club + ': ' + (t.error ? 'Problem – ' + t.error : 'in Ordnung') + (t.okAt ? ' · zuletzt geholt ' + fmtTime(t.okAt) : ''))));" + "\n" + old2_, 1)

LEAGUE_JS = open("league-parse.js", encoding="utf-8").read() + "\n" + open("upload-ui.js", encoding="utf-8").read() + "\n" + open("events-ui.js", encoding="utf-8").read() + "\n" + open("reminder-ui.js", encoding="utf-8").read() + "\n" + open("walnut-ui.js", encoding="utf-8").read() + "\n"
assert "function setStatus(" in s
s = s.replace("function setStatus(", LEAGUE_JS + "function setStatus(", 1)
old_u = "  (state.sync || []).forEach((t) => d.append("
assert old_u in s
s = s.replace(old_u, "  adminEventsBlock(d);\n  adminRemindBlock(d);\n  adminTickerBlock(d);\n  adminWalnutBlock(d);\n  adminUploadBlock(d);\n" + old_u, 1)
s = s.replace("loadSchedule();\n  setInterval(() => { if (!document.hidden) refresh(false); }, 15000);\n  setInterval(() => { if (!document.hidden) loadSchedule(); }, 30 * 60 * 1000);", "loadAll();\n  setInterval(() => { if (!document.hidden) refresh(false); }, 15000);\n  setInterval(() => { if (!document.hidden) loadAll(); }, 30 * 60 * 1000);", 1)
s = s.replace("if (Date.now() - lastSched > 10 * 60 * 1000) loadSchedule();", "if (Date.now() - lastSched > 10 * 60 * 1000) loadAll();", 1)
assert "loadAll();\n  setInterval" in s and "lastSched > 10 * 60 * 1000) loadAll()" in s
WALNUT_BTN = '<button class="walnut" id="walnut-btn" type="button" aria-label="Nussecke antippen für eine Überraschung"><svg viewBox="0 0 48 44" aria-hidden="true"><ellipse cx="25" cy="41" rx="17" ry="2.4" fill="rgba(0,0,0,.2)"/><path d="M6 38L6 6L43 38z" fill="#d9a25a" stroke="#5a3320" stroke-width="2.4" stroke-linejoin="round"/><path d="M9 33.5L9 14L31.5 33.5z" fill="#b9772f"/><g fill="#f3d9a4" stroke="#8d561f" stroke-width=".9"><ellipse cx="12.5" cy="19.5" rx="3" ry="1.7" transform="rotate(-30 12.5 19.5)"/><ellipse cx="13" cy="27" rx="3" ry="1.7" transform="rotate(25 13 27)"/><ellipse cx="19.5" cy="29.5" rx="3" ry="1.7" transform="rotate(-8 19.5 29.5)"/><ellipse cx="18.5" cy="23.5" rx="2.8" ry="1.6" transform="rotate(35 18.5 23.5)"/><ellipse cx="26" cy="31.5" rx="2.4" ry="1.4"/></g><path d="M6 38H43" stroke="#5a3320" stroke-width="3.2" stroke-linecap="round" fill="none"/></svg></button>\n    '
V = '<section id="admin" aria-label="Verwaltung"></section>'
A = '<section id="account" aria-label="Anmeldung"></section>'
assert V in s and A in s and '</footer>' in s
s = s.replace(V, '', 1)
s = s.replace(A, '<div class="accwrap">' + A + WALNUT_BTN.strip() + '</div>', 1)
s = s.replace('</footer>', '</footer>\n  ' + V, 1)
s = s.replace("</style>", ".evform .field { flex: 0 0 auto; font: inherit; width: 100%; box-sizing: border-box; }\n.evform > .evl { flex: 0 0 auto; }\n.evform textarea.field { min-height: 8rem; resize: vertical; line-height: 1.4; }\ndetails.login, details.admin { padding: 0 14px; border-radius: 10px; }\ndetails.login[open], details.admin[open] { padding-bottom: 12px; }\n.login summary, .admin summary { padding: 8px 0; font-size: 0.98rem; }\n#admin { margin: 0; }\n#account { margin-bottom: -8px; }\n@media (min-width: 640px) { details.login, #admin, .who { max-width: 440px; } }\n.accwrap { position: relative; }\n.accwrap .who { padding-right: 54px; }\n#admin { margin-top: 12px; }\n.walnut { position: absolute; right: 12px; top: 5px; z-index: 2; width: 32px; height: 30px; padding: 0; border: 0; background: none; cursor: pointer; transform-origin: 50% 90%; }\n.walnut svg { width: 100%; height: 100%; display: block; }\n.walnut:focus-visible { outline: 3px solid #fff; border-radius: 8px; }\n@keyframes wiggle { 0%, 88%, 100% { transform: rotate(0); } 91% { transform: rotate(-12deg); } 94% { transform: rotate(10deg); } 97% { transform: rotate(-6deg); } }\n@media (prefers-reduced-motion: no-preference) { .walnut { animation: wiggle 7s ease-in-out 3s infinite; } }\n.woverlay { position: fixed; inset: 0; z-index: 50; background: rgba(0, 0, 0, 0.72); display: flex; align-items: center; justify-content: center; padding: 16px; }\n.wbox { position: relative; max-width: min(92vw, 720px); max-height: 90vh; background: var(--surface); border-radius: 14px; padding: 14px; display: flex; flex-direction: column; gap: 8px; align-items: center; }\n.wclose { position: absolute; top: 6px; right: 6px; z-index: 3; min-height: 40px; min-width: 40px; padding: 0; border-radius: 50%; }\n.wmedia { max-width: 100%; max-height: 74vh; border-radius: 8px; display: block; }\n.wframe { width: min(86vw, 640px); aspect-ratio: 16 / 9; height: auto; border: 0; }\n.wtext { margin: 24px 36px 12px 12px; font-size: 1.1rem; }\n.wcap { margin: 0; text-align: center; overflow-wrap: anywhere; }\n.wprev { max-width: 100%; max-height: 180px; border-radius: 8px; align-self: flex-start; }\n.teamchecks { display: flex; flex-wrap: wrap; gap: 8px 18px; }\n.tmchk { display: flex; align-items: center; gap: 6px; min-height: 36px; }\n.tmchk input { width: 20px; height: 20px; }\n.regextra .field, .login > .field { flex: 0 0 auto; }\n.regextra { flex: 1 1 100%; display: flex; flex-direction: column; gap: 8px; }\n.evadmin summary { cursor: pointer; font-weight: 600; font-size: 1.05rem; }\n.evform { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }\n.evl { display: flex; flex-direction: column; gap: 2px; font-size: 0.85rem; color: var(--muted); flex: 1 1 140px; }\n.evlist li { display: flex; flex-direction: column; gap: 6px; }\n.evlist li.old { opacity: 0.6; }\n.upl { margin: 14px 0; padding-top: 10px; border-top: 1px solid var(--line); display: flex; flex-direction: column; gap: 8px; }\n.upl h3 { font-size: 1rem; }\n.upl textarea { width: 100%; box-sizing: border-box; font: inherit; }\n.uplist { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; font-size: 0.9rem; }\n.uplist li.good { color: var(--yes); }\n.uplist li.bad { color: var(--no); }\n</style>", 1)
open("template-cf.html", "w", encoding="utf-8").write(s)

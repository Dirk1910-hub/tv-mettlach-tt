/* ---------- Erinnerungs-Mail: Mannschaft + E-Mail ---------- */
state.reg = { teams: [], email: '' };
state.prof = { for: null, loaded: false, loading: false, teams: [], email: '', remind: true, has: false, open: false, msg: '' };
function teamChecks(model, onchange) {
  return h('div', { class: 'teamchecks', role: 'group', 'aria-label': 'Mannschaft' }, TEAMS.map((t, i) => {
    const box = h('input', Object.assign({ type: 'checkbox', id: 'tm-' + i + '-' + (model === state.reg ? 'r' : 'p') }, model.teams.includes(i) ? { checked: '' } : {}));
    box.addEventListener('change', () => { model.teams = model.teams.filter((x) => x !== i).concat(box.checked ? [i] : []).sort(); if (onchange) onchange(); });
    return h('label', { class: 'tmchk' }, box, ' ' + t.label);
  }));
}
function regExtra() {
  const email = h('input', { class: 'field', id: 'regmail', type: 'email', autocomplete: 'off', placeholder: 'E-Mail (für die Montags-Erinnerung)', 'aria-label': 'E-Mail-Adresse', value: state.reg.email, oninput: (e) => { state.reg.email = e.target.value; } });
  return h('div', { class: 'regextra' },
    h('p', { class: 'note' }, 'Ich spiele in der (auch beide möglich):'), teamChecks(state.reg), email,
    h('p', { class: 'note' }, 'Mit E-Mail bekommst du montags eine freundliche Erinnerung, wenn du noch nicht geantwortet hast. Die Adresse sieht nur der Admin. Du kannst dich in jeder Mail abmelden. Ohne E-Mail einfach leer lassen.'));
}
async function loadProfile() {
  const p = state.prof;
  if (p.loading || !state.meId) return;
  p.loading = true;
  const j = await api('profile-get', { id: state.meId, pin: state.mePin });
  p.loading = false; p.loaded = true;
  if (j.ok) { p.has = !!j.profile; if (j.profile) { p.saved = j.profile.teams.slice(); p.teams = j.profile.teams; p.email = j.profile.email; p.remind = j.profile.remind; } else { p.open = true; } }
  render();
}
async function saveProfile() {
  const p = state.prof;
  if (state.busy) return;
  if (!p.teams.length) { p.msg = 'Bitte wähle mindestens eine Mannschaft.'; return render(); }
  state.busy = true; p.msg = ''; render();
  const j = await api('profile-save', { id: state.meId, pin: state.mePin, teams: p.teams, email: p.email, remind: p.remind });
  state.busy = false;
  if (j.ok) { p.has = true; p.saved = p.teams.slice(); p.msg = p.email && p.remind ? 'Gespeichert. Du bekommst montags eine Erinnerung.' : 'Gespeichert.'; } else p.msg = j.message;
  render();
}
function profileBlock() {
  const p = state.prof;
  if (p.for !== state.meId) Object.assign(p, { for: state.meId, loaded: false, loading: false, teams: [], email: '', remind: true, has: false, open: false, msg: '' });
  if (!p.loaded) { loadProfile(); return null; }
  const email = h('input', { class: 'field', id: 'profmail', type: 'email', autocomplete: 'off', placeholder: 'E-Mail', 'aria-label': 'E-Mail-Adresse', value: p.email, oninput: (e) => { p.email = e.target.value; } });
  const rem = h('input', Object.assign({ type: 'checkbox', id: 'profremind' }, p.remind ? { checked: '' } : {}));
  rem.addEventListener('change', () => { p.remind = rem.checked; });
  const d = h('details', { class: 'card login', ontoggle: (e) => { p.open = e.target.open; } },
    h('summary', null, p.has ? 'Meine Mannschaft und E-Mail' : 'Bitte Mannschaft und E-Mail eintragen'),
    h('p', { class: 'note' }, 'Ich spiele in der:'), teamChecks(p), email,
    h('label', { class: 'tmchk' }, rem, ' Montags erinnern, wenn ich noch nicht geantwortet habe'),
    h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'button', disabled: state.busy, onclick: saveProfile }, 'Speichern')),
    p.msg ? h('p', { class: 'msg' }, p.msg) : null);
  if (p.open || !p.has) d.setAttribute('open', '');
  return d;
}

/* ---------- Erinnerungen: Übersicht für den Admin ---------- */
state.rm = { open: false, msg: '', contacts: null, ready: null, cron: null, preview: null, confirm: false };
async function adminRemindLoad() {
  const j = await api('admin', { password: adminPw(), op: 'contacts' });
  if (j.ok) { state.rm.contacts = j.contacts; state.rm.ready = j.mailReady; state.rm.cron = j.cronReady; state.rm.msg = ''; } else state.rm.msg = j.message;
  render();
}
async function adminRemindRun(send) {
  if (state.busy) return;
  state.busy = true; state.rm.confirm = false; state.rm.msg = ''; render();
  const j = await api('admin', { password: adminPw(), op: 'remind', send });
  state.busy = false;
  if (!j.ok) state.rm.msg = j.message;
  else { state.rm.preview = j.list; state.rm.msg = send ? 'Gesendet: ' + j.sent + (j.failed ? ' · Fehler: ' + j.failed : '') : (j.list.length ? j.list.length + ' Personen würden jetzt eine Mail bekommen:' : 'Im Moment müsste niemand erinnert werden.'); }
  render();
}
function adminRemindBlock(d) {
  const r = state.rm;
  const box = h('details', { class: 'upl evadmin', ontoggle: (e) => { r.open = e.target.open; if (r.open && !r.contacts) adminRemindLoad(); } }, h('summary', null, 'Erinnerungs-Mails'));
  if (r.open) box.setAttribute('open', '');
  if (r.contacts) {
    const n = r.contacts.filter((c) => c.remind && c.email).length;
    box.append(h('p', { class: 'note' }, n + ' von ' + r.contacts.length + ' haben die Erinnerung an. Die anderen haben noch nichts eingetragen oder sich abgemeldet.'));
    box.append(h('p', { class: 'note' }, 'E-Mail-Versand: ' + (r.ready ? 'eingerichtet' : 'noch NICHT eingerichtet') + ' · Montags automatisch: ' + (r.cron ? 'Schlüssel vorhanden' : 'noch NICHT eingerichtet')));
    box.append(h('ul', { class: 'uplist' }, r.contacts.map((c) => h('li', null, c.name + ' · ' + c.teams.split('').map((x) => (+x + 1) + '.').join(' + ') + ' · ' + (c.email || 'keine E-Mail') + (c.email && !c.remind ? ' (abgemeldet)' : '')))));
  }
  box.append(h('div', { class: 'row' },
    h('button', { class: 'btn', type: 'button', disabled: state.busy, onclick: () => adminRemindRun(false) }, 'Vorschau: wer würde erinnert?'),
    r.confirm ? [h('button', { class: 'btn danger', type: 'button', disabled: state.busy, onclick: () => adminRemindRun(true) }, 'Ja, jetzt wirklich senden'), h('button', { class: 'btn', type: 'button', onclick: () => { r.confirm = false; render(); } }, 'Abbrechen')]
      : h('button', { class: 'btn', type: 'button', disabled: state.busy, onclick: () => { r.confirm = true; render(); } }, 'Jetzt an alle senden')));
  if (r.msg) box.append(h('p', { class: 'msg' }, r.msg));
  if (r.preview && r.preview.length) box.append(h('ul', { class: 'uplist' }, r.preview.map((e) => h('li', null, h('b', null, e.name + ' (' + e.email + ')'), h('br'), e.items.join(' | ')))));
  d.append(box);
}

function myTeamOk(g) {
  if (g.ev) return true;
  const p = state.prof;
  if (!p || p.for !== state.meId || !p.loaded || !p.has) return true;
  const ti = TEAMS.findIndex((t) => t.games.includes(g));
  return ti < 0 || (p.saved || p.teams).includes(ti);
}

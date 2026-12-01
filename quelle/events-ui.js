/* ---------- Eigene Termine anlegen (nur Admin) ---------- */
state.evForm = null; state.evMsg = ''; state.evOpen = false; state.evConfirm = null;
function evBlank() { return { id: '', kind: 'weihnacht', title: '', date: '', from: '19:00', to: '', date2: '', place: '', descr: '', aud: 'all' }; }
function evFromEvent(id, e) {
  const d1 = e.start.slice(0, 10);
  return { id, kind: e.kind, title: e.title, date: d1, from: e.start.slice(11, 16), to: e.end ? e.end.slice(11, 16) : '', date2: e.end && e.end.slice(0, 10) !== d1 ? e.end.slice(0, 10) : '', place: e.place || '', descr: e.descr || '', aud: e.aud };
}
async function adminSaveEvent() {
  const f = state.evForm;
  if (!f || state.busy) return;
  state.evMsg = '';
  if (!f.title.trim()) { state.evMsg = 'Bitte einen Titel eintragen.'; return render(); }
  if (!f.date || !f.from) { state.evMsg = 'Bitte Datum und Uhrzeit eintragen.'; return render(); }
  const body = { password: adminPw(), op: 'saveEvent', id: f.id || undefined, kind: f.kind, title: f.title, start: f.date + 'T' + f.from, end: f.to ? (f.date2 || f.date) + 'T' + f.to : '', place: f.place, descr: f.descr, aud: f.aud };
  state.busy = true; render();
  const j = await api('admin', body);
  if (j.ok) { state.evMsg = f.id ? 'Der Termin wurde geändert.' : 'Der Termin ist gespeichert und für alle sichtbar.'; state.evForm = null; } else state.evMsg = j.message;
  state.busy = false; await refresh(true);
}
async function adminDeleteEvent(id) {
  if (state.busy) return;
  state.busy = true; render();
  const j = await api('admin', { password: adminPw(), op: 'deleteEvent', id });
  state.evMsg = j.ok ? 'Der Termin wurde gelöscht.' : j.message; state.evConfirm = null;
  state.busy = false; await refresh(true);
}
function adminEventsBlock(d) {
  const f = state.evForm;
  const box = h('details', { class: 'upl evadmin', ontoggle: (e) => { state.evOpen = e.target.open; } }, h('summary', null, 'Eigene Termine (Feier, Sitzung …)'));
  if (state.evOpen) box.setAttribute('open', '');
  const upd = (k) => (e) => { state.evForm[k] = e.target.value; };
  if (state.evMsg) box.append(h('p', { class: 'msg' }, state.evMsg));
  if (!f) {
    box.append(h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'button', onclick: () => { state.evForm = evBlank(); state.evMsg = ''; state.evOpen = true; render(); } }, 'Neuen Termin anlegen')));
  } else {
    const kind = h('select', { class: 'field', id: 'ev-kind', 'aria-label': 'Art des Termins', onchange: upd('kind') },
      Object.entries(EVENT_KINDS).map(([k, v]) => h('option', Object.assign({ value: k }, f.kind === k ? { selected: '' } : {}), v.icon + ' ' + v.label)));
    const aud = h('select', { class: 'field', id: 'ev-aud', 'aria-label': 'Für wen', onchange: upd('aud') },
      [['all', 'Für alle'], ['0', 'Nur ' + TEAMS[0].label], ['1', 'Nur ' + (TEAMS[1] ? TEAMS[1].label : '2. Herren')]].map((o) => h('option', Object.assign({ value: o[0] }, f.aud === o[0] ? { selected: '' } : {}), o[1])));
    const inp = (id, type, k, label, extra) => h('input', Object.assign({ class: 'field', id, type, 'aria-label': label, placeholder: label, value: f[k], oninput: upd(k) }, extra || {}));
    box.append(h('form', { class: 'evform', onsubmit: (e) => { e.preventDefault(); adminSaveEvent(); } },
      h('h3', null, f.id ? 'Termin ändern' : 'Neuer Termin'),
      kind,
      inp('ev-title', 'text', 'title', 'Titel (z. B. Weihnachtsfeier)', { maxlength: '60' }),
      h('label', { class: 'evl' }, 'Datum', inp('ev-date', 'date', 'date', 'Datum')),
      h('div', { class: 'row' },
        h('label', { class: 'evl' }, 'Beginn', inp('ev-from', 'time', 'from', 'Beginn')),
        h('label', { class: 'evl' }, 'Ende (kann leer bleiben)', inp('ev-to', 'time', 'to', 'Ende'))),
      inp('ev-place', 'text', 'place', 'Ort (z. B. Vereinsheim, Mettlach)', { maxlength: '100' }),
      h('textarea', { class: 'field', id: 'ev-descr', rows: '3', maxlength: '400', placeholder: 'Beschreibung (z. B. Wir bringen Essen mit)', 'aria-label': 'Beschreibung', oninput: upd('descr') }, f.descr),
      aud,
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', type: 'submit', disabled: state.busy }, f.id ? 'Änderung speichern' : 'Termin speichern'),
        h('button', { class: 'btn', type: 'button', disabled: state.busy, onclick: () => { state.evForm = null; render(); } }, 'Abbrechen'))));
  }
  const all = Object.entries(state.events || {}).sort((a, b) => a[1].start.localeCompare(b[1].start));
  if (all.length) {
    box.append(h('ul', { class: 'uplist evlist' }, all.map(([id, e]) => {
      const K = EVENT_KINDS[e.kind] || EVENT_KINDS.sonst;
      const old = when(eventEnd(e)) < new Date();
      return h('li', { class: old ? 'old' : '' },
        h('span', null, K.icon + ' ' + e.title + ' · ' + fDow.format(when(e.start)) + ' ' + pad(parts(e.start).d) + '.' + pad(parts(e.start).mo) + '.' + parts(e.start).y + ' ' + timeText(e.start) + (old ? ' (vorbei)' : '')),
        h('span', { class: 'row' },
          h('button', { class: 'btn', type: 'button', disabled: state.busy, onclick: () => { state.evForm = evFromEvent(id, e); state.evMsg = ''; state.evOpen = true; render(); } }, 'Ändern'),
          state.evConfirm === id
            ? [h('button', { class: 'btn danger', type: 'button', disabled: state.busy, onclick: () => adminDeleteEvent(id) }, 'Ja, löschen'), h('button', { class: 'btn', type: 'button', onclick: () => { state.evConfirm = null; render(); } }, 'Nein')]
            : h('button', { class: 'btn', type: 'button', disabled: state.busy, onclick: () => { state.evConfirm = id; render(); } }, 'Löschen')));
    })));
  } else if (!f) box.append(h('p', { class: 'note' }, 'Noch keine eigenen Termine.'));
  d.append(box);
}

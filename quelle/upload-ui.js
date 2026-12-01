/* ---------- Ergebnisse aus PDFs und Bilanz-Text speichern (nur Admin) ---------- */
function applyLeague(T, L) {
  T.table = { title: L.title, asOf: L.asOf, rows: L.table };
  const used = new Set();
  T.games.forEach((g) => {
    const i = L.rows.findIndex((r, k) => !used.has(k) && r.res && (r.home === T.club || r.guest === T.club) && (r.home === T.club) === g.home && (g.home ? r.guest : r.home) === g.opp);
    if (i >= 0) {
      used.add(i);
      const r = L.rows[i];
      g.result = r.home === T.club ? r.res.slice() : [r.res[1], r.res[0]];
      if (r.na) g.na = true; else delete g.na;
    }
  });
}
async function loadLeague() {
  const j = await api('league');
  if (!j.ok) return;
  let changed = false;
  j.teams.forEach((t, i) => {
    const T = TEAMS[i];
    if (!T) return;
    if (t.league) {
      const snap = () => JSON.stringify([T.table, T.games.map((g) => [g.result, g.na])]);
      const before = snap();
      applyLeague(T, t.league);
      if (snap() !== before) changed = true;
    }
    if (t.bilanz) {
      const before = JSON.stringify(BILANZ[i]);
      BILANZ[i] = Object.assign({}, t.bilanz);
      if (JSON.stringify(BILANZ[i]) !== before) changed = true;
    }
  });
  updateFooter();
  if (changed) render();
}
async function loadAll() { await loadSchedule(); await loadLeague(); if (typeof loadWalnut === 'function') await loadWalnut(); }

state.up = { items: [], busy: false, msg: '' };
async function onPdfFiles(files) {
  state.up.busy = true; state.up.msg = ''; render();
  try {
    if (!window.__pdfjs) {
      const m = await import('/vendor/pdf.min.js');
      m.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.js';
      window.__pdfjs = m;
    }
  } catch (e) { state.up.msg = 'Das Programm zum Lesen von PDFs konnte nicht geladen werden.'; state.up.busy = false; return render(); }
  for (const f of files) {
    const item = { kind: 'pdf', label: f.name, team: -1, problem: '', info: '', data: null };
    try {
      const L = lpParseLeague(await lpReadPdf(window.__pdfjs, new Uint8Array(await f.arrayBuffer())));
      if (!L.table.length) throw new Error('In dieser Datei wurde keine Tabelle gefunden. Ist es die richtige PDF ("Tabelle und Spielplan")?');
      const order = TEAMS.map((x, i) => i).sort((a, b) => TEAMS[b].club.length - TEAMS[a].club.length);
      const ti = order.find((i) => L.table.some((r) => r.name === TEAMS[i].club));
      if (ti === undefined) throw new Error('In der Tabelle steht keine Mettlacher Mannschaft. Ist es die richtige PDF?');
      const club = TEAMS[ti].club;
      const me = L.table.find((r) => r.name === club);
      item.team = ti; item.data = L; item.problem = lpCheck(L, club);
      item.info = TEAMS[ti].label + ': Platz ' + me.rank + ' von ' + L.table.length + ', ' + L.rows.filter((r) => r.res && (r.home === club || r.guest === club)).length + ' Spiele mit Ergebnis, Stand ' + L.asOf;
    } catch (e) { item.problem = String(e && e.message ? e.message : e); }
    state.up.items = state.up.items.filter((x) => !(x.kind === 'pdf' && item.team >= 0 && x.team === item.team)).concat(item);
  }
  state.up.busy = false; render();
}
function onBilanzRead() {
  const text = state.drafts.bilanz || '';
  const blocks = lpParseBilanz(text);
  const items = blocks.map((b) => ({ kind: 'bilanz', team: b.team, label: b.title, problem: b.problem, data: { einzel: b.einzel, doppel: b.doppel, tot: b.tot },
    info: 'Bilanz ' + TEAMS[b.team].label + ': Gesamt ' + b.tot.gesamt + ' (' + b.einzel.length + ' Spieler, ' + b.doppel.length + ' Doppel)' }));
  if (!blocks.length) items.push({ kind: 'bilanz', team: -1, label: 'Text', problem: 'Im Text wurde keine Bilanz erkannt. Er sollte mit "Erwachsene / …" beginnen.', info: '', data: null });
  state.up.items = state.up.items.filter((x) => x.kind !== 'bilanz').concat(items);
  state.up.msg = ''; render();
}
async function saveUploads() {
  const ok = state.up.items.filter((x) => !x.problem && x.data);
  if (!ok.length || state.up.busy) return;
  state.up.busy = true; state.up.msg = ''; render();
  const saved = [];
  for (const it of ok) {
    const body = it.kind === 'pdf' ? { op: 'saveLeague', team: it.team, data: it.data } : { op: 'saveBilanz', team: it.team, data: Object.assign({}, it.data, { asOf: new Date().toLocaleDateString('de-DE') }) };
    const j = await api('admin', Object.assign({ password: adminPw() }, body));
    if (!j.ok) { state.up.msg = 'Speichern hat nicht geklappt: ' + j.message; state.up.busy = false; return render(); }
    saved.push(it.info);
  }
  state.up.items = state.up.items.filter((x) => x.problem || !x.data);
  delete state.drafts.bilanz;
  state.up.msg = 'Gespeichert und für alle sichtbar: ' + saved.join(' · ');
  state.up.busy = false;
  await loadLeague(); render();
}
function adminUploadBlock(d) {
  const u = state.up;
  const files = h('input', { type: 'file', id: 'pdffiles', accept: 'application/pdf,.pdf', multiple: '', 'aria-label': 'PDF-Dateien auswählen', onchange: (e) => { const f = Array.from(e.target.files || []); if (f.length) onPdfFiles(f); } });
  const area = h('textarea', { class: 'field', id: 'bilanztext', rows: '4', placeholder: 'Bilanz-Text hier einfügen (beginnt mit "Erwachsene / …")', 'aria-label': 'Bilanz-Text', value: state.drafts.bilanz || '', oninput: (e) => { state.drafts.bilanz = e.target.value; } });
  area.textContent = state.drafts.bilanz || '';
  const okCount = u.items.filter((x) => !x.problem && x.data).length;
  d.append(h('div', { class: 'upl' },
    h('h3', null, 'Ergebnisse und Tabellen aktualisieren'),
    h('p', { class: 'note' }, '1. PDF "Tabelle und Spielplan" wählen (für beide Mannschaften, auch mehrere zugleich).'), files,
    h('p', { class: 'note' }, '2. Optional: Bilanz-Text einfügen.'), area,
    h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', disabled: u.busy, onclick: onBilanzRead }, 'Text auslesen')),
    u.busy ? h('p', { class: 'note' }, 'Bitte warten …') : null,
    u.items.length ? h('ul', { class: 'uplist' }, u.items.map((it) => h('li', { class: it.problem ? 'bad' : 'good' }, it.problem ? '✗ ' + it.label + ': ' + it.problem + ' (wird nicht gespeichert)' : '✓ ' + it.info))) : null,
    h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'button', disabled: u.busy || !okCount, onclick: saveUploads }, okCount ? 'Speichern (' + okCount + ')' : 'Speichern')),
    u.msg ? h('p', { class: 'msg' }, u.msg) : null));
}

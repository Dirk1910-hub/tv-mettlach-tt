/* ---------- Nussecke: Überraschung per Klick ---------- */
state.walnut = null; state.wOpen = false; state.wAdmin = { open: false, msg: '', pending: null, link: '', caption: '' };
async function loadWalnut() {
  const j = await api('walnut');
  if (j.ok) state.walnut = j.walnut || null;
  const t = await api('ticker');
  if (t.ok && t.text !== state.tickerText) { state.tickerText = t.text || ''; render(); }
}
function ytId(u) {
  try {
    const x = new URL(u); const host = x.hostname.replace(/^www\.|^m\./, '');
    if (host === 'youtu.be') return x.pathname.slice(1).split('/')[0];
    if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      if (x.pathname === '/watch') return x.searchParams.get('v');
      const m = x.pathname.match(/^\/(shorts|embed|live)\/([\w-]{6,20})/);
      if (m) return m[2];
    }
  } catch (e) { /* ignorieren */ }
  return null;
}
function closeWalnut() { state.wOpen = false; const o = document.getElementById('walnut-overlay'); if (o) o.remove(); const b = document.getElementById('walnut-btn'); if (b) b.focus({ preventScroll: true }); document.removeEventListener('keydown', walnutKey); }
function walnutKey(e) { if (e.key === 'Escape') closeWalnut(); }
function walnutContent(w) {
  if (!w) return h('p', { class: 'wtext' }, 'Du hast die Nussecke gefunden! Hier kommt bald eine Überraschung. 🎉');
  if (w.kind === 'image') return h('img', { class: 'wmedia', src: w.data, alt: w.caption || 'Überraschung' });
  const id = ytId(w.url);
  if (id && /^[\w-]{6,20}$/.test(id)) return h('iframe', { class: 'wmedia wframe', src: 'https://www.youtube-nocookie.com/embed/' + id + '?autoplay=1&mute=1&rel=0&playsinline=1', allow: 'autoplay; encrypted-media; picture-in-picture', allowfullscreen: '', title: w.caption || 'Video' });
  if (/\.(mp4|webm|mov)(\?.*)?$/i.test(w.url)) return h('video', { class: 'wmedia', src: w.url, controls: '', autoplay: '', muted: '', playsinline: '' });
  return h('p', { class: 'wtext' }, h('a', { class: 'btn primary', href: w.url, target: '_blank', rel: 'noopener' }, 'Video öffnen'));
}
function openWalnut(e) {
  if (e) { e.stopPropagation(); e.preventDefault(); }
  closeWalnut();
  state.wOpen = true;
  const w = state.walnut;
  const close = h('button', { class: 'btn wclose', type: 'button', 'aria-label': 'Schließen', onclick: closeWalnut }, '✕');
  const box = h('div', { class: 'wbox', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Überraschung' }, close, walnutContent(w), w && w.caption ? h('p', { class: 'wcap' }, w.caption) : null, w && w.kind === 'video' ? h('p', { class: 'note' }, 'Ton an: im Video den Lautsprecher antippen.') : null);
  box.addEventListener('click', (ev) => ev.stopPropagation());
  const ov = h('div', { class: 'woverlay', id: 'walnut-overlay', onclick: closeWalnut }, box);
  document.body.append(ov);
  document.addEventListener('keydown', walnutKey);
  close.focus();
}
function setupWalnut() {
  const b = document.getElementById('walnut-btn');
  if (b) b.addEventListener('click', openWalnut);
}
function shrinkImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file); const img = new Image();
    img.onload = () => {
      const max = 900; const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      let q = 0.85, d = c.toDataURL('image/jpeg', q);
      while (d.length > 800000 && q > 0.3) { q -= 0.1; d = c.toDataURL('image/jpeg', q); }
      URL.revokeObjectURL(url);
      d.length > 800000 ? reject(new Error('zu groß')) : resolve(d);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('kein Bild')); };
    img.src = url;
  });
}
async function adminSaveWalnut(body) {
  if (state.busy) return;
  const a = state.wAdmin; a.msg = ''; state.busy = true; render();
  const j = await api('admin', Object.assign({ password: adminPw(), op: 'saveWalnut', caption: a.caption }, body));
  state.busy = false;
  if (j.ok) { a.msg = 'Gespeichert. Die Nussecke zeigt jetzt das Neue.'; a.pending = null; a.link = ''; await loadWalnut(); } else a.msg = j.message;
  render();
}
async function adminDeleteWalnut() {
  if (state.busy) return;
  state.busy = true; render();
  const j = await api('admin', { password: adminPw(), op: 'deleteWalnut' });
  state.busy = false; state.wAdmin.msg = j.ok ? 'Entfernt. Die Nussecke zeigt wieder den Standardtext.' : j.message;
  if (j.ok) state.walnut = null;
  render();
}
function adminWalnutBlock(d) {
  const a = state.wAdmin; const w = state.walnut;
  const box = h('details', { class: 'upl evadmin', ontoggle: (e) => { a.open = e.target.open; } }, h('summary', null, 'Nussecke (Bild oder Video)'));
  if (a.open) box.setAttribute('open', '');
  box.append(h('p', { class: 'note' }, 'Aktuell: ' + (w ? (w.kind === 'image' ? 'ein Bild' : 'ein Video-Link') + (w.caption ? ' – ' + w.caption : '') : 'nichts (Standardtext)')));
  const file = h('input', { type: 'file', id: 'wfile', accept: 'image/*', 'aria-label': 'Bild auswählen', onchange: async (e) => {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    try { a.pending = await shrinkImage(f); a.msg = ''; } catch (err) { a.pending = null; a.msg = 'Dieses Bild geht leider nicht. Nimm ein anderes.'; }
    render();
  } });
  const cap = h('input', { class: 'field', id: 'wcap', type: 'text', maxlength: '100', placeholder: 'Kurzer Text unter dem Bild (freiwillig)', 'aria-label': 'Text', value: a.caption, oninput: (e) => { a.caption = e.target.value; } });
  const link = h('input', { class: 'field', id: 'wlink', type: 'url', placeholder: 'Video-Link, z. B. https://youtu.be/…', 'aria-label': 'Video-Link', value: a.link, oninput: (e) => { a.link = e.target.value; } });
  box.append(h('p', { class: 'note' }, '1. Bild wählen (wird automatisch kleiner gemacht):'), file,
    a.pending ? h('img', { class: 'wprev', src: a.pending, alt: 'Vorschau' }) : null,
    h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'button', disabled: state.busy || !a.pending, onclick: () => adminSaveWalnut({ kind: 'image', data: a.pending }) }, 'Bild speichern')),
    h('p', { class: 'note' }, '2. Oder einen Video-Link einfügen (YouTube oder direkter Link auf eine .mp4-Datei):'), link,
    h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'button', disabled: state.busy || !a.link.trim(), onclick: () => adminSaveWalnut({ kind: 'video', url: a.link.trim() }) }, 'Video-Link speichern')),
    h('p', { class: 'note' }, 'Text unter dem Bild:'), cap,
    h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: openWalnut }, 'Ansehen'), w ? h('button', { class: 'btn', type: 'button', disabled: state.busy, onclick: adminDeleteWalnut }, 'Entfernen') : null),
    a.msg ? h('p', { class: 'msg' }, a.msg) : null);
  d.append(box);
}

/* ---------- Laufschrift pflegen (Admin) ---------- */
state.tkAdmin = { open: false, text: null, msg: '' };
async function adminSaveTicker(text) {
  if (state.busy) return;
  state.busy = true; state.tkAdmin.msg = ''; render();
  const j = await api('admin', { password: adminPw(), op: 'saveTicker', text });
  state.busy = false;
  if (j.ok) { state.tickerText = j.text; state.tkAdmin.text = null; state.tkAdmin.msg = j.text ? 'Gespeichert. Die Laufschrift zeigt jetzt deinen Text.' : 'Der Text ist leer. Die Laufschrift zeigt wieder die letzten Ergebnisse.'; } else state.tkAdmin.msg = j.message;
  render();
}
function adminTickerBlock(d) {
  const a = state.tkAdmin;
  const cur = a.text === null ? state.tickerText : a.text;
  const box = h('details', { class: 'upl evadmin', ontoggle: (e) => { a.open = e.target.open; } }, h('summary', null, 'Laufschrift'));
  if (a.open) box.setAttribute('open', '');
  box.append(h('p', { class: 'note' }, 'Eigener Text für die Laufschrift. Wenn das Feld leer ist, laufen die letzten Ergebnisse.'),
    h('textarea', { class: 'field', id: 'tk-text', rows: '3', maxlength: '300', placeholder: 'z. B. Weihnachtsfeier am 19.12. im Vereinsheim, bitte zusagen!', 'aria-label': 'Text der Laufschrift', oninput: (e) => { a.text = e.target.value; } }, cur),
    h('div', { class: 'row' },
      h('button', { class: 'btn primary', type: 'button', disabled: state.busy, onclick: () => adminSaveTicker(a.text === null ? state.tickerText : a.text) }, 'Speichern'),
      h('button', { class: 'btn', type: 'button', disabled: state.busy || !state.tickerText, onclick: () => { a.text = ''; adminSaveTicker(''); } }, 'Leeren (Ergebnisse zeigen)')),
    a.msg ? h('p', { class: 'msg' }, a.msg) : null);
  d.append(box);
}

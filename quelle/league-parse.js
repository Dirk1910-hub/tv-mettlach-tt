/* ---------- Auswertung der PDFs und des Bilanz-Textes (läuft im Browser) ---------- */
function lpGroupRows(items) {
  const sorted = items.slice().sort((a, b) => b.y - a.y || a.x - b.x);
  const rows = [];
  sorted.forEach((it) => {
    const last = rows[rows.length - 1];
    if (last && Math.abs(last.y - it.y) <= 2.5) last.items.push(it); else rows.push({ y: it.y, items: [it] });
  });
  return rows.map((r) => r.items.sort((a, b) => a.x - b.x).map((i) => i.s));
}
async function lpReadPdf(pdfjs, data) {
  const doc = await pdfjs.getDocument({ data, useSystemFonts: true }).promise;
  const zones = []; const texts = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const tc = await (await doc.getPage(p)).getTextContent();
    const items = tc.items.filter((i) => i.str && i.str.trim()).map((i) => ({ x: i.transform[4], y: i.transform[5], s: i.str.trim() }));
    items.forEach((i) => texts.push(i.s));
    zones.push({ page: p, side: 'L', rows: lpGroupRows(items.filter((i) => i.x < 415)) });
    zones.push({ page: p, side: 'R', rows: lpGroupRows(items.filter((i) => i.x >= 415)) });
  }
  return { zones, text: texts.join(' ') };
}
const LP_ROW = /^(?:(?:Mo|Di|Mi|Do|Fr|Sa|So)\.\s+(\d\d)\.(\d\d)\.(\d{4})\s+)?(\d\d:\d\d)\s*([a-z/]*)\s*\((\d)\)\s+(.+?)\s{2}(.+?)(?:\s{2}(\d+):(\d+)(\s+NA)?)?$/;
function lpParseLeague(read) {
  const first = read.zones[0].rows;
  const title = first[1] && first[1][0] ? first[1][0] : '';
  const table = [];
  first.forEach((r) => {
    if (r.length === 9 && /^\d+$/.test(r[0]) && /^\d+:\d+$/.test(r[6]) && /^\d+:\d+$/.test(r[8])) {
      table.push({ rank: +r[0], name: r[1], played: +r[2], w: +r[3], d: +r[4], l: +r[5], goals: r[6], diff: +r[7], pts: r[8] });
    }
  });
  const order = [];
  read.zones.forEach((z) => { if (z.page === 1 && z.side === 'R') order.push(z); });
  read.zones.forEach((z) => { if (z.page > 1 && z.side === 'L') order.push(z); if (z.page > 1 && z.side === 'R') order.push(z); });
  order.sort((a, b) => a.page - b.page || (a.side === 'L' ? -1 : 1) - (b.side === 'L' ? -1 : 1));
  const rows = []; let cur = null;
  order.forEach((z) => z.rows.forEach((r) => {
    const m = LP_ROW.exec(r.join('  '));
    if (!m) return;
    if (m[1]) cur = m[3] + '-' + m[2] + '-' + m[1];
    rows.push({ date: cur, time: m[4], flags: m[5], home: m[7].trim(), guest: m[8].trim(), res: m[9] !== undefined ? [+m[9], +m[10]] : null, na: !!m[11] });
  }));
  const a = /erstellt am (\d\d\.\d\d\.\d{4}) (\d\d:\d\d)/.exec(read.text);
  return { title, asOf: a ? a[1] + ' ' + a[2] : '', table, rows };
}
// Prüft eine Mannschaft: stimmen Siege/Niederlagen/Spiele mit der Tabelle überein? Gibt Text mit Problem zurück oder ''.
function lpCheck(league, club) {
  const row = league.table.find((r) => r.name === club);
  if (!row) return 'Die Mannschaft "' + club + '" steht nicht in der Tabelle.';
  let w = 0, d = 0, l = 0, gf = 0, ga = 0, n = 0;
  league.rows.forEach((r) => {
    if (!r.res || (r.home !== club && r.guest !== club)) return;
    const mine = r.home === club ? r.res[0] : r.res[1], theirs = r.home === club ? r.res[1] : r.res[0];
    gf += mine; ga += theirs; n++;
    if (mine > theirs) w++; else if (mine < theirs) l++; else d++;
  });
  if (n !== row.played || w !== row.w || d !== row.d || l !== row.l || gf + ':' + ga !== row.goals) {
    return 'Die Ergebnisse passen nicht zur Tabelle (Ergebnisse: ' + n + ' Spiele, ' + w + '/' + d + '/' + l + ', ' + gf + ':' + ga + ' – Tabelle: ' + row.played + ' Spiele, ' + row.w + '/' + row.d + '/' + row.l + ', ' + row.goals + ').';
  }
  return '';
}
function lpParseBilanz(text) {
  const blocks = [];
  let cur = null;
  text.replace(/\r/g, '').split('\n').forEach((line) => {
    if (!line.trim()) return;
    if (/^\s*Erwachsene/.test(line)) { cur = { team: /^\s*Erwachsene\s+II\b/.test(line) ? 1 : 0, title: line.trim(), einzel: [], doppel: [], tot: {} }; blocks.push(cur); return; }
    if (!cur) return;
    const c = line.split('\t').map((x) => x.trim());
    if (/^\d+\.\d+$/.test(c[0]) && c.length >= 4) {
      const pos = []; for (let i = 3; i < 9; i++) pos.push(c[i] || '');
      cur.einzel.push({ rank: c[0], name: c[1], n: parseInt(c[2], 10) || 0, pos, sum: c[9] || c[c.length - 1] });
    } else if (/kampflos.*Einzel/.test(c[0])) cur.tot.kampflosE = c[c.length - 1];
    else if (/kampflos.*Doppel/.test(c[0])) cur.tot.kampflosD = c[c.length - 1];
    else if (c[0] === 'Einzel') cur.tot.einzel = c[c.length - 1];
    else if (c[0] === 'Doppel') cur.tot.doppel = c[c.length - 1];
    else if (c[0] === 'Gesamt') cur.tot.gesamt = c[c.length - 1];
    else if (c[0].includes(' / ') && /^\d+:\d+$/.test(c[c.length - 1])) cur.doppel.push({ pair: c[0], n: parseInt(c[1], 10) || 0, sum: c[c.length - 1] });
  });
  blocks.forEach((b) => {
    const sums = (rows, k) => { let w = 0, l = 0; rows.forEach((r) => { const m = /^(\d+):(\d+)$/.exec(r[k]); if (m) { w += +m[1]; l += +m[2]; } }); return [w, l]; };
    const e = sums(b.einzel, 'sum'), d = sums(b.doppel, 'sum');
    const ke = /^(\d+):(\d+)$/.exec(b.tot.kampflosE || ''), kd = /^(\d+):(\d+)$/.exec(b.tot.kampflosD || '');
    if (ke) { e[0] += +ke[1]; e[1] += +ke[2]; }
    if (kd) { d[0] += +kd[1]; d[1] += +kd[2]; }
    b.problem = '';
    b.einzel.forEach((r) => {
      const p = sums([{ s: r.pos.filter(Boolean).reduce((a, x) => { const m = /^(\d+):(\d+)$/.exec(x); return m ? [a[0] + +m[1], a[1] + +m[2]] : a; }, [0, 0]).join(':') }], 's');
      if (r.pos.some(Boolean) && p.join(':') !== r.sum && !b.problem) b.problem = 'Bei ' + r.name + ' passen die Positionen nicht zur Gesamtbilanz.';
    });
    if (b.problem) { /* schon gefunden */ } else if (!b.einzel.length || !b.tot.einzel || !b.tot.doppel || !b.tot.gesamt) b.problem = 'Der Text ist unvollständig (Einzel, Doppel oder Gesamt fehlt).';
    else if (e.join(':') !== b.tot.einzel) b.problem = 'Die Einzel-Summe passt nicht (' + e.join(':') + ' statt ' + b.tot.einzel + ').';
    else if (d.join(':') !== b.tot.doppel) b.problem = 'Die Doppel-Summe passt nicht (' + d.join(':') + ' statt ' + b.tot.doppel + ').';
  });
  return blocks;
}

import re, json, sys
# Aufruf: parse_league.py <prefix h1|h2> <ausgabe.json>
prefix, out = sys.argv[1], sys.argv[2]

def rd(p): return open(p, encoding="utf-8").read().split("\n")

head = rd(f"{prefix}_tab.txt")
title = head[1].strip()
asof = re.search(r"erstellt am (\d\d\.\d\d\.\d{4}) (\d\d:\d\d)", open(f"{prefix}.txt", encoding="utf-8").read())
table = []
for ln in head:
    m = re.match(r"^\s*(\d+)\s+(.+?)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+:\d+)\s+([+-]?\d+)\s+(\d+:\d+)\s*$", ln)
    if m:
        r, name, x, s, u, n, goals, diff, pts = m.groups()
        table.append({"rank": int(r), "name": name.strip(), "played": int(x), "w": int(s), "d": int(u), "l": int(n), "goals": goals, "diff": int(diff), "pts": pts})

row_re = re.compile(r"^\s*(?:(?:Mo|Di|Mi|Do|Fr|Sa|So)\.\s*(\d\d)\.(\d\d)\.(\d{4})\s+)?(\d\d:\d\d)\s*([a-z/]*)\s*\((\d)\)\s+(.+?)\s{2,}(.+?)(?:\s{2,}(\d+):(\d+)(\s+NA)?)?\s*$")
rows, cur = [], None
for part in ("p1r", "p2l", "p2r"):
    for ln in rd(f"{prefix}_{part}.txt"):
        m = row_re.match(ln)
        if not m:
            continue
        d, mo, y, tm, flags, hall, home, guest, hg, gg, na = m.groups()
        if d:
            cur = f"{y}-{mo}-{d}"
        rows.append({"date": cur, "time": tm, "flags": flags, "home": home.strip(), "guest": guest.strip(),
                     "res": [int(hg), int(gg)] if hg is not None else None, "na": bool(na)})
json.dump({"title": title, "asOf": f"{asof.group(1)} {asof.group(2)}", "table": table, "rows": rows}, open(out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
played = sum(1 for r in rows if r["res"])
print(prefix, title, "| Tabelle:", len(table), "Zeilen | Spiele:", len(rows), "davon mit Ergebnis:", played, "| Stand", asof.group(1), asof.group(2))

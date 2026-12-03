import json, re, sys, os

def parse(path):
    raw = open(path, encoding="utf-8").read().replace("\r\n", "\n")
    text = re.sub(r"\n[ \t]", "", raw)
    club = re.search(r"^NAME:Termine von (.+)$", text, re.M).group(1).strip()
    games = []
    for block in re.findall(r"BEGIN:VEVENT\n(.*?)\nEND:VEVENT", text, re.S):
        f = {}
        for line in block.split("\n"):
            if ":" in line:
                k, v = line.split(":", 1)
                f[k.split(";")[0]] = v
        unesc = lambda s: s.replace("\\,", ",").replace("\\n", " ").replace("\;", ";").strip()
        iso = lambda s: f"{s[0:4]}-{s[4:6]}-{s[6:8]}T{s[9:11]}:{s[11:13]}"
        summ = re.sub(r"\s+", " ", unesc(f["SUMMARY"]))
        summ = re.sub(r"\s*\([^)]*\)\s*$", "", summ)
        a, b = [x.strip() for x in summ.split(" vs ")]
        home = a == club
        loc = re.sub(r"\s+", " ", unesc(f.get("LOCATION", "")))
        unclear = "? unbekannt ?" in loc
        loc = loc.replace(", ? unbekannt ?", "").replace(", Deutschland", "").replace(" , ", ", ").strip()
        games.append({"id": f["UID"], "start": iso(f["DTSTART"]), "end": iso(f["DTEND"]), "home": home,
                      "opp": b if home else a, "hall": loc, "unclear": unclear, "round": unesc(f.get("DESCRIPTION", ""))})
    games.sort(key=lambda g: g["start"])
    league = re.search(r"\(([^)]*)\)\s*$", re.sub(r"\s+", " ", text.split("SUMMARY:", 1)[1].split("\n", 1)[0])).group(1)
    return club, league, games

import unicodedata
def gslug(x):
    x = unicodedata.normalize("NFKD", str(x or "").lower())
    x = "".join(c for c in x if not 0x300 <= ord(c) <= 0x36f)
    return re.sub(r"^-+|-+$", "", re.sub(r"[^a-z0-9]+", "-", x))
def stable_ids(tkey, games):
    seen = set()
    for g in games:
        i = tkey + "-" + (gslug(g["round"]) or g["start"][:10]) + "-" + ("h" if g["home"] else "a") + "-" + gslug(g["opp"])
        if i in seen:
            i += "-" + g["start"][:10]
        seen.add(i)
        g["id"] = i

OUT = os.environ.get("OUT", "/home/claude/mettlach-spielplan.html")
teams = []
for label, path, lpath in zip(sys.argv[1::3], sys.argv[2::3], sys.argv[3::3]):
    club, league, games = parse(path)
    stable_ids('t' + str(len(teams) + 1), games)
    L = json.load(open(lpath, encoding="utf-8"))
    used = set()
    for g in games:
        for i, r in enumerate(L["rows"]):
            if i in used or not r["res"]:
                continue
            ish = r["home"] == club
            if (ish == g["home"]) and (r["guest"] if ish else r["home"]) == g["opp"] and (club in (r["home"], r["guest"])):
                used.add(i)
                a, b = r["res"]
                g["result"] = [a, b] if ish else [b, a]
                if r["na"]: g["na"] = True
                break
    n_res = sum(1 for g in games if "result" in g)
    n_pdf = sum(1 for r in L["rows"] if r["res"] and club in (r["home"], r["guest"]))
    assert n_res == n_pdf, (label, n_res, n_pdf)
    tbl = {"title": L["title"], "asOf": L["asOf"], "rows": L["table"]}
    teams.append({"label": label, "club": club, "league": league, "games": games, "table": tbl})
    print(label, club, len(games), "Spiele")

data = json.dumps(teams, ensure_ascii=False).replace("<", "\\u003c")
t = open(os.environ.get("TEMPLATE", "template.html"), encoding="utf-8").read()
assert "/*TEAMS*/[]" in t
bil = json.dumps(json.load(open("bilanz.json", encoding="utf-8")), ensure_ascii=False).replace("<", "\\u003c")
page = t.replace("/*TEAMS*/[]", data).replace("/*BILANZ*/[]", bil)
if os.environ.get("STANDALONE"):
    k = page.index("</style>") + len("</style>")
    page = ('<!doctype html>\n<html lang="de">\n<head>\n<meta charset="utf-8">\n'
            '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">\n'
            '<meta name="theme-color" content="#1a4f86">\n<link rel="manifest" href="/manifest.webmanifest">\n'
            '<link rel="icon" type="image/png" href="/icons/icon-192.png">\n<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">\n'
            '<meta name="apple-mobile-web-app-capable" content="yes">\n<meta name="mobile-web-app-capable" content="yes">\n'
            '<meta name="apple-mobile-web-app-title" content="TV Mettlach">\n<meta name="apple-mobile-web-app-status-bar-style" content="default">\n'
            '<style>:root{color-scheme:light;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}'
            'body{margin:0;font:14px system-ui,sans-serif}img{max-width:100%}[hidden]{display:none!important}</style>\n'
            + page[:k] + '\n</head>\n<body>\n' + page[k:] + '\n</body>\n</html>\n')
open(OUT, "w", encoding="utf-8").write(page)
s = re.search(r"<script>(.*)</script>", open(OUT, encoding="utf-8").read(), re.S).group(1)
open("check.js", "w", encoding="utf-8").write(s)

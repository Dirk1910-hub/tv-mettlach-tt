# TV Mettlach 1885 – Tischtennis

Spielplan, Ergebnisse, Tabellen, Bilanz und Zu-/Absagen für die 1. und 2. Herren.

- `index.html` – fertige Seite (wird von `quelle/` gebaut)
- `functions/api/[[route]].js` – Server (Cloudflare Pages Functions)
- `schema.sql` – Tabellen der Datenbank (Cloudflare D1)
- `quelle/` – Vorlage und Bauskript
- `daten/` – Kalender, Ergebnisse, Tabellen, Bilanz (Stand 30.11.2026)

## Einrichtung bei Cloudflare
1. Pages-Projekt aus diesem GitHub-Projekt erstellen (Build-Befehl leer, Ausgabeordner `/`).
2. D1-Datenbank anlegen, `schema.sql` in der Konsole ausführen.
3. Im Pages-Projekt: Bindung `DB` auf die Datenbank setzen, Secret `ADMIN_PASSWORD` anlegen.
4. Termine kommen automatisch aus dem Kalender-Export von mytischtennis.de (Team-IDs stehen in `functions/api/[[route]].js`).

## Ergebnisse, Tabellen, Bilanz
In der Verwaltung (Admin-Passwort) lassen sich die PDFs "Tabelle und Spielplan" hochladen und der Bilanz-Text einfügen.
Die Seite liest sie im Browser aus (`vendor/` enthält pdf.js), prüft sie gegen die Tabelle und speichert sie in der Datenbank.

## Erinnerungs-Mails (Brevo)
- Tabelle `contacts` (siehe schema.sql) in D1 anlegen.
- Cloudflare-Variablen (Secrets): `BREVO_KEY` (API-Schlüssel), `MAIL_FROM` (bei Brevo bestätigte Absender-Adresse), `REMIND_KEY` (selbst gewähltes langes Passwort).
- Montags 8:00 (Europe/Berlin) ruft ein Zeitplan-Dienst (z. B. cron-job.org) `https://<seite>/api/remind?key=<REMIND_KEY>` auf.
- Zusätze: `&dry=1` (nur Vorschau, sendet nichts), `&only=<spieler-id>` (nur eine Person), `&force=1` (auch zweimal am Tag).
- Erinnert wird, wer noch nicht geantwortet hat: Spiele und Termine ab jetzt bis Dienstag 23:59 der Folgewoche.

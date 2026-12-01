# Updates aus dem eigenen Repo veröffentlichen

Diese Version von Autark holt ihre Updates aus **`desquerteur/Autark-Plus`** (deinem eigenen Repo; bis 0.3.7 war es der Fork `desquerteur/OpenAutark`), nicht mehr aus
`teydra/OpenAutark`. So überschreibt ein offizielles Update deine eigenen Änderungen nicht.

## In der App

**Einstellungen → Updates**

- **Version** – welche Version installiert ist und was gerade los ist (z. B. „Up to date“).
- **Check for updates now** – fragt sofort bei der gewählten Quelle nach.
- **Source** – woher die Updates kommen:
  - `desquerteur/Autark-Plus` (Standard, dein Repo)
  - `teydra/OpenAutark` (das Original – Achtung: dessen Updates ersetzen deine Änderungen)
  - eine andere GitHub-Adresse im Format `besitzer/name`
- **Check automatically** – ein: prüft beim Start und regelmäßig; aus: nur noch per Knopf.
- **Channel** – *Stable* (nur fertige Versionen) oder *Prereleases* (auch Testversionen wie `0.3.6-beta.1`).

Die Einstellung liegt in `update-source.json` im Datenordner von Autark.

Gibt es ein Update, erscheint unten rechts ein Hinweis mit Version und Änderungen und den Knöpfen
**Install now** (Entwürfe werden gesichert, Autark startet neu) und **Later**.

Hat die Quelle noch gar kein Release, sagt die App das ruhig („No update has been published in … yet“) – das ist
kein Fehler.

## Ein neues Update veröffentlichen

Du brauchst nur drei Schritte. Den Rest macht GitHub (`.github/workflows/build-desktop.yml`).

1. **Version erhöhen** in `apps/desktop/package.json`, z. B. von `0.3.4` auf `0.3.5`, und committen:

   ```bash
   cd apps/desktop
   npm version 0.3.5 --no-git-tag-version
   git commit -am "Version 0.3.5"
   ```

   Die neue Version muss **höher** sein als die installierte, sonst bietet die App sie nicht an.

2. **Optional: Änderungen aufschreiben** in `docs/releases/v0.3.5.md`. Dieser Text erscheint in der App im
   Update-Hinweis. Fehlt die Datei, schreibt GitHub die Liste der Commits hinein.

3. **Tag pushen:**

   ```bash
   git tag v0.3.5
   git push fork main
   git push fork v0.3.5
   ```

**Fertig.** Nach etwa 15–25 Minuten liegt unter *Releases* im Fork ein neues Release mit:

| Datei | Wofür |
| --- | --- |
| `autark-windows-x64.exe` | der Installer (Windows, unsigniert) |
| `autark-mac-arm64.zip` / `autark-mac-x64.zip` | die Mac-App je CPU (Apple-Chip / Intel), ad-hoc signiert, nicht notarisiert |
| `autark-linux-x64.AppImage` | die Linux-App |
| `*.blockmap` | damit Updates schneller laden |
| `latest.yml`, `latest-mac.yml`, `latest-linux.yml` | sagen der App, welche Version es gibt (mit SHA-512 – die App prüft den Download damit) |
| `SHA256SUMS.txt` | Prüfsummen zum Nachprüfen von Hand |
| `release.json` | Version, Commit und Prüfsummen als JSON |

Den Fortschritt siehst du im Fork unter **Actions → Build desktop packages**. Das Release ist erst ein Entwurf und
wird erst veröffentlicht, wenn **alle drei** (Windows, Mac, Linux) gebaut sind. Scheitert eine Plattform, bleibt es ein
Entwurf.

Der Linux-Job startet danach die gepackte x64-App einmal zur Probe (`apps/desktop/scripts/native-release-check.cjs`:
Runtime mit Demo-Engine, ein Demo-Chat, das Startfenster mit Sandbox, Schlüsselbund statt Klartext). Das Ergebnis liegt
im Lauf unter **Artifacts → native-release-check-linux**, nicht im Release. Solange noch kein Plus-Release diesen Check
grün durchlaufen hat, hält ein Fehler dort das Release nicht auf (`continue-on-error`) – danach kann er scharf gestellt
werden.

### Eine Plattform neu bauen

Ist eine Plattform gescheitert oder willst du sie neu bauen: im Fork unter *Actions → Build desktop packages → Run
workflow* den Tag eintragen und als Plattform `windows`, `mac`, `linux` oder `all` wählen. Die Dateien kommen in
dasselbe Release, und `SHA256SUMS.txt` und `release.json` werden neu berechnet. Die Android-App lädst du wie bisher vom
Release-PC hoch – danach den Workflow einmal laufen lassen, damit die Prüfsummen auch die APK enthalten.

### Achtung: Wechsel vom Original zum Fork

Das Original (`teydra/OpenAutark`) macht den Wechsel zu unserem Fork im Moment **schwer**:

- **Deinstallieren klappt nicht.** Der Deinstaller einer App aus dem Original bricht mit Code 2 ab („Die alten
  Anwendungsdateien konnten nicht deinstalliert werden … : 2“), auch wenn Autark gar nicht läuft. Dann bricht auch
  unser Installer ab. Ausweg: Autark beenden, `%LOCALAPPDATA%\Programs\Autark` umbenennen (z. B. in `Autark.old`), den
  Eintrag unter `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall` vorher exportieren und dann löschen, danach
  unseren Installer starten.
- **Die Daten passen nicht mehr.** Die App aus dem Original aktualisiert sich selbst aus dem Original und ändert dabei
  die Datenbank mit Code, der nicht öffentlich ist (deren 0.3.5: Schema 97; öffentlicher Code und Fork: Schema 91).
  Unser Fork zeigt dann „Your data is from a newer version“. **Restore** holt die Kopie von vor dem Update zurück –
  alles danach fehlt (es liegt in `%APPDATA%\Autark\before-repair-…`). Wer diese Daten behalten will, bleibt beim
  Original.

### Testversion (Prerelease)

Ein Tag mit Bindestrich, z. B. `v0.3.6-beta.1`, wird als **Prerelease** veröffentlicht. Diese Version bekommen nur
Apps, die in den Einstellungen den Kanal **Prereleases** gewählt haben.

### Wenn etwas schiefgeht

- **Der Workflow ist rot:** in *Actions* auf den Lauf klicken und den roten Schritt lesen. Danach Fehler beheben,
  den Tag löschen und neu setzen (`git tag -d v0.3.5`, `git push fork :refs/tags/v0.3.5`, dann Schritt 3) – oder
  unter *Actions → Build desktop packages → Run workflow* den vorhandenen Tag noch einmal bauen lassen.
- **Windows warnt beim Installieren** („Der Computer wurde durch Windows geschützt“): Der Installer ist nicht
  signiert. „Weitere Informationen“ → „Trotzdem ausführen“.
- **Die App findet das Update nicht:** Ist die Version höher als die installierte? Ist das Release veröffentlicht
  (kein Entwurf)? Stimmt in den Einstellungen die Quelle?

## Hinweise

- Der alte Workflow `release-from-compiled.yml` (und `verify-mac-intel.yml`) gehört zu `teydra/OpenAutark` und läuft
  im Fork nicht.
- Eine Version, die **vor** dieser Änderung gebaut wurde (z. B. die selbst gebaute 0.3.4), schaut noch bei
  `teydra/OpenAutark` nach. Erst nach der Installation einer Version mit dieser Änderung gilt der Fork als Quelle.

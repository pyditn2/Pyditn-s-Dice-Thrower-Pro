# PDTP – Pyditn's Dice Thrower Pro

A dice roller for **DSA 5 (Das Schwarze Auge)** with physically simulated 3D dice. Runs as a
desktop app (Tauri) and in the browser. The UI is German.

- **Würfelproben:** Eigenschaftsprobe, Talentprobe and Kampfprobe (incl. dual wielding and damage)
- **Freies Würfeln:** 1–6 dice from W4 to W20 (W20 optionally checked against attributes), or 1–3 W100
- **Manuelle Eingabe:** evaluate a talent check rolled with real dice
- **Charakterwerte:** characters with attributes, 59 talents and weapons; JSON export/import

The check rules are the group's house rules (see
[docs/original-app-notes.md](docs/original-app-notes.md#rules-for-the-rewrite-decided-2026-10-27)),
implemented in [src/domain/rules.ts](src/domain/rules.ts) and tested against the old app's behaviour.

## Development

Requires Node 22.18+ (or 24) with **npm 11** (npm 10 fails to resolve this dependency tree), and Rust for
the desktop app.

```sh
npm install
npm run dev          # browser version on http://localhost:1430
npm run tauri dev    # desktop app
npm test             # unit tests
npm run lint
npm run build        # type-check + production build into dist/
npm run tauri build  # desktop installers
```

## Hosting the web version

`npm run build` produces a static site in `dist/` (relative paths, hash routing), so it works from any
folder on any web host: upload the contents of `dist/`. Every GitHub release also contains it as
`PDTP-web.zip`. Characters are stored in the browser; use export/import to move them between the
desktop app and the website.

https://pyditn-web.de/dice/ runs a pinned release of that zip with its own colours on top: it overrides
the CSS variables in [src/assets/main.css](src/assets/main.css), so renaming those breaks its theme.

## Session Helper link

PDTP can pair with a running DSA Session Helper; the contract is
[docs/session-helper-link.md](docs/session-helper-link.md). Open the pairing link the Session Helper
shows (`…#/verbinden?server=…&code=…`) – PDTP removes it from the address at once and asks before
connecting – or paste it under **Optionen → Session Helper**. While connected, rolls from the Session
Helper are thrown in PDTP's bowl (a panel above the current tab, closing itself after the outcome) and
the linked hero's values are kept in step: changes made in PDTP are sent back after a short delay,
changes on the server are merged field by field. The token lives in `sessionStorage`, so a reload
resumes the link and closing the window ends it. Without a link nothing talks to the network.

Code: `src/link/` (client, pairing over `BroadcastChannel`, dice mapping, hero merge – no Vue),
`src/stores/link.ts` (orchestration), `LinkRollPanel` / `LinkQuestionDialog` / `LinkOptions`.

## Project layout

```
src/
  domain/       attributes, talent catalog, character model, check rules (pure TS, tested)
  persistence/  versioned save format, import of the old app's data, JSON export/import
  engine/       3D dice: three.js + Rapier physics, cameras, sounds (no Vue)
  link/         Session Helper link: client, pairing, dice mapping, hero merge (no Vue)
  stores/       Pinia stores for characters, settings and the link
  components/   UI building blocks; DiceStage shows the engine's views
  views/        the four tabs
  background/   animated background (Web Worker + OffscreenCanvas)
  platform/     file dialogs (Tauri) vs. download/upload (browser)
src-tauri/      desktop shell (identifier com.pdtp.app – keep it, see below)
```

## Data from the old app (≤ 0.1.x)

On first start, the app imports characters and settings from the old version's storage and leaves the
old data in place. This only works because the desktop app keeps the identifier `com.pdtp.app` and
Tauri's default origin; changing either (or `useHttpsScheme` on Windows) would lose access to the old
data. Tauri warns that identifiers ending in `.app` are discouraged on macOS – that is expected here.

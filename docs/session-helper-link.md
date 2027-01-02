# Live link between the Session Helper and PDTP

An open Session Helper can ask an open PDTP to connect. While connected, any dice roll in the Session Helper can be thrown in PDTP, and the hero's values are kept in step. PDTP stays fully usable in between.

PDTP is a static page (or a desktop app, or a page on a phone), so both sides talk through the Session Helper's server. PDTP keeps one long request open; nothing is pushed.

```
Session Helper page --cookie--> Session Helper server <--bearer token-- PDTP
```

## State on the server
In memory only (the app runs as one process); a restart ends the link and PDTP shows it as ended. One link per user; a new one replaces the old one.

- **Pairing code**: 8 characters from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, valid 5 minutes, works once, belongs to the user who asked. A new code replaces that user's older one.
- **Link**: user, label of the PDTP instance, SHA-256 of its token, hero id or none, `version` (goes up with every change PDTP has to see), current roll, last outcome, `reset` counter, open proposal, time of the last contact.
- `connected` is true while a request from PDTP is open or its last contact is less than 15 s ago. A link without contact for 12 hours is dropped. Logging out, a changed or reset password and deleting the user drop the link.

## Pairing
1. The Session Helper page asks for a code and builds the link `<PDTP_URL>#/verbinden?server=<origin of the Session Helper>&code=<code>` (both parts URL-encoded; the fragment never reaches a server). `PDTP_URL` is a server setting, default `https://pyditn-web.de/dice/`.
2. It offers the link as a button (new window), to copy, and as a QR code.
3. PDTP opened with that link removes it from its address at once, then looks for another open PDTP in the same browser (`BroadcastChannel('pdtp:link')`). If there is one, that one takes the request and the new window says so and tries to close itself. Otherwise the new window takes it.
4. PDTP asks its user: address of the server, "Verbinden" or "Ablehnen". Never connects without that click.
5. On yes it calls `connect`. The token stays in `sessionStorage`: it survives a reload and ends with the window.
In the desktop app or an already open PDTP the copied link can be pasted under Optionen > Session Helper.

## Routes for the Session Helper page (cookie, `ready_user`)
Prefix `/api/dice-link`. JSON in and out. Errors as everywhere: status plus `{"detail": "<German sentence>"}`.

| Route | Body | Answer |
|---|---|---|
| `POST /pairing` | `{"character_id": 3 \| null, "server": "https://host"}` | `{"code", "url", "qr", "expires_in": 300}`; `qr` is a PNG data URL of `url` |
| `GET ""` | | status, see below |
| `DELETE ""` | | `{"status": "ok"}`; ends the link |
| `PUT /character` | `{"character_id": 3 \| null}` | status; the hero PDTP should follow (must belong to the user) |
| `PUT /session` | `{"session_id": 1 \| null}` | status; the session for throws made in PDTP itself |
| `POST /rolls` | roll, see below | `{"id": "<text>"}`; replaces an open roll. 409 without a link |
| `GET /rolls/{id}?wait=0..25` | | `{"status": "waiting" \| "rolling" \| "done" \| "failed" \| "cancelled", "values": [..] \| null, "error": "" }`; answers at once when the status is final, else when it changes from what it was when the request came in or after `wait` seconds |
| `POST /rolls/{id}/outcome` | `{"text": "QS 2", "tone": "good" \| "bad" \| "neutral"}` | `{"status": "ok"}`; what the roll meant, for PDTP to show |
| `DELETE /rolls/{id}` | | `{"status": "ok"}`; cancels an open roll |
| `POST /proposal` | | the hero after taking over PDTP's changes, same shape as `GET /api/characters/{id}` |
| `DELETE /proposal` | | `{"status": "ok"}`; rejects them, PDTP goes back to the values here |

Status:
```json
{"state": "none" | "connected" | "lost", "label": "PDTP im Browser", "character_id": 3, "session_id": 1, "pdtp_url": "https://pyditn-web.de/dice/",
 "proposal": null | {"character_id": 3, "changes": [{"area": "Talent", "name": "Klettern", "from": 5, "to": 7, "op": "talent"}]}}
```
`changes` has the shape of `dsa_core.pdtp.changes`; entries with `op` "hinweis" are left out. No other entries left means no proposal.

Roll:
```json
{"title": "Klettern", "subtitle": "Testheld", "dice": [{"sides": 20, "label": "MU (14)", "role": "attribute", "attribute": "MU"}]}
```
1 to 24 dice, `sides` 2 to 100, `role` one of `attribute`, `combat`, `damage`, `free`; `attribute` only with role `attribute`, one of MU KL IN CH FF GE KO KK. Texts are cut to 80 characters.

## Routes for PDTP (header `Authorization: Bearer <token>`)
Prefix `/api/dice-link/app`. Only these answer to other origins: `Access-Control-Allow-Origin: *`, no credentials, methods GET, POST, DELETE, headers Authorization, Content-Type, X-Requested-With, also on error answers; preflight 204 with `Access-Control-Max-Age: 600` and, when asked for, `Access-Control-Allow-Private-Network: true`. Requests other than GET carry `X-Requested-With: XMLHttpRequest` like everywhere. An unknown or ended token gives 401.

| Route | Body | Answer |
|---|---|---|
| `POST /connect` (no token) | `{"code": "ABCD2345", "label": "PDTP im Browser"}` | `{"token", "user": "<shown name>", "server": "DSA Session Helper"}`; 404 for a wrong or expired code |
| `GET /events?seen=<version>&hero=<rev>&wait=0..25` | | snapshot, see below, as soon as `version` differs from `seen`, else after `wait` seconds. `seen=0` answers at once |
| `POST /rolls/{id}` | `{"status": "rolling"}` or `{"values": [..]}` or `{"error": "<German sentence>"}` | `{"status": "ok"}`; 409 if that roll is no longer open; 400 if number or range of the values is wrong |
| `POST /character` | `{"key": "3", "character": <PDTP character>}` | `{"status": "ok"}`; the hero with the changes made in PDTP, `key` as in the snapshot; no difference clears the proposal. 409 when the link follows no hero or another one |
| `DELETE ""` | | `{"status": "ok"}`; PDTP ends the link |

Snapshot (always the whole state, so a lost answer does no harm):
```json
{"version": 12,
 "roll": null | {"id": "…", "title": "Klettern", "subtitle": "Testheld", "dice": [..]},
 "outcome": null | {"roll_id": "…", "text": "QS 2", "tone": "good"},
 "reset": 0,
 "throws": true,
 "table": null | {"id": 1, "name": "Die Furt", "status": "running"},
 "hero": null | {"rev": "a1b2c3", "key": "3", "character": <PDTP character> | null}}
```
`roll` is only there while it waits or is being thrown. `hero.character` is null when `rev` equals the `hero` parameter. `rev` is a hash of the exported values, so damage or conditions don't change it; the server notices a changed hero within about 2 s. Ids inside the exported character are stable: the same weapon has the same id every time.

## Throws made in PDTP itself
The user can also roll in PDTP without being asked. With `"throws": true` in the snapshot (servers before this feature leave it out) PDTP may send such throws:

`POST /app/throws`
```json
{"id": "<8 to 64 characters, chosen by PDTP>", "kind": "attack", "key": "3", "session_id": 1, "values": [7], "modifier": 2, "weapon": "<id from the snapshot>"}
```
| `kind` | Besides `id`, `key`, `values` | At the table |
|---|---|---|
| `attribute` | `attribute`, `modifier` | check on an attribute |
| `talent` | `talent` (PDTP's id), `modifier` | check on a talent |
| `attack` | `weapon`, `modifier` | attack; with a single opponent in the fight, on that one |
| `damage` | `weapon`, `attack` (id of the attack throw), `modifier` (on the TP) | damage of that attack; the game master applies it like any other hit |
| `critical` | `attack` | PDTP's extra W6, added to that damage while the hit is open. Where the session doubles critical damage, it is only shown |
| `free` | `sides` per die; no `key` needed | pool of dice; from a game master without a hero it is hidden from the players |

`modifier` is -20 to 20, plus makes it easier. Answer: `{"shown": true, "text": "Treffer (7 gegen 13) · Ziel Ork", "tone": "good" | "bad" | "neutral"}`; with `"shown": false` the text says why nothing was logged. Sending the same `id` again gives the same answer and logs nothing. 409 when `key` is not the linked hero, 400 for values, talents or weapons that don't fit.

- The Session Helper evaluates the dice itself, with its own rules, the hero as stored there and his conditions. Its result counts and can differ from PDTP's own; PDTP shows it below as "Am Spieltisch zählt".
- The selected session (`PUT /api/dice-link/session` with `{"session_id": 1}`) takes precedence. Only before a selection may the server infer the sole running session of the hero or GM. If the selection ends or becomes unavailable, `table` becomes null and throws stay private until the user picks a valid table.
- PDTP shows the destination beside the sharing switch and sends its id as `session_id` on each throw. The server checks this against the current destination. A stale id returns `shown: false`. Older servers omit `table` and older clients omit `session_id`.
- “Privater Testwurf” in the Session Helper is a single requested W6 through the roll channel. It returns an outcome only to PDTP and never records a session roll.
- A check that fits an open request of the game master answers it, once per hero.
- Damage without a target: the game master picks one at the event (`POST /api/sessions/{id}/rolls/{roll_id}/target` with `{"combatant_id": 5}`), then it is a hit like any other.
- PDTP asks the user: "Am Spieltisch zeigen" is on for checks of the linked hero and off for free rolls. "Manuelle Eingabe" is never sent.

## Reachability
PDTP calls the Session Helper from the browser, so both have to fit together: a PDTP page served over https reaches a Session Helper over https, but browsers block one over plain http (for `http://localhost` some allow it after asking). The Session Helper has to run as one process, because the link lives in its memory.

## Dice
PDTP owns W4, W6, W8, W10, W12, W20 and rolls a W100 as a tens die plus a W10. Other sizes come from the smallest of these (W100 last) whose sides are a multiple: value = ceil(face / (sides / wanted)); W3 from a W6, W2 from a W4, W50 from a W100. A size that fits none (W7) is answered with `error`. At most 6 physical dice per throw; more are thrown one after another, a W100 is never split.

## Hero
- Session Helper to PDTP: by itself. PDTP keeps the hero as an own entry (it never overwrites the user's other characters) and remembers the last values it got.
- PDTP to Session Helper: PDTP sends the hero after a change there; the player sees the list of changes in the Session Helper and takes it over or rejects it. Nothing is written without that click.
- Both changed: PDTP merges field by field. A field the user did not touch in PDTP follows the Session Helper; a touched one stays and is proposed.

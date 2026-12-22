---
name: whatsapp-autoreply-bot
description: >-
  Build, customize, test, or deploy a Node.js ESM + Baileys v7 WhatsApp auto-reply chatbot with 2-stage delayed interactive menus, photo product catalog, RFQ copy-form confirmation, admin auto-pause, restart-safe daily state, and optional Firebase Firestore chat logging. Use when creating a new business WhatsApp bot, adding interactive menus or catalog flows, wiring Firestore chat logs, or debugging Baileys v7/WhatsApp Desktop UI issues.
---

# WhatsApp Auto-Reply Bot Builder

Runbook for creating and maintaining a production-ready WhatsApp auto-reply & customer-service bot that runs alongside a human admin's WhatsApp phone using **Node.js `>= 20` (ESM)** and **`@whiskeysockets/baileys` v7**.

## 1. Collect Business Requirements

Before scaffolding or editing copy, confirm these inputs (extract from the company's website when a URL is provided):

- **Business identity & schedule:** company name, timezone (`Asia/Jakarta` default), operating days & hours, welcome text (work hours & after hours).
- **Menu options & content:** main menu buttons (e.g., product catalog, location/hours with Maps links, RFQ form).
- **Product catalog (if any):** categories, product specs, and verified public image URLs.
- **Database logging (optional):** whether to log customer/bot/admin messages to Firebase Cloud Firestore.

**Done when:** all business copy, schedule hours, and catalog URLs are sourced directly from the user or company website with zero placeholder company names.

## 2. Scaffold Project & Dependencies

Initialize a Node.js ESM project (`"type": "module"`) targeting Node `>= 20`:

```bash
npm install @whiskeysockets/baileys@^7.2.1 dotenv pino qrcode qrcode-terminal
# Add only when Firestore logging is requested:
npm install firebase-admin
```

Protect all runtime state and credentials in `.gitignore` before any `git add`:

```gitignore
node_modules/
.env
auth_info/
data/
qr.png
firebase-service-account.json
*firebase*adminsdk*.json
```

**Done when:** `package.json` uses ESM + Baileys v7 (`>= 7.2.1`, never legacy v6 which fails with `400 bad-request` on modern LID/USync), and `.gitignore` blocks every secret and session folder.

## 3. Implement Modular Architecture

Keep strict module boundaries so business logic stays 100% unit-testable offline. Read [`references/architecture-blueprint.md`](./references/architecture-blueprint.md) for the full file map, `daily-state.json` schema, 2-stage timer restoration, RFQ flow, Firestore schema, and PM2 config.

Core invariants to enforce in every build:

1. **Single source of truth for config (`src/config.js`):** read all `process.env` values here; align work hours across `src/config.js`, `menu.json`, and `README.md`; synchronize category names verbatim between `menu.json` and `catalog.json`.
2. **2-stage human-first flow (`src/message-handler.js`):**
   - Stage 1: send a brief welcome text after a natural typing delay (`composing` → sleep 2–3.5s → `paused`), persist `menuDueAt` in `data/daily-state.json`, and schedule the delayed menu timer (`MENU_DELAY_SECONDS`, default `120`).
   - Stage 2: send the interactive menu automatically only if the admin has not replied when the timer fires. Restore unfinished timers from `daily-state.json` on reconnect (`restorePendingMenuTimers`).
3. **Absolute `admin_paused` priority (`src/state.js`, `src/message-handler.js`):**
   - Track every bot-sent `key.id` in memory (`rememberBotMessage`) so bot echoes (`fromMe: true`) are ignored.
   - Any real manual admin reply (`fromMe: true`, not an echo, passes `isUserChatMessage`) cancels pending menu timers immediately and sets `status: 'admin_paused'` until `00:00` in the configured timezone.
   - Never let an in-flight `markBotReplied` overwrite `admin_paused`, and check `isAdminPaused` before every photo in a multi-photo loop.
4. **Private chats only (`src/filter.js`):** accept `@s.whatsapp.net` and `@lid` (prefer `remoteJidAlt` when LID carries a phone JID); ignore groups (`@g.us`), broadcasts (`@broadcast`), newsletters (`@newsletter`), protocol/reaction events, and stale messages. Reserve self-chat for `!testbot` and interactive self-testing.
5. **Non-blocking Firestore logging (`src/firebase-logger.js`, optional):**
   - Use Firebase Admin SDK (`firebase-admin`) with a local Service Account JSON so Firestore rules stay locked from public writes.
   - Degrade cleanly to a no-op logger when `FIREBASE_ENABLED=false` or the key file is missing.
   - Record every incoming customer message (before `admin_paused` early returns), every outgoing bot message, and every manual admin reply; skip self-test (`!testbot`) traffic.

**Done when:** all modules follow the boundaries in [`references/architecture-blueprint.md`](./references/architecture-blueprint.md) and zero `process.env` reads leak outside `src/config.js`.

## 4. Build Interactive Menus & Photo Catalog Safely

WhatsApp Web/Desktop silently hides or breaks several Baileys `nativeFlow` payloads that appear valid on mobile. Read [`references/baileys-ui-constraints.md`](./references/baileys-ui-constraints.md) before designing or modifying any interactive bubble, copy button, category selector, or photo flow.

Mandatory checks on every menu payload:

- Keep `quick_reply` buttons at **<= 10 per bubble**; wrap every interactive send in `sendWithFallback` with a numbered-text fallback.
- Send `cta_copy` (e.g., RFQ form copy button) in its own bubble, followed by a separate `Menu Utama` (`quick_reply`) bubble — never mix CTA and `quick_reply` in one bubble.
- Send product catalog photos as standard `{ image: buffer, caption }` messages with explicit `AbortController` fetch timeouts and a `600ms` inter-photo delay, followed by a separate `Menu Utama` button bubble.

**Done when:** every interactive menu and photo flow renders cleanly on both WhatsApp Mobile and WhatsApp Web/Desktop.

## 5. Verify, Run Safely, and Ship

1. **Offline automated tests (`npm test` using `node:test` + `node:assert/strict`):**
   - Use dummy phone numbers only (`6281111111111`) and temporary directories (`os.tmpdir()`) cleaned up in `finally`.
   - Test schedule boundaries, daily midnight reset, JID/message filters, 2-stage delayed menu, admin reply timer cancellation, restart timer restoration (`restorePendingMenuTimers`), `admin_paused` race safety, category photo delivery & download-failure fallback, RFQ submission confirmation, and mock `chatLogger` recording + safe no-op degradation.
2. **Single-instance execution:** stop any running `node index.js` process before starting a new one. Multiple concurrent processes on the same `auth_info/` trigger an infinite `kode: 440` (`connectionReplaced`) reconnect loop.
3. **Live verification:**
   - Run `npm start`; scan the terminal QR or generated `qr.png` via WhatsApp → *Perangkat Tertaut*.
   - Confirm `BOT AKTIF & TERHUBUNG ke WhatsApp (...)!` (and `[FIREBASE] Terhubung ke project ...` when enabled).
   - Verify end-to-end with `!testbot` in self-chat or a test message from a secondary phone.
   - If Firestore is enabled, verify a live write lands in the configured collection (`wa_chat_logs`).
4. **Git hygiene before push:** inspect `git status --short` to confirm `.env`, `auth_info/`, `data/`, `qr.png`, and `firebase-service-account.json` are untracked/ignored, then commit and push.

**Done when:** `npm test` passes 100%, live bot connects with zero `440` errors, no secret files are staged, and changes are pushed.

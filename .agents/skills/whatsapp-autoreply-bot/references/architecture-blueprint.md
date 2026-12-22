# Architecture Blueprint — WhatsApp Auto-Reply Bot

Reference layout, module contracts, state schemas, and deployment setup.

## Directory & Module Map

```text
├── index.js                 # Entrypoint: loads .env, prints startup banner, calls startBot()
├── menu.json                # Business greeting, menu buttons, RFQ template & confirmation copy
├── catalog.json             # Product categories, specs, and verified public image URLs
├── ecosystem.config.cjs     # PM2 24/7 config (instances: 1, autorestart: true)
├── .env.example             # Documented environment template
├── src/
│   ├── constants.js         # Frozen enums: CONTACT_STATUS, MENU_STAGE, MENU_OPTION_ID, CATEGORY_BUTTON_PREFIX
│   ├── config.js            # Sole process.env reader; validates schedule, menu.json, catalog.json, Firebase settings
│   ├── schedule.js          # Timezone-aware work-hours check via Intl.DateTimeFormat (never local OS clock)
│   ├── filter.js            # Pure JID/contact/self-chat/stale/protocol filters
│   ├── state.js             # Atomic daily-state.json persistence (write .tmp -> rename) + midnight reset
│   ├── menu.js              # Interactive payload builders, sendWithFallback, button/text/RFQ matcher
│   ├── catalog.js           # Category lookup, photo caption formatter, timeout-guarded image fetcher
│   ├── firebase-logger.js   # Optional non-blocking Cloud Firestore logger + createNoopChatLogger()
│   ├── message-handler.js   # Message orchestration, 2-stage timers, photo loop, RFQ flow, chat logging, self-test
│   └── bot.js               # Baileys socket lifecycle: QR, creds.update, reconnect, shutdown, timer restore
└── tests/
    └── bot-logic.test.js    # Fast, deterministic, 100% offline node:test suite
```

## Two-Stage State Schema (`data/daily-state.json`)

Reset automatically whenever `dateKey` (`YYYY-MM-DD` in `config.timezone`) rolls over past `00:00`:

```json
{
  "date": "2026-12-21",
  "contacts": {
    "6281111111111@s.whatsapp.net": {
      "status": "bot_replied",
      "mode": "JAM_KERJA",
      "menuStage": "pending_menu",
      "menuSent": false,
      "menuDueAt": "2026-12-21T02:02:00.000Z",
      "replyJid": "6281111111111@s.whatsapp.net",
      "displayName": "Sarah",
      "phoneNumber": "6281111111111",
      "updatedAt": "2026-12-21T02:00:00.000Z"
    }
  }
}
```

Key transitions:
1. **Stage 1 sent:** `markBotReplied(..., { menuStage: 'pending_menu', menuSent: false, menuDueAt, replyJid, displayName, phoneNumber })` — **must no-op if existing record is already `admin_paused`**.
2. **Stage 2 timer fires:** `markMenuSent(contactKey, now, 'main')` sets `menuSent: true`, `menuDueAt: null`, `menuStage: 'main'`.
3. **Restart recovery:** on `connection === 'open'`, call `restorePendingMenuTimers(sock)` which queries `getPendingMenuContacts(now)` (`status === 'bot_replied' && !menuSent && menuDueAt`) and schedules each remaining delay (`Math.max(0, Date.parse(menuDueAt) - now.getTime())`), deduplicated by `pendingMenuTimers.has(contactKey)`.
4. **Admin manual reply:** `cancelPendingMenuTimer(contactKey)` + `markAdminPaused(contactKey, now)` sets `status: 'admin_paused'`, `menuDueAt: null`.

## RFQ Copy-Form & Auto-Confirmation Pattern

1. In `menu.json`, give the RFQ option:
   - `reply`: full instructions + bullet template.
   - `copyButton`: `{ "text": "Salin Form RFQ", "code": "<clean template>" }` (renders as `cta_copy` in Bubble 1; `Menu Utama` renders in Bubble 2 after `300ms`).
   - `submittedReply`: thank-you confirmation text sent when the customer replies with the filled form.
2. In `src/menu.js`, `isRfqFormSubmission(plainText)` matches at least 2 RFQ field labels (case-insensitive regex, tolerating `-` or `•` bullets and edits) so normal chats never false-trigger.
3. When matched, `sendMenuSelectionReply` sends `submittedReply` + a `Menu Utama` button and transitions `menuStage` back to `main`.

## Firebase Cloud Firestore Chat Logging

Environment variables in `.env`:

```env
FIREBASE_ENABLED=false
FIREBASE_SERVICE_ACCOUNT_PATH=./firebase-service-account.json
FIREBASE_CHAT_COLLECTION=wa_chat_logs
```

Document schema written to `FIREBASE_CHAT_COLLECTION` (non-blocking, `text` capped at 4000 chars):

| Field | Values / Notes |
| :--- | :--- |
| `contactKey` | Normalized JID (`628xxx@s.whatsapp.net` or `@lid`) |
| `phoneNumber` | Digits-only phone number when available |
| `displayName` | WhatsApp `pushName` (letters required; empty for admin) |
| `direction` | `'incoming'` or `'outgoing'` |
| `senderRole` | `'customer'`, `'bot'`, or `'admin'` |
| `messageType` | `'text'`, `'button_click'`, `'interactive'`, `'image'`, `'media'` |
| `eventType` | `'customer_message'`, `'welcome_reply'`, `'auto_menu'`, `'menu_reply'`, `'product_photo'`, `'product_photo_fallback'`, `'rfq_confirmation'`, `'admin_reply'` |
| `text` | Message text, button label, interactive body, photo caption, or `'[Media]'` |
| `waMessageId` | WhatsApp `msg.key.id` |
| `dateKey` | `YYYY-MM-DD` in `config.timezone` |
| `createdAt` | `FieldValue.serverTimestamp()` |
| `createdAtIso` | ISO-8601 timestamp string |
| `meta` | Optional object (`mode`, `optionId`, `label`, `buttonId`, `categoryNumber`, `productTitle`, `imageUrl`) |

Activation steps for the user:
1. Enable **Cloud Firestore** in Firebase Console.
2. Open **Project Settings → Service Accounts → Generate new private key** to download the Admin SDK JSON.
3. Save as `firebase-service-account.json` in the project root (blocked by `.gitignore`).
4. Set `FIREBASE_ENABLED=true` in `.env` and restart the bot.

## VPS 24/7 Deployment (PM2)

Use `ecosystem.config.cjs` with `instances: 1`, `exec_mode: 'fork'`, `autorestart: true`, and `max_memory_restart: '300M'`:

```bash
npm install
pm2 start ecosystem.config.cjs
pm2 save
pm2 logs wa-autoreply-bot
```

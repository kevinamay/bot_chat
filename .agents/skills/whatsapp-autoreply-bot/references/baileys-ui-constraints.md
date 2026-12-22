# Baileys v7 & WhatsApp Desktop UI Constraints

Field-verified constraints for `@whiskeysockets/baileys` v7 (`^7.2.1`) across WhatsApp Mobile and WhatsApp Web/Desktop. Consult this before changing `menu.json`, `src/menu.js`, or product photo delivery.

## Protocol & Connection Guardrails

- **Require Baileys v7 (`>= 7.2.1`):** legacy Baileys v6 fails on `sendMessage` with `400 bad-request` due to modern WhatsApp LID/USync changes.
- **Single active process per `auth_info/`:** running two `node index.js` processes (or PM2 `instances > 1`) on the same session triggers `DisconnectReason.connectionReplaced` (`kode: 440`) in a reconnect loop. Always stop the previous process first.
- **LID normalization (`src/filter.js`):** incoming chats may arrive as `@lid` with the real phone JID in `msg.key.remoteJidAlt` (or `participantAlt`). Normalize device suffixes (`:12@s.whatsapp.net` → `@s.whatsapp.net`) and prefer `remoteJidAlt` when available so `daily-state.json` tracks one contact consistently.
- **Real-time messages only:** in `sock.ev.on('messages.upsert', ...)`, process only `upsert.type === 'notify'` so history sync (`append`) never triggers mass replies.
- **Anti-echo tracking:** store every sent `sent?.key?.id` in an in-memory map (pruned after ~5 minutes) and skip matching `msg.key.id` in the `fromMe: true` handler so bot replies never trigger `admin_paused`.

## Interactive Message Rules (Mobile + Desktop Compatible)

| Payload Pattern | WA Mobile | WA Web / Desktop | Verdict |
| :--- | :--- | :--- | :--- |
| `interactive.nativeFlow` with 1–10 `quick_reply` buttons | Works | Works | **Use** |
| `interactive.nativeFlow` with >10 `quick_reply` buttons (e.g., 15–16) | Works | Bubble hidden / dropped | **Avoid** — use a compact 2-button menu (`Input Kategori` + `Menu Utama`) and let the user type `1–N` |
| Mixing `cta_copy` and `quick_reply` in the same `nativeFlow.buttons` array | Unreliable | Bubble hidden (`mixed = true`) | **Split into 2 bubbles**: Bubble 1 has `cta_copy`, wait `300ms`, Bubble 2 has `Menu Utama` (`quick_reply`) |
| `single_select` list menu (`nativeFlow`) | Works | Shows *"Pesan ini tidak bisa dimuat. Buka pesan di telepon untuk melihatnya."* | **Avoid** when desktop users matter |
| `interactive.header.image` + `quick_reply` buttons | Works | Silently hidden on Desktop | **Avoid** — send standard `{ image: buffer, caption }` messages, then a separate `Menu Utama` button bubble |
| `galaxy_message` / `form_message` modal input fields | Requires official Meta WABA `flow_id` | Not supported on regular Baileys accounts | **Avoid** — use copyable text template (`cta_copy`) + automatic submission detection |

## Product Photo Delivery Rules

- Fetch images with an explicit `AbortController` timeout (e.g., `15_000 ms`) and verify `res.ok` + non-empty buffer.
- Send each product photo directly via `sock.sendMessage(jid, { image: buffer, caption })` with a `600 ms` delay between photos.
- Re-check `isAdminPaused(contactKey)` before every fetch and send so an admin stepping in aborts the remaining batch immediately.
- If all image downloads fail (`productsToPhoto.length > 0 && sentPhotoCount === 0`), send a clear text fallback linking to the web catalog instead of claiming photos were sent.
- Default `MAX_PHOTOS_PER_CATEGORY=0` sends every product photo in the chosen category; positive integers cap the count.

/**
 * Memastikan JID adalah chat pribadi (bukan grup, status/broadcast, atau channel).
 */
export function isPrivateChatJid(jid) {
  if (!jid || typeof jid !== 'string') return false;
  if (jid === 'status@broadcast') return false;
  if (jid.endsWith('@g.us')) return false;
  if (jid.endsWith('@broadcast')) return false;
  if (jid.endsWith('@newsletter')) return false;
  return jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid');
}

/**
 * Menghapus suffix device (:12) dari JID agar konsisten.
 */
export function normalizeJid(jid) {
  if (!jid || typeof jid !== 'string') return '';
  const [userPart, domain] = jid.split('@');
  if (!domain) return jid;
  const cleanUser = userPart.split(':')[0];
  return `${cleanUser}@${domain}`;
}

/**
 * Mengambil kunci kontak yang stabil untuk pencatatan harian.
 * Jika tersedia remoteJidAlt berupa nomor telepon (@s.whatsapp.net), prioritaskan itu.
 */
export function extractContactInfo(msg) {
  const rawJid = msg?.key?.remoteJid || '';
  const altJid = msg?.key?.remoteJidAlt || '';
  const normalizedRaw = normalizeJid(rawJid);
  const normalizedAlt = normalizeJid(altJid);

  const canonicalJid =
    normalizedAlt.endsWith('@s.whatsapp.net') ? normalizedAlt : normalizedRaw;

  const phoneNumber = canonicalJid.endsWith('@s.whatsapp.net')
    ? canonicalJid.split('@')[0].replace(/[^\d]/g, '')
    : '';

  return {
    replyJid: normalizedRaw,
    contactKey: canonicalJid,
    phoneNumber,
  };
}

/**
 * Mengecek apakah pesan termasuk chat ke nomor sendiri (Message Yourself).
 */
export function isSelfChat(contactInfo, ownIds) {
  if (!ownIds || ownIds.size === 0) return false;
  return (
    ownIds.has(contactInfo.contactKey) ||
    ownIds.has(contactInfo.replyJid) ||
    (contactInfo.phoneNumber && ownIds.has(contactInfo.phoneNumber))
  );
}

/**
 * Mengecek apakah pesan adalah pesan chat nyata dari pengirim
 * (bukan protocol sync, reaksi emoji, atau notifikasi sistem).
 */
export function isUserChatMessage(msg) {
  if (!msg || !msg.message) return false;
  if (msg.messageStubType) return false;

  const m = msg.message;
  const unwrapped =
    m.ephemeralMessage?.message ||
    m.viewOnceMessage?.message ||
    m.viewOnceMessageV2?.message ||
    m.viewOnceMessageV2Extension?.message ||
    m.documentWithCaptionMessage?.message ||
    m;

  if (!unwrapped || typeof unwrapped !== 'object') return false;

  const ignoredOnlyKeys = new Set([
    'protocolMessage',
    'reactionMessage',
    'senderKeyDistributionMessage',
    'messageContextInfo',
    'keepInChatMessage',
    'pollUpdateMessage',
    'encReactionMessage',
    'pinInChatMessage',
  ]);

  const keys = Object.keys(unwrapped);
  if (keys.length === 0) return false;

  return keys.some((key) => !ignoredOnlyKeys.has(key));
}

/**
 * Mengecek apakah pesan terlalu lama (misalnya hasil antrean lama saat reconnect).
 */
export function isStaleMessage(msg, maxAgeSeconds = 300, nowMs = Date.now()) {
  const ts = msg?.messageTimestamp;
  if (!ts) return false;
  const tsSeconds =
    typeof ts === 'number'
      ? ts
      : typeof ts === 'bigint'
        ? Number(ts)
        : typeof ts?.toNumber === 'function'
          ? ts.toNumber()
          : Number(ts);
  if (!Number.isFinite(tsSeconds) || tsSeconds <= 0) return false;
  const ageSeconds = (nowMs - tsSeconds * 1000) / 1000;
  return ageSeconds > maxAgeSeconds;
}

import { createFirebaseChatLogger } from './firebase-logger.js';
import { logInfo } from './message-handler.js';
import { getReplyForNow } from './schedule.js';
import { serializeBotSettings, updateBotSettings } from './config.js';
import { createAdminStore, resolveSessionSecret } from './admin-auth.js';
import { createInboxStore } from './inbox-store.js';
import { createWaAccountManager } from './wa-manager.js';
import { createApiServer } from './api-server.js';

export { createMessageHandler } from './message-handler.js';

export async function startBot(config, options = {}) {
  const { sendSelfTestOnConnect = false } = options;
  const log = (message) => logInfo(config, message);
  const chatLogger = createFirebaseChatLogger(config, { log });

  const inboxStore = chatLogger.db
    ? createInboxStore({
        db: chatLogger.db,
        collectionName: config.firebaseThreadsCollection,
        log,
      })
    : null;

  const waManager = createWaAccountManager({
    config,
    chatLogger,
    inboxStore,
    log,
    sendSelfTestOnConnect,
  });

  const botController = {
    getStatus() {
      const workReply = getReplyForNow(config, new Date());
      const accounts = waManager.listAccounts();
      const primary = waManager.getDefaultStatus() || accounts[0] || {
        state: 'connecting',
        connectedPhone: '',
        connectedName: '',
        qrDataUrl: '',
        qrUpdatedAt: null,
        lastDisconnectCode: null,
        startedAt: new Date().toISOString(),
      };
      return {
        ...primary,
        accounts,
        workMode: workReply.mode,
        inWorkHours: workReply.inWorkHours,
        firebaseEnabled: Boolean(chatLogger.enabled),
        firebaseCollection: chatLogger.collectionName || '',
        settings: serializeBotSettings(config),
      };
    },
    listAccounts: () => waManager.listAccounts(),
    addAccount: (label) => waManager.addAccount(label),
    switchAccount: (accountId = 'default') => waManager.switchAccount(accountId),
    reconnect: (accountId = 'default') => waManager.reconnectAccount(accountId),
    removeAccount: (accountId) => waManager.removeAccount(accountId),
    listContacts: () => waManager.listAllContacts(),
    resetContact: (contactKey, accountId = 'default') =>
      waManager.resetContact(contactKey, accountId),
    sendDashboardAdminReply: (accountId, payload) =>
      waManager.sendDashboardAdminReply(accountId, payload),
    getSettings: () => serializeBotSettings(config),
    updateSettings: (patch) => updateBotSettings(config, patch, { persistToEnv: true }),
  };

  let apiServer = null;
  if (config.apiEnabled) {
    if (!chatLogger.db) {
      log(
        '[API] Admin Dashboard API dilewati karena Firebase Firestore belum aktif (FIREBASE_ENABLED=true diperlukan untuk akun multi-admin & Shared Inbox).'
      );
    } else {
      const adminStore = createAdminStore({
        db: chatLogger.db,
        collectionName: config.firebaseAdminCollection,
        bootstrapUsername: config.bootstrapAdminUsername,
        bootstrapPassword: config.bootstrapAdminPassword,
        log,
      });
      await adminStore.ensureBootstrapAdmin();

      const sessionSecret = resolveSessionSecret(
        config.adminSessionSecret,
        config.sessionSecretFile
      );

      apiServer = createApiServer({
        config,
        adminStore,
        sessionSecret,
        botController,
        chatLogger,
        inboxStore,
        log,
      });

      await new Promise((resolve, reject) => {
        apiServer.once('error', reject);
        apiServer.listen(config.apiPort, config.apiHost, () => {
          apiServer.off('error', reject);
          log(
            `[API] Admin Dashboard API aktif di http://${config.apiHost}:${config.apiPort} (auth: ${adminStore.storageMode}, inbox: ${inboxStore.storageMode})`
          );
          resolve();
        });
      });
    }
  }

  let isShuttingDown = false;
  function shutdown() {
    if (isShuttingDown) return;
    isShuttingDown = true;
    log('Menghentikan bot dengan aman...');
    try {
      apiServer?.close();
    } catch {
      // abaikan
    }
    waManager
      .shutdownAll()
      .catch(() => {})
      .finally(() => process.exit(0));
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await waManager.startAll();
}

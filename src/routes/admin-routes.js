/**
 * Handler route autentikasi sesi aktif & CRUD manajemen multi-admin (khusus Super Admin).
 */
export async function handleAdminRoutes(ctx) {
  const { req, res, pathname, currentUser, adminStore, readJsonBody, sendJson, requireSuperAdmin, log } = ctx;

  if (req.method === 'GET' && pathname === '/api/auth/me') {
    sendJson(res, 200, { user: currentUser });
    return true;
  }

  if (pathname === '/api/admins' && req.method === 'GET') {
    requireSuperAdmin(currentUser);
    const admins = await adminStore.listAdmins();
    sendJson(res, 200, { storageMode: adminStore.storageMode, admins });
    return true;
  }

  if (pathname === '/api/admins' && req.method === 'POST') {
    requireSuperAdmin(currentUser);
    const body = await readJsonBody(req);
    const created = await adminStore.createAdmin(body);
    log(`[API] ${currentUser.username} menambah akun admin "${created.username}" (${created.role}).`);
    sendJson(res, 201, { admin: created });
    return true;
  }

  const adminIdMatch = /^\/api\/admins\/([^/]+)$/.exec(pathname);
  if (adminIdMatch) {
    requireSuperAdmin(currentUser);
    const targetId = decodeURIComponent(adminIdMatch[1]);

    if (req.method === 'PATCH') {
      const body = await readJsonBody(req);
      const updated = await adminStore.updateAdmin(targetId, body);
      if (updated.active === false && ctx.inboxStore?.releaseAllForAdmin) {
        await ctx.inboxStore.releaseAllForAdmin(targetId);
      }
      log(`[API] ${currentUser.username} memperbarui akun admin "${updated.username}".`);
      sendJson(res, 200, { admin: updated });
      return true;
    }

    if (req.method === 'DELETE') {
      await adminStore.deleteAdmin(targetId, currentUser.id);
      if (ctx.inboxStore?.releaseAllForAdmin) {
        await ctx.inboxStore.releaseAllForAdmin(targetId);
      }
      log(`[API] ${currentUser.username} menghapus akun admin id=${targetId}.`);
      sendJson(res, 200, { ok: true });
      return true;
    }
  }

  return false;
}

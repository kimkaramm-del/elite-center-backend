import { cookieCsrfIsValid, getRequestToken } from '../auth/request.js'
import { findSession, revokeSession } from '../auth/sessions.js'
import { jsonResponse } from '../security.js'

const notificationTypes = new Set(['announcement', 'marks', 'request', 'reward', 'schedule', 'tips'])
// SQLite expression producing a UUID-shaped ID for set-based inserts.
const newId = `lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2)
  || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))`
const noticeText = `'إعلان إداري جديد: ' || substr(a.text, 1, 150)`

export async function handleAnnouncementRoute(request, env) {
  const { pathname } = new URL(request.url)
  const readMatch = pathname.match(/^\/api\/notifications\/([\da-f-]{36})\/read$/i)
  const isAdminAction = request.method === 'POST' && pathname === '/api/admin/announcements'
  const isStudent = (request.method === 'GET' && ['/api/announcements', '/api/notifications'].includes(pathname)) ||
    (request.method === 'POST' && (pathname === '/api/notifications/read-section' || readMatch))
  if (!isAdminAction && !isStudent) return null

  const cookie = isAdminAction ? 'elite_admin_session' : 'elite_student_session'
  const token = getRequestToken(request, [cookie])
  const session = await findSession(env, token)
  if (session?.role !== (isAdminAction ? 'admin' : 'student')) {
    return fail(request, env, 'سجّل الدخول للمتابعة.', 401)
  }
  if (request.method === 'POST' && !cookieCsrfIsValid(request, env)) {
    return fail(request, env, 'تعذر التحقق من مصدر الطلب.', 403)
  }
  const now = new Date(typeof env.now === 'function' ? env.now() : Date.now()).toISOString()

  try {
    if (isAdminAction) return await manage(request, env, await readJson(request, 12_000), now)

    const owner = session.principalId
    const active = await env.DB.prepare('SELECT id FROM subscriptions WHERE id = ? AND active = 1')
      .bind(owner).first()
    if (!active) {
      await revokeSession(env, token)
      return fail(request, env, 'الاشتراك غير فعال.', 403)
    }

    if (request.method === 'GET') {
      // Students who subscribed after publication still get a notice for each live announcement.
      await env.DB.prepare(`
        INSERT INTO notifications (id, subscription_id, type, reference_id, text, created_at)
        SELECT ${newId}, ?, 'announcement', a.id, ${noticeText}, a.created_at
        FROM announcements a
        WHERE a.archived_at IS NULL AND NOT EXISTS (
          SELECT 1 FROM notifications n
          WHERE n.subscription_id = ? AND n.type = 'announcement' AND n.reference_id = a.id
        )
      `).bind(owner, owner).run()
      return pathname === '/api/announcements'
        ? await listAnnouncements(request, env, owner)
        : await listNotifications(request, env, owner)
    }

    if (readMatch) {
      const result = await env.DB.prepare(
        'UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND subscription_id = ?',
      ).bind(now, readMatch[1], owner).run()
      return result.meta?.changes > 0
        ? jsonResponse(request, env, { ok: true })
        : fail(request, env, 'الإشعار غير موجود.', 404)
    }

    const { type } = await readJson(request, 2_000)
    if (!notificationTypes.has(type)) return fail(request, env, 'قسم الإشعار غير صالح.', 400)
    await env.DB.prepare(
      'UPDATE notifications SET read_at = ? WHERE subscription_id = ? AND type = ? AND read_at IS NULL',
    ).bind(now, owner, type).run()
    return jsonResponse(request, env, { ok: true })
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof RangeError) {
      return fail(request, env, 'صيغة الطلب أو حجمه غير صالح.', 400)
    }
    throw error
  }
}

async function manage(request, env, payload, now) {
  const { action, id } = payload
  const text = typeof payload.text === 'string' ? payload.text.trim() : ''
  if (['publish', 'edit'].includes(action) && (!text || text.length > 2000)) {
    return fail(request, env, 'اكتب إعلاناً من 1 إلى 2000 حرف.', 400)
  }
  if (action === 'publish') {
    const announcementId = crypto.randomUUID()
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO announcements (id, text, published_by_admin_id, created_at) VALUES (?, ?, 'web-admin', ?)",
      ).bind(announcementId, text, now),
      env.DB.prepare(`
        INSERT INTO notifications (id, subscription_id, type, reference_id, text, created_at)
        SELECT ${newId}, s.id, 'announcement', a.id, ${noticeText}, a.created_at
        FROM subscriptions s, announcements a
        WHERE s.active = 1 AND a.id = ?
      `).bind(announcementId),
    ])
    return jsonResponse(request, env, { id: announcementId }, 201)
  }
  if (typeof id !== 'string' || !['archive', 'edit', 'delete'].includes(action)) {
    return fail(request, env, 'إجراء الإعلان غير صالح.', 400)
  }

  if (action === 'delete') {
    const [removed] = await env.DB.batch([
      env.DB.prepare('DELETE FROM announcements WHERE id = ?').bind(id),
      env.DB.prepare("DELETE FROM notifications WHERE type = 'announcement' AND reference_id = ?").bind(id),
    ])
    return changed(removed)
      ? jsonResponse(request, env, { ok: true })
      : fail(request, env, 'الإعلان غير موجود.', 404)
  }
  const statement = action === 'archive'
    ? env.DB.prepare('UPDATE announcements SET archived_at = ? WHERE id = ? AND archived_at IS NULL')
      .bind(now, id)
    : env.DB.prepare('UPDATE announcements SET text = ?, edited_at = ? WHERE id = ?').bind(text, now, id)
  return changed(await statement.run())
    ? jsonResponse(request, env, { ok: true })
    : fail(request, env, 'الإعلان غير موجود أو مؤرشف.', 404)
}

async function listAnnouncements(request, env, owner) {
  const { results } = await env.DB.prepare(`
    SELECT a.id, a.text, a.created_at, n.id AS notification_id, n.read_at
    FROM announcements a
    LEFT JOIN notifications n
      ON n.reference_id = a.id AND n.type = 'announcement' AND n.subscription_id = ?
    WHERE a.archived_at IS NULL
    ORDER BY a.created_at DESC
  `).bind(owner).all()
  return jsonResponse(request, env, {
    items: results.map((row) => ({
      id: row.id,
      text: row.text,
      createdAt: row.created_at,
      isRead: Boolean(row.read_at),
      notificationId: row.notification_id ?? '',
    })),
  })
}

async function listNotifications(request, env, owner) {
  const { results } = await env.DB.prepare(
    'SELECT * FROM notifications WHERE subscription_id = ? ORDER BY created_at DESC',
  ).bind(owner).all()
  const items = results.map((row) => ({
    id: row.id,
    type: row.type,
    text: row.text,
    referenceId: row.reference_id,
    createdAt: row.created_at,
    isRead: Boolean(row.read_at),
  }))
  return jsonResponse(request, env, { items, unreadCount: items.filter((item) => !item.isRead).length })
}

// D1 batch results carry meta.changes, like run().
function changed(result) {
  return (result?.meta?.changes ?? result?.changes ?? 0) > 0
}

async function readJson(request, maximumBytes) {
  const body = await request.text()
  if (new TextEncoder().encode(body).length > maximumBytes) throw new RangeError('Body too large.')
  const payload = JSON.parse(body)
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new SyntaxError('Body must be an object.')
  }
  return payload
}

function fail(request, env, error, status) {
  return jsonResponse(request, env, { error }, status)
}

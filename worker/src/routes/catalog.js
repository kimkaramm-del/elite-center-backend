import { cookieCsrfIsValid, getRequestToken } from '../auth/request.js'
import { findSession, revokeSession } from '../auth/sessions.js'
import { listNews, readCatalog, toggleNewsReaction } from '../db/catalog.js'
import { jsonResponse } from '../security.js'

export async function handleCatalogRoute(request, env) {
  const { pathname } = new URL(request.url)
  const reaction = request.method === 'POST' &&
    pathname.match(/^\/api\/news\/([\w-]{1,100})\/reaction$/)

  if (request.method === 'GET' && pathname === '/api/catalog') {
    return guard(request, env, 'تعذر قراءة كتالوج المركز.', async () =>
      jsonResponse(request, env, await readCatalog(env.DB)))
  }
  if (request.method === 'GET' && pathname === '/api/news') {
    return guard(request, env, 'تعذر قراءة الأخبار.', async () => {
      const session = await findSession(env, studentToken(request))
      const viewer = session?.role === 'student' && await isActive(env.DB, session.principalId)
        ? session.principalId
        : null
      return jsonResponse(request, env, { items: await listNews(env.DB, viewer) })
    })
  }
  if (reaction) {
    return guard(request, env, 'تعذر حفظ التفاعل.', () => react(request, env, reaction[1]))
  }
  return null
}

async function react(request, env, newsId) {
  const token = studentToken(request)
  const session = await findSession(env, token)
  if (session?.role !== 'student') {
    return jsonResponse(request, env, { error: 'سجّل الدخول للتفاعل مع الأخبار.' }, 401)
  }
  if (!cookieCsrfIsValid(request, env)) {
    return jsonResponse(request, env, { error: 'Request origin could not be verified.' }, 403)
  }
  if (!await isActive(env.DB, session.principalId)) {
    await revokeSession(env, token)
    return jsonResponse(request, env, { error: 'الاشتراك غير فعال.' }, 403)
  }
  const item = await env.DB.prepare('SELECT id FROM news_items WHERE id = ?').bind(newsId).first()
  if (!item) return jsonResponse(request, env, { error: 'الخبر غير موجود.' }, 404)
  const result = await toggleNewsReaction(env.DB, {
    newsId,
    subscriptionId: session.principalId,
    now: new Date(typeof env.now === 'function' ? env.now() : Date.now()).toISOString(),
  })
  return jsonResponse(request, env, result)
}

function studentToken(request) {
  return getRequestToken(request, ['elite_student_session'])
}

async function isActive(db, subscriptionId) {
  return Boolean(await db.prepare('SELECT id FROM subscriptions WHERE id = ? AND active = 1')
    .bind(subscriptionId).first())
}

async function guard(request, env, message, action) {
  try {
    return await action()
  } catch (error) {
    console.error('Catalog route failed:', error.message)
    return jsonResponse(request, env, { error: message }, 500)
  }
}

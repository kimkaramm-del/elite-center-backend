import { cookieCsrfIsValid, getRequestToken } from '../auth/request.js'
import { findSession } from '../auth/sessions.js'
import { validGradeCatalog } from '../catalog-validation.js'
import { readDashboard, replaceCatalog } from '../db/admin.js'
import { jsonResponse } from '../security.js'

const maximumCatalogBytes = 1_000_000

export async function handleAdminRoute(request, env) {
  const { pathname } = new URL(request.url)
  const isData = request.method === 'GET' && pathname === '/api/admin/data'
  const isCatalog = request.method === 'PUT' && pathname === '/api/admin/catalog'
  if (!isData && !isCatalog) return null

  // Administrators only for now; staff and teacher access is not migrated yet.
  const session = await findSession(env, getRequestToken(request, ['elite_admin_session']))
  if (session?.role !== 'admin') {
    return jsonResponse(request, env, { error: 'سجّل الدخول إلى لوحة الإدارة.' }, 401)
  }

  if (isData) return jsonResponse(request, env, await readDashboard(env.DB))

  if (!cookieCsrfIsValid(request, env)) {
    return jsonResponse(request, env, { error: 'تعذر التحقق من مصدر الطلب.' }, 403)
  }
  if (!String(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
    return jsonResponse(request, env, { error: 'يجب إرسال الطلب بصيغة JSON.' }, 415)
  }
  const body = await request.text()
  if (new TextEncoder().encode(body).length > maximumCatalogBytes) {
    return jsonResponse(request, env, { error: 'حجم الطلب أكبر من المسموح.' }, 413)
  }
  let catalog
  try {
    catalog = JSON.parse(body)
  } catch {
    return jsonResponse(request, env, { error: 'صيغة الطلب غير صحيحة.' }, 400)
  }
  if (!validGradeCatalog(catalog)) {
    return jsonResponse(request, env, { error: 'بيانات الكتالوج غير صالحة.' }, 400)
  }
  await replaceCatalog(env.DB, catalog)
  return jsonResponse(request, env, { ok: true })
}

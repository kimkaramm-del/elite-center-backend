import { jsonResponse, notImplementedResponse, responseHeaders } from './security.js'
import { handleAdminRoute } from './routes/admin.js'
import { handleAuthRoute } from './routes/auth.js'
import { handleCommunityRoute } from './routes/community.js'
import { handleSubscriptionRoute } from './routes/subscriptions.js'
import { handleAnnouncementRoute } from './routes/announcements.js'
import { handleRecordRoute } from './routes/records.js'
import { handleTeacherContentRoute } from './routes/teacher-content.js'
import { handleProfileRoute } from './routes/profile.js'
import { handleRewardRoute } from './routes/rewards.js'
import { handleAdminRewardsRoute, runScheduledRewards } from './routes/rewards-admin.js'
import { handleCatalogRoute } from './routes/catalog.js'
import { ImportValidationError, importD1Bundle } from './db/import.js'

export default {
  async scheduled(controller, env) {
    await runScheduledRewards(env, controller.scheduledTime)
  },

  async fetch(request, env) {
    const url = new URL(request.url)

    if (url.pathname === '/config.json') {
      if (request.method !== 'GET' ||
          env.ENVIRONMENT !== 'local' ||
          !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
        return jsonResponse(request, env, { error: 'Route not found.' }, 404)
      }

      const localApiUrl = localApiBaseUrl(env.API_BASE_URL)
      if (localApiUrl === null) {
        return jsonResponse(request, env, {
          error: 'Local API base URL must use HTTP on loopback.',
        }, 503)
      }

      return jsonResponse(request, env, {
        configVersion: 1,
        environment: 'staging',
        apiBaseUrl: localApiUrl,
        firebase: {},
        google: {},
        features: {
          studentLogin: true,
          teacherLogin: true,
          notifications: true,
        },
        cachePolicy: {
          ttlSeconds: 300,
          maxStaleSeconds: 2592000,
        },
        maintenanceMode: false,
      })
    }

    if (url.pathname === '/__local/import') {
      return handleLocalImport(request, env, url)
    }

    if (request.method === 'OPTIONS') {
      const requestOrigin = request.headers.get('origin')
      const headers = responseHeaders(request, env)

      if (requestOrigin && !headers.has('access-control-allow-origin')) {
        return jsonResponse(request, env, { error: 'Origin not allowed.' }, 403)
      }

      headers.set('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
      headers.set('access-control-allow-headers', 'Authorization, Content-Type, X-Elite-CSRF')
      headers.set('access-control-max-age', '600')
      return new Response(null, { status: 204, headers })
    }

    if (request.method === 'GET' && url.pathname === '/api/health') {
      return jsonResponse(request, env, { ok: true })
    }

    const adminRewardsResponse = await handleAdminRewardsRoute(request, env)
    if (adminRewardsResponse) return adminRewardsResponse

    const adminResponse = await handleAdminRoute(request, env)
    if (adminResponse) return adminResponse

    const subscriptionResponse = await handleSubscriptionRoute(request, env)
    if (subscriptionResponse) return subscriptionResponse

    const announcementResponse = await handleAnnouncementRoute(request, env)
    if (announcementResponse) return announcementResponse

    const recordResponse = await handleRecordRoute(request, env)
    if (recordResponse) return recordResponse

    const teacherContentResponse = await handleTeacherContentRoute(request, env)
    if (teacherContentResponse) return teacherContentResponse

    const profileResponse = await handleProfileRoute(request, env)
    if (profileResponse) return profileResponse

    const rewardResponse = await handleRewardRoute(request, env)
    if (rewardResponse) return rewardResponse

    const authResponse = await handleAuthRoute(request, env)
    if (authResponse) return authResponse

    const communityResponse = await handleCommunityRoute(request, env)
    if (communityResponse) return communityResponse

    const catalogResponse = await handleCatalogRoute(request, env)
    if (catalogResponse) return catalogResponse

    return notImplementedResponse(request, env)
  },
}

function localApiBaseUrl(value) {
  if (typeof value !== 'string' || value.length === 0) return null
  let url
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username || url.password) {
    return null
  }
  return url.origin
}

async function handleLocalImport(request, env, url) {
  if (request.method !== 'POST') {
    return jsonResponse(request, env, { error: 'Route not found.' }, 404)
  }
  if (env.ENVIRONMENT !== 'local' ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      request.headers.has('origin')) {
    return jsonResponse(request, env, { error: 'Route not found.' }, 404)
  }

  let bundle
  try {
    bundle = await readJsonBody(request, 8_000_000)
  } catch (error) {
    const status = error instanceof RangeError ? 413 : 400
    return jsonResponse(request, env, { error: status === 413 ? 'Import bundle is too large.' : 'Invalid import bundle.' }, status)
  }

  try {
    if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle) ||
        !Array.isArray(bundle.photos)) {
      throw new ImportValidationError('Photo data is invalid.')
    }
    if (bundle.photos.length > 0) {
      throw new ImportValidationError('Profile photo imports are deferred.')
    }
    bundle.photos = bundle.photos.map((photo) => {
      if (!photo || typeof photo !== 'object' ||
          typeof photo.bytes_base64 !== 'string' ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(photo.bytes_base64)) {
        throw new ImportValidationError('Photo data is invalid.')
      }
      let binary
      try {
        binary = atob(photo.bytes_base64)
      } catch {
        throw new ImportValidationError('Photo data is invalid.')
      }
      const bytes = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
      return { ...photo, bytes }
    })
    const result = await importD1Bundle(env.DB, bundle)
    return jsonResponse(request, env, { ok: true, ...result })
  } catch (error) {
    if (!(error instanceof ImportValidationError)) throw error
    return jsonResponse(request, env, { error: error.message }, 400)
  }
}

async function readJsonBody(request, maximumBytes) {
  const declaredLength = Number(request.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > maximumBytes) {
    throw new RangeError('Request body exceeds the allowed size.')
  }
  if (!request.body) throw new SyntaxError('Request body is missing.')

  const reader = request.body.getReader()
  const chunks = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maximumBytes) {
      await reader.cancel()
      throw new RangeError('Request body exceeds the allowed size.')
    }
    chunks.push(value)
  }

  const body = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return JSON.parse(new TextDecoder().decode(body))
}

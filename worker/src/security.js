const securityHeaders = {
  'cache-control': 'no-store',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
}

export function responseHeaders(request, env) {
  const headers = new Headers(securityHeaders)
  const requestOrigin = request.headers.get('origin')

  if (requestOrigin) {
    headers.set('vary', 'Origin')
    const allowedOrigins = String(env.CORS_ORIGINS ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean)

    if (allowedOrigins.includes(requestOrigin)) {
      headers.set('access-control-allow-origin', requestOrigin)
      headers.set('access-control-allow-credentials', 'true')
      headers.set('access-control-expose-headers', 'Accept-Ranges, Content-Range, Content-Length')
      headers.set('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
      headers.set('access-control-allow-headers', 'Authorization, Content-Type, X-Elite-CSRF')
    }
  }

  return headers
}

export function jsonResponse(request, env, body, status = 200) {
  const headers = responseHeaders(request, env)
  headers.set('content-type', 'application/json; charset=utf-8')
  return new Response(JSON.stringify(body), { status, headers })
}

export function notImplementedResponse(request, env) {
  return jsonResponse(request, env, { error: 'Route not implemented.' }, 501)
}

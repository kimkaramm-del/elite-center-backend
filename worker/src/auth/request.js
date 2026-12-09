export function getRequestToken(request, cookieNames) {
  const bearer = request.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1]
  if (bearer) return bearer
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const [name, ...value] = part.trim().split('=')
    if (cookieNames.includes(name)) return value.join('=')
  }
  return ''
}

export function cookieCsrfIsValid(request, env) {
  const hasCookieAuth = request.headers.has('cookie') &&
    !request.headers.get('authorization')?.match(/^Bearer\s+\S+$/i)
  if (!hasCookieAuth) return true
  const origin = request.headers.get('origin')
  const allowedOrigins = String(env.CORS_ORIGINS ?? '').split(',').map((item) => item.trim())
  return request.headers.get('x-elite-csrf') === '1' &&
    request.headers.get('sec-fetch-site') === 'same-origin' &&
    Boolean(origin && allowedOrigins.includes(origin))
}

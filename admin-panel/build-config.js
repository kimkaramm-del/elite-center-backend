const productionApiHost = 'elite-center-backend.onrender.com'

export function resolveAdminBuildConfig(environment) {
  const buildEnvironment = environment.APP_ENV || 'production'
  if (!['production', 'staging'].includes(buildEnvironment)) {
    throw new Error('APP_ENV must be production or staging.')
  }

  const apiBaseUrl = environment.API_BASE_URL
  if (!apiBaseUrl) {
    throw new Error('API_BASE_URL must be set for the admin site build.')
  }

  let apiUrl
  try {
    apiUrl = new URL(apiBaseUrl)
  } catch {
    throw new Error('API_BASE_URL must be a valid URL.')
  }
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(apiUrl.hostname)
  if (!['http:', 'https:'].includes(apiUrl.protocol) ||
      apiUrl.protocol !== 'https:' && !isLoopback ||
      apiUrl.username || apiUrl.password) {
    throw new Error('API_BASE_URL must use HTTPS except for localhost development.')
  }
  if (buildEnvironment === 'staging' && apiUrl.hostname === productionApiHost) {
    throw new Error('A staging admin build must not target the production API.')
  }

  return {
    environment: buildEnvironment,
    apiBaseUrl: apiUrl.origin,
  }
}

export function createRuntimeConfigScript(config) {
  return `window.ELITE_ADMIN_CONFIG = Object.freeze(${JSON.stringify({
    apiBaseUrl: config.apiBaseUrl,
  })});\n`
}

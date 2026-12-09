import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const file = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'remote-config', 'config.json')
const raw = await readFile(file, 'utf8')
let config

try {
  config = JSON.parse(raw)
} catch (error) {
  throw new Error(`Invalid JSON in ${file}: ${error.message}`)
}

const required = [
  'configVersion',
  'environment',
  'apiBaseUrl',
  'firebase',
  'google',
  'features',
  'cachePolicy',
  'maintenanceMode',
]
for (const field of required) {
  if (!(field in config)) throw new Error(`Missing required field: ${field}`)
}
if (!Number.isInteger(config.configVersion) || config.configVersion < 1) {
  throw new Error('configVersion must be a positive integer')
}
if (!['production', 'staging', 'development'].includes(config.environment)) {
  throw new Error('environment is invalid')
}

let apiUrl
try {
  apiUrl = new URL(config.apiBaseUrl)
} catch {
  throw new Error('apiBaseUrl is not a valid URL')
}
if (config.environment === 'production' && apiUrl.protocol !== 'https:' && apiUrl.hostname !== 'localhost') {
  throw new Error('Production apiBaseUrl must use HTTPS')
}

for (const field of ['projectId', 'apiKey', 'appId', 'messagingSenderId', 'storageBucket']) {
  if (!(field in config.firebase) || typeof config.firebase[field] !== 'string') {
    throw new Error(`Missing Firebase field: firebase.${field}`)
  }
}
for (const field of ['studentLogin', 'teacherLogin', 'notifications']) {
  if (!(field in config.features) || typeof config.features[field] !== 'boolean') {
    throw new Error(`Missing feature field: features.${field}`)
  }
}
if (!Number.isInteger(config.cachePolicy?.ttlSeconds) || config.cachePolicy.ttlSeconds < 30) {
  throw new Error('cachePolicy.ttlSeconds must be at least 30')
}
if (!Number.isInteger(config.cachePolicy?.maxStaleSeconds) || config.cachePolicy.maxStaleSeconds < 300) {
  throw new Error('cachePolicy.maxStaleSeconds must be at least 300')
}
if (typeof config.maintenanceMode !== 'boolean') {
  throw new Error('maintenanceMode must be boolean')
}
if ('google' in config && (typeof config.google !== 'object' || typeof config.google.serverClientId !== 'string')) {
  throw new Error('google.serverClientId must be a string')
}

console.log(`Validated ${file}`)

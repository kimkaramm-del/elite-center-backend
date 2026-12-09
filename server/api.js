import { createServer } from 'node:http'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCommunityStore } from './community-store.js'
import { inspectMarksWorkbook } from './marks-import.js'
import { initializeRuntimeData, migrateLegacyData } from './runtime-data.js'
import { createSqliteStore } from './sqlite-store.js'
import {
  createWorkerBridge,
  hashAccessCode,
  matchesAccessCode,
  parseWorkerBridgeKeys,
} from './worker-bridge.js'
import { createAdminApi } from './admin-api.js'
import { FirebaseConfigurationError, FirebaseIdentityError, verifyGoogleIdentityToken } from './firebase-auth.js'
import { sendFirebasePush } from './firebase-messaging.js'
import { googleStudentRegistrationState } from './google-student-registration.js'
import { calculateRewardSummary, emptyRewards, validRewardMonth } from './rewards.js'

const serverDirectory = dirname(fileURLToPath(import.meta.url))
const projectDirectory = resolve(serverDirectory, '..')
const dataDirectory = resolve(process.env.ELITE_DATA_DIR ?? serverDirectory)
const dataStore = createSqliteStore(resolve(dataDirectory, 'elite-center.sqlite'))
const communityStore = createCommunityStore(dataStore)
const studentPhotosPath = resolve(dataDirectory, 'student-photos')
let workerBridge
const registrationRateLimits = new Map()
const codeVerificationRateLimits = new Map()
const googleAuthRateLimits = new Map()
const rewardMutationRateLimits = new Map()
const studentAccessSessions = new Map()
let studentSessionsWriteQueue = Promise.resolve()
const registrationRateWindowMs = 15 * 60 * 1000
const rewardMutationWindowMs = 10 * 60 * 1000
const rateLimitMapMaximumEntries = 10_000

function trustedClientAddress(request) {
  if (process.env.TRUST_PROXY === 'true') {
    const forwarded = request.headers['x-forwarded-for']
    if (typeof forwarded === 'string' && forwarded.trim()) {
      return forwarded.split(',')[0].trim()
    }
  }
  return request.socket.remoteAddress ?? 'unknown'
}

function pruneRateLimitMap(map, windowMs, now = Date.now()) {
  for (const [key, timestamps] of map) {
    const recent = Array.isArray(timestamps)
      ? timestamps.filter((timestamp) => now - timestamp < windowMs)
      : []
    if (recent.length) map.set(key, recent)
    else map.delete(key)
  }
  if (map.size > rateLimitMapMaximumEntries) {
    const excess = map.size - rateLimitMapMaximumEntries
    const keys = map.keys()
    for (let index = 0; index < excess; index += 1) {
      const entry = keys.next()
      if (entry.done) break
      map.delete(entry.value)
    }
  }
}

const rateLimitCleanup = setInterval(() => {
  const now = Date.now()
  pruneRateLimitMap(registrationRateLimits, registrationRateWindowMs, now)
  pruneRateLimitMap(codeVerificationRateLimits, registrationRateWindowMs, now)
  pruneRateLimitMap(googleAuthRateLimits, registrationRateWindowMs, now)
  pruneRateLimitMap(rewardMutationRateLimits, rewardMutationWindowMs, now)
}, 60_000)
rateLimitCleanup.unref()
const studentSessionDurationMs = 6 * 60 * 60 * 1000
const maximumStudentPhotoBytes = 1_500_000
const flutterAppOrigins = new Set(['https://localhost'])

async function loadLocalEnvironment() {
  if (process.env.ELITE_SKIP_DOTENV === 'true') return
  try {
    const contents = await readFile(resolve(projectDirectory, '.env'), 'utf8')
    for (const line of contents.split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/)
      if (!match || process.env[match[1]]) continue
      process.env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2')
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

async function readRawBody(request, maximumBytes) {
  const contentLength = Number(request.headers['content-length'] ?? 0)
  if (Number.isFinite(contentLength) && contentLength > maximumBytes) {
    throw new RangeError('Request body exceeds the allowed size.')
  }
  const chunks = []
  let byteLength = 0
  for await (const chunk of request) {
    byteLength += chunk.length
    if (byteLength > maximumBytes) throw new RangeError('Request body exceeds the allowed size.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function readCatalog() {
  return dataStore.get('catalog', {})
}

async function saveCatalog(catalog) {
  dataStore.set('catalog', catalog)
}

async function normalizeCatalogGradeOptions() {
  const catalog = await readCatalog()
  if (!catalog || typeof catalog !== 'object' || !Array.isArray(catalog.grades)) return
  catalog.settings ??= {}
  if (!Array.isArray(catalog.settings.studyTips)) catalog.settings.studyTips = []
  if (!Number.isFinite(Number(catalog.settings.streakAttendanceTargetDays))) catalog.settings.streakAttendanceTargetDays = 7
  if (!Number.isFinite(Number(catalog.settings.streakStudyTargetCount))) catalog.settings.streakStudyTargetCount = 3
  if (!Number.isFinite(Number(catalog.settings.streakRewardSYP))) catalog.settings.streakRewardSYP = 0
  catalog.grades = catalog.grades.filter((grade) => Number(grade.id) !== 7)
  for (const grade of catalog.grades) {
    if (!Array.isArray(grade.schedule)) grade.schedule = []
  }
  const scientific = catalog.grades.find((grade) => Number(grade.id) === 12)
  if (scientific) {
    scientific.name = 'البكالوريا العلمي'
    scientific.title = 'البكالوريا العلمي'
  }
  if (!catalog.grades.some((grade) => Number(grade.id) === 13)) {
    catalog.grades.push({
      id: 13,
      name: 'البكالوريا الأدبي',
      title: 'البكالوريا الأدبي',
      stage: 'المرحلة الثانوية',
      schedule: [],
      subjects: [
        { id: 'ar', name: 'اللغة العربية', teachers: [], price: 35, currency: '$' },
        { id: 'lit', name: 'الأدب والنصوص', teachers: [], price: 35, currency: '$' },
        { id: 'en', name: 'اللغة الإنجليزية', teachers: [], price: 35, currency: '$' },
        { id: 'fr', name: 'اللغة الفرنسية', teachers: [], price: 30, currency: '$' },
        { id: 'his', name: 'التاريخ', teachers: [], price: 35, currency: '$' },
        { id: 'geo', name: 'الجغرافيا', teachers: [], price: 35, currency: '$' },
        { id: 'phi', name: 'الفلسفة', teachers: [], price: 35, currency: '$' },
      ],
    })
  }
  await saveCatalog(catalog)
}

async function readRegistrationRequests() {
  const requests = dataStore.get('requests', [])
  return Array.isArray(requests) ? requests : []
}

async function saveRegistrationRequests(requests) {
  dataStore.set('requests', requests)
}

async function readStaffAccounts() {
  const payload = dataStore.get('staffAccounts', { accounts: [] })
  return { accounts: Array.isArray(payload.accounts) ? payload.accounts : [] }
}

function generateAccessCode() {
  return `ELITE-${randomBytes(16).toString('hex').toUpperCase()}`
}

function googleAuthRateLimitExceeded(request) {
  const clientAddress = trustedClientAddress(request)
  const now = Date.now()
  const recentAttempts = (googleAuthRateLimits.get(clientAddress) ?? [])
    .filter((timestamp) => now - timestamp < registrationRateWindowMs)
  if (recentAttempts.length >= 20) {
    googleAuthRateLimits.set(clientAddress, recentAttempts)
    return true
  }
  recentAttempts.push(now)
  googleAuthRateLimits.set(clientAddress, recentAttempts)
  return false
}

function rewardMutationRateLimitExceeded(subscriptionId, action, maximum) {
  const key = `${action}:${subscriptionId}`
  const now = Date.now()
  const recent = (rewardMutationRateLimits.get(key) ?? [])
    .filter((timestamp) => now - timestamp < rewardMutationWindowMs)
  if (recent.length >= maximum) {
    rewardMutationRateLimits.set(key, recent)
    return true
  }
  recent.push(now)
  rewardMutationRateLimits.set(key, recent)
  return false
}

let subscriptionReadQueue = Promise.resolve()

async function readSubscriptions() {
  const currentRead = subscriptionReadQueue.then(readSubscriptionsFromDisk)
  subscriptionReadQueue = currentRead.then(() => undefined, () => undefined)
  return currentRead
}

async function readSubscriptionsFromDisk() {
  const payload = dataStore.get('subscriptions', { codes: [] })
  const subscriptions = { codes: Array.isArray(payload.codes) ? payload.codes : [] }
  let needsSave = false
  for (const entry of subscriptions.codes) {
    if (!entry.id) {
      entry.id = randomUUID()
      needsSave = true
    }
    if (typeof entry.code === 'string') {
      const legacyCode = entry.code.trim().toUpperCase()
      delete entry.code
      if (/^[A-Z0-9-]{12,64}$/.test(legacyCode)) {
        Object.assign(entry, await hashAccessCode(legacyCode))
      } else {
        entry.active = false
      }
      needsSave = true
    } else if (!/^[a-f0-9]{32}$/.test(entry.codeSalt ?? '') || !/^[a-f0-9]{128}$/.test(entry.codeHash ?? '')) {
      if (entry.active !== false) {
        entry.active = false
        needsSave = true
      }
    }
  }
  if (needsSave) await saveSubscriptions(subscriptions)
  return subscriptions
}

async function saveSubscriptions(subscriptions) {
  const safeSubscriptions = {
    codes: subscriptions.codes.map(({ code: _code, ...entry }) => entry),
  }
  dataStore.set('subscriptions', safeSubscriptions)
}

function readRewards() {
  const stored = dataStore.get('rewards', emptyRewards())
  const defaults = emptyRewards()
  return {
    ...defaults,
    ...stored,
    settings: { ...defaults.settings, ...stored.settings },
    assignments: Array.isArray(stored.assignments) ? stored.assignments : [],
    submissions: Array.isArray(stored.submissions) ? stored.submissions : [],
    referrals: Array.isArray(stored.referrals) ? stored.referrals : [],
    referralCodes: Array.isArray(stored.referralCodes) ? stored.referralCodes : [],
    adjustments: Array.isArray(stored.adjustments) ? stored.adjustments : [],
    statements: Array.isArray(stored.statements) ? stored.statements : [],
    closedMonths: Array.isArray(stored.closedMonths) ? stored.closedMonths : [],
  }
}

function updateRewards(mutator) {
  return dataStore.update('rewards', emptyRewards(), (stored) => {
    const defaults = emptyRewards()
    Object.assign(stored, {
      ...defaults,
      ...stored,
      settings: { ...defaults.settings, ...stored.settings },
    })
    for (const key of ['settingsHistory', 'assignments', 'submissions', 'referrals', 'referralCodes', 'adjustments', 'statements', 'closedMonths']) {
      if (!Array.isArray(stored[key])) stored[key] = []
    }
    return mutator(stored)
  })
}

function expireUnclaimedRewardStatements() {
  const now = Date.now()
  const current = readRewards()
  const policy = current.settings.unclaimedPolicy
  if (!['forfeit', 'invoice-credit'].includes(policy) ||
      !current.statements.some((statement) =>
        statement.status === 'approved' && statement.approvedAt &&
        now - Date.parse(statement.approvedAt) >= 30 * 24 * 60 * 60 * 1000)) return 0
  return updateRewards((rewards) => {
    let updated = 0
    for (const statement of rewards.statements) {
      if (statement.status !== 'approved' || !statement.approvedAt ||
          now - Date.parse(statement.approvedAt) < 30 * 24 * 60 * 60 * 1000) continue
      statement.status = policy === 'forfeit' ? 'expired' : 'credited'
      statement.payment = {
        method: policy === 'invoice-credit' ? 'invoice-credit' : 'forfeit',
        amount: statement.amount,
        paidAt: new Date(now).toISOString(),
        paidBy: 'system',
        reason: 'تطبيق سياسة الرصيد غير المستلم بعد 30 يوماً.',
      }
      rewards.adjustments.push({
        id: randomUUID(),
        subscriptionId: statement.subscriptionId,
        currency: 'audit',
        amount: 0,
        reason: `انتهاء مهلة استلام كشف ${statement.month}: ${statement.status}.`,
        createdAt: new Date(now).toISOString(),
        createdBy: 'system',
      })
      updated += 1
    }
    return updated
  })
}

async function closeRewardMonth(month, closedBy) {
  const now = new Date()
  const currentMonth = now.toISOString().slice(0, 7)
  if (!validRewardMonth(month) || month >= currentMonth) {
    return { status: 400, error: 'لا يمكن إغلاق شهر غير مكتمل.' }
  }
  const previousMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
    .toISOString().slice(0, 7)
  if (month === previousMonth && now.getUTCDate() <= 3) {
    return { status: 409, error: 'تستمر مراجعة المعلم والإدارة حتى اليوم الثالث قبل إصدار الكشف.' }
  }
  const existing = readRewards()
  if (!existing.settingsConfigured) {
    return { status: 409, error: 'أدخل قواعد توزيع المكافآت قبل إغلاق الشهر.' }
  }
  if (existing.closedMonths.includes(month) || existing.statements.some((item) => item.month === month)) {
    return { status: 409, error: 'أُغلق كشف هذا الشهر مسبقاً.' }
  }
  const [attendance, community, subscriptions] = await Promise.all([
    Promise.resolve(dataStore.get('attendance', { records: [] })),
    communityStore.read(),
    readSubscriptions(),
  ])
  const openedAt = new Date().toISOString()
  const reviewUntil = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString()
  const statements = subscriptions.codes.filter((item) =>
    item.active !== false && Boolean(item.gradeId || item.grade || item.requestId)).map((item) => {
    const summary = calculateRewardSummary({
      month,
      subscriptionId: item.id,
      attendance: attendance.records ?? [],
      marks: community.marks,
      rewards: existing,
      subscription: item,
    })
    return {
      id: randomUUID(),
      month,
      subscriptionId: item.id,
      studentName: item.studentName ?? 'طالب',
      amount: summary.winnerAccount.earned,
      points: summary.points,
      metrics: summary.metrics,
      status: 'review',
      openedAt,
      reviewUntil,
      objection: null,
      closedBy,
    }
  })
  const closed = updateRewards((rewards) => {
    if (rewards.closedMonths.includes(month) ||
        rewards.statements.some((item) => item.month === month)) return false
    rewards.closedMonths.push(month)
    rewards.statements.push(...statements)
    return true
  })
  return closed
    ? { status: 201, count: statements.length, reviewUntil }
    : { status: 409, error: 'أُغلق كشف هذا الشهر مسبقاً.' }
}

async function runRewardJobs() {
  expireUnclaimedRewardStatements()
  const now = new Date()
  if (now.getUTCDate() <= 3) return
  const previousMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
  const month = previousMonth.toISOString().slice(0, 7)
  const result = await closeRewardMonth(month, 'system')
  if (![201, 409].includes(result.status)) {
    throw new Error(result.error ?? 'تعذر إغلاق الشهر السابق.')
  }
}

function findSessionSubscription(subscriptions, session) {
  return subscriptions.codes.find((entry) =>
    entry.id === session.subscriptionId &&
    String(entry.email ?? '').toLowerCase() === session.email &&
    entry.active !== false
  ) ?? null
}

async function findAccessCodeSubscription(subscriptions, code, email) {
  for (const entry of subscriptions.codes) {
    if (String(entry.email ?? '').toLowerCase() !== email || entry.active === false) continue
    if (await matchesAccessCode(code, entry)) return entry
  }
  return null
}

async function revokeStudentSessions(subscriptionId) {
  let didRevoke = false
  for (const [token, session] of studentAccessSessions) {
    if (session.subscriptionId === subscriptionId) {
      await revokeStudentSession(token)
      didRevoke = true
    }
  }
  if (didRevoke) await persistStudentSessions()
}

async function revokeTeacherSessions(uid) {
  let didRevoke = false
  for (const [token, session] of studentAccessSessions) {
    if (session.role === 'teacher' && session.teacherUid === uid) {
      await revokeStudentSession(token)
      didRevoke = true
    }
  }
  if (didRevoke) await persistStudentSessions()
}

async function readNewsReactions() {
  const payload = dataStore.get('newsReactions', { reactions: {} })
  return payload.reactions && typeof payload.reactions === 'object' ? payload.reactions : {}
}

async function saveNewsReactions(reactions) {
  dataStore.set('newsReactions', { reactions })
}

async function readStudentProfiles() {
  const payload = dataStore.get('studentProfiles', { profiles: {} })
  return payload.profiles && typeof payload.profiles === 'object' ? payload.profiles : {}
}

async function saveStudentProfiles(profiles) {
  dataStore.set('studentProfiles', { profiles })
}

async function readFirebaseStudentLinks() {
  const payload = dataStore.get('firebaseStudentLinks', { users: {} })
  const users = Object.create(null)
  if (payload.users && typeof payload.users === 'object' && !Array.isArray(payload.users)) {
    Object.assign(users, payload.users)
  }
  return users
}

async function saveFirebaseStudentLinks(users) {
  dataStore.set('firebaseStudentLinks', { users })
}

function readNotificationDevices() {
  const payload = dataStore.get('notificationDevices', { devices: [] })
  return { devices: Array.isArray(payload.devices) ? payload.devices : [] }
}

function saveNotificationDevices(devices) {
  dataStore.set('notificationDevices', { devices })
}

function savePendingNotificationDevice(requestId, fid) {
  const { devices } = readNotificationDevices()
  const filtered = devices.filter((device) => device.fid !== fid)
  filtered.push({ fid, requestId, subscriptionId: null, updatedAt: new Date().toISOString() })
  saveNotificationDevices(filtered)
}

async function pushStudentNotification({
  subscriptionIds = [],
  requestId,
  subscriptionIdForRequest,
  removeRequestDevices = false,
  title,
  body,
  data,
}) {
  const { devices } = readNotificationDevices()
  const matching = devices.filter((device) =>
    subscriptionIds.includes(device.subscriptionId) || device.requestId === requestId)
  const result = await sendFirebasePush(matching.map((device) => device.fid), { title, body, data })
  const invalidFids = new Set(result.invalidFids)
  const updated = devices
    .filter((device) => !invalidFids.has(device.fid) &&
      !(removeRequestDevices && device.requestId === requestId))
    .map((device) => device.requestId === requestId && subscriptionIdForRequest
      ? { ...device, requestId: null, subscriptionId: subscriptionIdForRequest, updatedAt: new Date().toISOString() }
      : device)
  saveNotificationDevices(updated)
}

async function unlinkFirebaseStudent(subscriptionId) {
  const links = await readFirebaseStudentLinks()
  let changed = false
  for (const [uid, link] of Object.entries(links)) {
    if (link.subscriptionId !== subscriptionId) continue
    delete links[uid]
    changed = true
  }
  if (changed) await saveFirebaseStudentLinks(links)
}

async function readTeacherProfiles() {
  const payload = dataStore.get('teacherProfiles', { teachers: {} })
  const teachers = Object.create(null)
  if (payload.teachers && typeof payload.teachers === 'object' && !Array.isArray(payload.teachers)) {
    Object.assign(teachers, payload.teachers)
  }
  return teachers
}

async function saveTeacherProfiles(teachers) {
  dataStore.set('teacherProfiles', { teachers })
}

function parseStudentPhoto(dataUrl) {
  if (typeof dataUrl !== 'string') return null
  const match = dataUrl.match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/)
  if (!match) return null
  const buffer = Buffer.from(match[2], 'base64')
  if (!buffer.length || buffer.length > maximumStudentPhotoBytes) return null
  const isPng = match[1] === 'png' && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  const isJpeg = match[1] === 'jpeg' && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
  const isWebp = match[1] === 'webp' && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP'
  if (!isPng && !isJpeg && !isWebp) return null
  let dimensions
  if (isPng && buffer.length >= 24) {
    dimensions = { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
  } else if (isJpeg) {
    let offset = 2
    while (offset + 4 < buffer.length) {
      if (buffer[offset] !== 0xff) break
      const marker = buffer[offset + 1]
      const segmentLength = buffer.readUInt16BE(offset + 2)
      if (segmentLength < 2 || offset + 2 + segmentLength > buffer.length) break
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        dimensions = { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) }
        break
      }
      offset += 2 + segmentLength
    }
  } else if (isWebp && buffer.length >= 25) {
    const format = buffer.toString('ascii', 12, 16)
    if (format === 'VP8X' && buffer.length >= 30) {
      dimensions = {
        width: 1 + buffer.readUIntLE(24, 3),
        height: 1 + buffer.readUIntLE(27, 3),
      }
    } else if (format === 'VP8L' && buffer[20] === 0x2f) {
      dimensions = {
        width: 1 + (((buffer[22] & 0x3f) << 8) | buffer[21]),
        height: 1 + (((buffer[24] & 0x0f) << 10) | (buffer[23] << 2) | ((buffer[22] & 0xc0) >> 6)),
      }
    } else if (format === 'VP8 ' && buffer.length >= 30 && buffer[23] === 0x9d && buffer[24] === 0x01 && buffer[25] === 0x2a) {
      dimensions = {
        width: buffer.readUInt16LE(26) & 0x3fff,
        height: buffer.readUInt16LE(28) & 0x3fff,
      }
    }
  }
  if (!dimensions || !dimensions.width || !dimensions.height ||
      dimensions.width > 4096 || dimensions.height > 4096 ||
      dimensions.width * dimensions.height > 16_777_216) return null
  return { buffer, extension: isPng ? 'png' : isJpeg ? 'jpg' : 'webp', mimeType: `image/${match[1]}` }
}

function studentProfileResponse(profile, subscription, photoDataUrl = '', performance = {}) {
  return {
    email: subscription.email,
    name: profile.displayName ?? subscription.studentName ?? '',
    phone: profile.contactPhone ?? subscription.phone ?? '',
    grade: subscription.grade ?? 'البكالوريا',
    programType: 'center',
    subjects: subscription.subjectNames ?? [],
    photoDataUrl,
    ...performance,
  }
}

function teacherLearningContent(catalog) {
  return {
    studyTips: Array.isArray(catalog.settings?.studyTips) ? catalog.settings.studyTips : [],
    schedule: (Array.isArray(catalog.grades) ? catalog.grades : []).flatMap((grade) =>
      (Array.isArray(grade.schedule) ? grade.schedule : []).map((item) => ({
        ...item,
        gradeId: grade.id,
        gradeTitle: grade.title,
      }))),
  }
}

function normalizeTeacherLearningContent(payload, catalog) {
  if (
    !payload ||
    typeof payload !== 'object' ||
    Array.isArray(payload) ||
    Object.keys(payload).length === 0 ||
    Object.keys(payload).some((key) => !['studyTips', 'schedule'].includes(key)) ||
    !Array.isArray(catalog.grades) ||
    !catalog.settings ||
    typeof catalog.settings !== 'object' ||
    Array.isArray(catalog.settings)
  ) return null

  const studyTips = []
  if (Object.hasOwn(payload, 'studyTips')) {
    if (!Array.isArray(payload.studyTips) || payload.studyTips.length > 300) return null
    for (const tip of payload.studyTips) {
    if (typeof tip === 'string') {
      const text = tip.trim()
      if (!text || text.length > 1000) return null
      studyTips.push(text)
      continue
    }
    if (!tip || typeof tip !== 'object' || Array.isArray(tip) ||
        Object.keys(tip).some((key) => !['title', 'text', 'message'].includes(key))) return null
    const title = typeof tip.title === 'string' ? tip.title.trim() : ''
    const text = typeof tip.text === 'string'
      ? tip.text.trim()
      : typeof tip.message === 'string' ? tip.message.trim() : ''
    if (!text || title.length > 100 || text.length > 1000) return null
    studyTips.push({ ...(title ? { title } : {}), text })
    }
  }

  const gradesById = new Map(catalog.grades.map((grade) => [Number(grade.id), grade]))
  const schedule = []
  if (Object.hasOwn(payload, 'schedule')) {
    if (!Array.isArray(payload.schedule) || payload.schedule.length > 2000) return null
    for (const item of payload.schedule) {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      Object.keys(item).some((key) =>
        !['gradeId', 'subject', 'day', 'time', 'teacher'].includes(key)) ||
      !Number.isInteger(item.gradeId) ||
      !gradesById.has(item.gradeId)
    ) return null
    const subject = typeof item.subject === 'string' ? item.subject.trim() : ''
    const day = typeof item.day === 'string' ? item.day.trim() : ''
    const time = typeof item.time === 'string' ? item.time.trim() : ''
    const teacher = typeof item.teacher === 'string' ? item.teacher.trim() : ''
    if (
      !subject || subject.length > 100 ||
      !day || day.length > 40 ||
      !time || time.length > 40 ||
      teacher.length > 100
    ) return null
    schedule.push({ gradeId: item.gradeId, subject, day, time, teacher })
    }
  }

  return {
    ...(Object.hasOwn(payload, 'studyTips') ? { studyTips } : {}),
    ...(Object.hasOwn(payload, 'schedule') ? { schedule } : {}),
  }
}

function calculateStudentPerformance(subscription, subscriptions, attendanceRecords, marks) {
  const normalize = (value) => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('ar')
  const activeStudents = subscriptions.codes.filter((item) => item.active !== false)
  function scoreFor(item, subjectName = null) {
    const attendance = attendanceRecords.filter((record) =>
      record.studentId === item.id &&
      (!subjectName || normalize(record.subject) === normalize(subjectName)) &&
      ['present', 'late', 'absent', 'excused'].includes(record.status))
    const held = attendance.filter((record) => ['present', 'late', 'absent'].includes(record.status))
    const attendanceScore = held.length
      ? held.filter((record) => ['present', 'late'].includes(record.status)).length / held.length
      : 0
    const studentMarks = marks.filter((mark) =>
      mark.subscriptionId === item.id &&
      (!subjectName || normalize(mark.subject) === normalize(subjectName)))
    const marksScore = studentMarks.length
      ? studentMarks.reduce((total, mark) => {
        const maxScore = Number(mark.maxScore)
        const score = Number(mark.score)
        return total + (Number.isFinite(maxScore) && maxScore > 0 && Number.isFinite(score)
          ? Math.min(1, Math.max(0, score / maxScore))
          : 0)
      }, 0) / studentMarks.length
      : 0
    return attendanceScore * 0.5 + marksScore * 0.5
  }
  function rankedPercentile(cohort, subjectName = null) {
    if (cohort.length < 2) {
      return { performancePercentile: null, performanceRank: null, instituteSize: cohort.length }
    }
    const ranked = cohort
      .map((item) => ({ id: item.id, score: scoreFor(item, subjectName) }))
      .sort((left, right) => right.score - left.score || left.id.localeCompare(right.id))
    const rankIndex = ranked.findIndex((item) => item.id === subscription.id)
    if (rankIndex < 0) {
      return { performancePercentile: null, performanceRank: null, instituteSize: cohort.length }
    }
    const rank = rankIndex + 1
    return {
      performancePercentile: Math.max(0, Math.round(100 * (cohort.length - rank) / cohort.length)),
      performanceRank: rank,
      instituteSize: cohort.length,
    }
  }

  const instituteRank = rankedPercentile(activeStudents)
  const subjects = [...new Set([
    ...(Array.isArray(subscription.subjectNames) ? subscription.subjectNames : []),
  ].map(normalize).filter(Boolean))]
  const performanceBySubject = subjects.map((subjectName) => {
    const cohort = activeStudents.filter((item) =>
      (Array.isArray(item.subjectNames) ? item.subjectNames : [])
        .map(normalize).includes(subjectName))
    const actualName = (Array.isArray(subscription.subjectNames) ? subscription.subjectNames : [])
      .find((name) => normalize(name) === subjectName) ?? subjectName
    return {
      subject: actualName,
      ...rankedPercentile(cohort.length ? cohort : activeStudents, actualName),
    }
  })

  const attendanceByDate = new Map()
  for (const record of attendanceRecords) {
    if (record.studentId !== subscription.id || !record.date) continue
    if (['present', 'late', 'excused', 'absent'].includes(record.status)) {
      const previous = attendanceByDate.get(record.date)
      if (!previous || record.status === 'present' || record.status === 'late') {
        attendanceByDate.set(record.date, record.status)
      }
    }
  }
  let attendanceStreak = 0
  const attendanceDates = [...attendanceByDate.entries()].sort((left, right) => right[0].localeCompare(left[0]))
  for (const [, status] of attendanceDates) {
    if (['present', 'late', 'excused'].includes(status)) attendanceStreak += 1
    else break
  }
  const studentMarks = marks
    .filter((mark) => mark.subscriptionId === subscription.id)
    .sort((left, right) => String(right.date).localeCompare(String(left.date)))
  let studyStreak = 0
  for (const mark of studentMarks) {
    const maxScore = Number(mark.maxScore)
    const score = Number(mark.score)
    if (Number.isFinite(maxScore) && maxScore > 0 && Number.isFinite(score) &&
        score / maxScore >= .95) studyStreak += 1
    else break
  }
  return {
    performancePercentile: instituteRank.performancePercentile,
    performanceRank: instituteRank.performanceRank,
    instituteSize: instituteRank.instituteSize,
    performanceBySubject,
    attendanceStreak,
    studyStreak,
    studyStreakThreshold: 95,
  }
}

async function readJsonBody(request, maximumBytes = 12_000) {
  const contentLength = Number(request.headers['content-length'] ?? 0)
  if (Number.isFinite(contentLength) && contentLength > maximumBytes) {
    throw new RangeError('حجم الطلب أكبر من المسموح.')
  }
  const chunks = []
  let byteLength = 0
  for await (const chunk of request) {
    byteLength += chunk.length
    if (byteLength > maximumBytes) throw new RangeError('حجم الطلب أكبر من المسموح.')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function getAccessToken(request, _requestUrl) {
  const authorization = request.headers.authorization ?? ''
  const headerToken = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : ''
  if (headerToken) return headerToken
  const cookie = request.headers.cookie ?? ''
  const sessionCookie = cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith('elite_student_session='))
  if (!sessionCookie) return ''
  try {
    return decodeURIComponent(sessionCookie.slice('elite_student_session='.length))
  } catch {
    return ''
  }
}

function studentSessionId(token) {
  return createHash('sha256').update(token).digest('hex')
}

async function persistStudentSessions() {
  const sessions = {
    sessions: [...studentAccessSessions.entries()].map(([id, session]) => ({ id, ...session })),
  }
  const write = studentSessionsWriteQueue.then(() => dataStore.set('studentSessions', sessions))
  studentSessionsWriteQueue = write.catch(() => {})
  await write
}

async function loadStudentSessions() {
  const payload = dataStore.get('studentSessions', { sessions: [] })
  const sessions = Array.isArray(payload.sessions) ? payload.sessions : []
  for (const session of sessions) {
    const validBase = /^[a-f0-9]{64}$/.test(session.id ?? '') &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(session.email ?? '') &&
      Number.isFinite(session.expiresAt) && session.expiresAt > Date.now()
    if (validBase && session.role === 'teacher' &&
        /^[A-Za-z0-9_.:-]{1,128}$/.test(session.teacherUid ?? '')) {
      studentAccessSessions.set(session.id, {
        role: 'teacher',
        teacherUid: session.teacherUid,
        email: session.email,
        expiresAt: session.expiresAt,
      })
    } else if (validBase && /^[a-f0-9-]{36}$/.test(session.subscriptionId ?? '')) {
      studentAccessSessions.set(session.id, {
        subscriptionId: session.subscriptionId,
        email: session.email,
        expiresAt: session.expiresAt,
      })
    }
  }
}

async function revokeStudentSession(token) {
  if (!token) return
  if (studentAccessSessions.delete(studentSessionId(token))) await persistStudentSessions()
}

function studentSessionCookie(token, request, clear = false) {
  const secure = Boolean(request.socket.encrypted) ||
    process.env.TRUST_PROXY === 'true' && request.headers['x-forwarded-proto'] === 'https'
  return `elite_student_session=${clear ? '' : encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${clear ? 0 : Math.floor(studentSessionDurationMs / 1000)}${secure ? '; Secure' : ''}`
}

async function issueAccessSession(request, response, session) {
  const sessionToken = randomBytes(32).toString('base64url')
  const expiresAt = Date.now() + studentSessionDurationMs
  studentAccessSessions.set(studentSessionId(sessionToken), { ...session, expiresAt })
  await persistStudentSessions()
  const isFlutterClient = flutterAppOrigins.has(request.headers.origin)
  if (!isFlutterClient) response.setHeader('set-cookie', studentSessionCookie(sessionToken, request))
  return {
    sessionToken: isFlutterClient ? sessionToken : undefined,
    expiresAt,
  }
}

function requiresCookieCsrfValidation(request) {
  const authorization = request.headers.authorization ?? ''
  const hasBearerToken = /^Bearer\s+\S+$/i.test(authorization)
  const hasBearerHeader = /^Bearer\s*$/i.test(authorization)
  const hasSessionCookie = (request.headers.cookie ?? '').split(';').some((part) => part.trim().startsWith('elite_student_session='))
  if (hasBearerToken || !hasSessionCookie || !['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return false
  return (!hasBearerHeader && request.headers['x-elite-csrf'] !== '1') ||
    !request.headers.origin ||
    request.headers['sec-fetch-site'] !== 'same-origin'
}

function getValidAccessSession(token) {
  const id = studentSessionId(token)
  const session = studentAccessSessions.get(id)
  if (!session) return null
  if (session.expiresAt <= Date.now()) {
    studentAccessSessions.delete(id)
    void persistStudentSessions().catch((error) => {
      console.error('Failed to persist expired student session cleanup:', error.message)
    })
    return null
  }
  return session
}

async function authenticateStudentRequest(request, requestUrl) {
  const token = getAccessToken(request, requestUrl)
  const session = getValidAccessSession(token)
  if (!session) return { error: { status: 401, message: 'سجّل الدخول للوصول إلى مساحة الطالب.' } }
  const subscriptions = await readSubscriptions()
  const subscription = findSessionSubscription(subscriptions, session)
  if (!subscription) {
    await revokeStudentSession(token)
    return { error: { status: 403, message: 'الاشتراك غير فعال.' } }
  }
  return { token, session, subscription }
}

async function authenticateCommunityRequest(request, requestUrl) {
  const token = getAccessToken(request, requestUrl)
  const session = getValidAccessSession(token)
  if (!session) return { error: { status: 401, message: 'سجّل الدخول للوصول إلى الموجز.' } }
  if (session.role === 'teacher') {
    const teachers = await readTeacherProfiles()
    const teacher = teachers[session.teacherUid]
    if (!teacher || teacher.active !== true || teacher.email !== session.email) {
      await revokeStudentSession(token)
      return { error: { status: 403, message: 'حساب الأستاذ غير معتمد أو موقوف.' } }
    }
    return {
      token,
      session,
      role: 'teacher',
      ownerId: `teacher:${session.teacherUid}`,
      author: {
        studentName: teacher.displayName,
        grade: teacher.specialty || 'أستاذ',
        role: 'teacher',
        isTeacher: true,
        isVerified: true,
        teacherUid: session.teacherUid,
      },
    }
  }
  const authenticated = await authenticateStudentRequest(request, requestUrl)
  if (authenticated.error) return authenticated
  const { subscription } = authenticated
  return {
    ...authenticated,
    role: 'student',
    ownerId: subscription.id,
    author: {
      studentName: String(subscription.studentName ?? 'طالب').slice(0, 100),
      grade: String(subscription.grade ?? '').slice(0, 100),
      role: 'student',
      isVerified: true,
    },
  }
}

function accountRequestResponse(accountRequest) {
  return {
    id: accountRequest.id,
    status: accountRequest.status,
    statusMessage: accountRequest.statusMessage,
    gradeTitle: accountRequest.gradeTitle,
    programType: 'center',
    subjects: accountRequest.subjectNames,
    createdAt: accountRequest.createdAt,
  }
}

function communityAuthorResponse(author, teachers = null) {
  const { teacherUid, ...safeAuthor } = author ?? {}
  const teacher = teacherUid ? teachers?.[teacherUid] : null
  const hasCurrentTeacherProfile = teacherUid && teachers !== null
  const isTeacher = safeAuthor.role === 'teacher' && safeAuthor.isTeacher === true &&
    (!hasCurrentTeacherProfile || teacher?.active === true)
  return {
    ...safeAuthor,
    ...(isTeacher && teacher ? {
      studentName: teacher.displayName,
      grade: teacher.specialty || 'أستاذ',
    } : {}),
    isTeacher,
    isVerified: isTeacher || author?.role !== 'teacher',
  }
}

function jsonResponse(response, statusCode, payload) {
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    'strict-transport-security': 'max-age=31536000; includeSubDomains',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
  })
  response.end(JSON.stringify(payload))
}

const adminApi = createAdminApi({
  readJsonBody,
  jsonResponse,
  readCatalog,
  saveCatalog,
  readRegistrationRequests,
  saveRegistrationRequests,
  readSubscriptions,
  saveSubscriptions,
  readStaffAccounts,
  hashAccessCode,
  matchesAccessCode,
  generateAccessCode,
  revokeStudentSessions,
  readTeacherProfiles,
  saveTeacherProfiles,
  revokeTeacherSessions,
  unlinkFirebaseStudent,
  communityStore,
  inspectMarksWorkbook,
  pushStudentNotification,
  readRewards,
  updateRewards,
  closeRewardMonth,
  readAttendance: async () => dataStore.get('attendance', { records: [] }),
  updateAttendance: (mutator) => dataStore.update('attendance', { records: [] }, mutator),
})

const apiServer = createServer(async (request, response) => {
  const requestUrl = new URL(request.url, 'http://127.0.0.1')
  if (requestUrl.pathname.startsWith('/__internal/worker-bridge/')) {
    if (request.headers.origin || requestUrl.search) {
      return jsonResponse(response, 404, { error: 'Route not found.' })
    }
    let body
    try {
      body = await readRawBody(request, 64_000)
    } catch (error) {
      return jsonResponse(response, error instanceof RangeError ? 413 : 400, {
        error: error instanceof RangeError ? 'Request is too large.' : 'Request body is invalid.',
      })
    }
    if (!workerBridge) {
      return jsonResponse(response, 503, { error: 'Bridge is unavailable.' })
    }
    const result = await workerBridge.handle({
      method: request.method,
      path: requestUrl.pathname,
      headers: request.headers,
      body,
    })
    return jsonResponse(response, result.status, result.body)
  }
  const origin = request.headers.origin
  const configuredOrigins = (process.env.CORS_ORIGINS ?? '').split(',').map((value) => value.trim()).filter(Boolean)
  const developmentOrigins = process.env.NODE_ENV === 'production'
    ? []
    : ['http://localhost:5173', 'http://127.0.0.1:5173']
  const allowedOrigins = new Set([
    ...flutterAppOrigins,
    ...developmentOrigins,
    ...configuredOrigins,
  ])
  if (origin && allowedOrigins.has(origin)) {
    response.setHeader('access-control-allow-origin', origin)
    response.setHeader('access-control-allow-methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS')
    response.setHeader('access-control-allow-headers', 'Authorization, Content-Type, Range, X-Elite-CSRF')
    response.setHeader('access-control-allow-credentials', 'true')
    response.setHeader('access-control-max-age', '600')
    response.setHeader('access-control-expose-headers', 'Accept-Ranges, Content-Range, Content-Length')
    response.setHeader('vary', 'Origin')
  }
  if (request.method === 'OPTIONS') {
    response.writeHead(origin && !allowedOrigins.has(origin) ? 403 : 204)
    return response.end()
  }
  if (requestUrl.pathname.startsWith('/api/admin/') || requestUrl.pathname.startsWith('/api/staff/')) {
    await adminApi.handle(request, response, requestUrl, allowedOrigins)
    return
  }
  if (requiresCookieCsrfValidation(request)) {
    return jsonResponse(response, 403, { error: 'تعذر التحقق من مصدر الطلب.' })
  }
  if ((request.method === 'GET' || request.method === 'HEAD') && requestUrl.pathname === '/config.json') {
    try {
      const contents = await readFile(resolve(projectDirectory, 'remote-config', 'config.json'), 'utf8')
      JSON.parse(contents)
      response.setHeader('content-type', 'application/json; charset=utf-8')
      response.setHeader('cache-control', 'public, max-age=60, stale-while-revalidate=300')
      response.setHeader('x-content-type-options', 'nosniff')
      response.writeHead(200)
      return response.end(request.method === 'HEAD' ? undefined : contents)
    } catch (error) {
      console.error('Unable to serve remote config:', error)
      return jsonResponse(response, 500, { error: 'تعذر قراءة إعدادات التطبيق.' })
    }
  }
  if (request.method === 'GET' && requestUrl.pathname === '/api/health') {
    return jsonResponse(response, 200, { ok: true })
  }
  if (request.method === 'GET' && requestUrl.pathname === '/api/catalog') {
    try {
      const catalog = await readCatalog()
      delete catalog.digitalCourses
      return jsonResponse(response, 200, catalog)
    } catch {
      return jsonResponse(response, 500, { error: 'تعذر قراءة كتالوج المركز.' })
    }
  }
  if (request.method === 'GET' && requestUrl.pathname === '/api/news') {
    try {
      const catalog = await readCatalog()
      const reactions = await readNewsReactions()
      let viewerEmail = ''
      const session = getValidAccessSession(getAccessToken(request, requestUrl))
      if (session) {
        const subscriptions = await readSubscriptions()
        if (findSessionSubscription(subscriptions, session)) viewerEmail = session.email
      }
      const publicNews = Array.isArray(catalog.news) ? [...catalog.news] : []
      const items = publicNews.map((item) => {
        const likes = Array.isArray(reactions[item.id]) ? reactions[item.id] : []
        return { ...item, reactionCount: likes.length, isLiked: viewerEmail ? likes.includes(viewerEmail) : false }
      })
      return jsonResponse(response, 200, { items })
    } catch {
      return jsonResponse(response, 500, { error: 'تعذر قراءة الأخبار.' })
    }
  }
  const newsReactionMatch = request.method === 'POST' && requestUrl.pathname.match(/^\/api\/news\/([\w-]+)\/reaction$/)
  if (newsReactionMatch) {
    try {
      const token = getAccessToken(request, requestUrl)
      const session = getValidAccessSession(token)
      if (!session) return jsonResponse(response, 401, { error: 'سجّل الدخول للتفاعل مع الأخبار.' })
      const subscriptions = await readSubscriptions()
      if (!findSessionSubscription(subscriptions, session)) {
        await revokeStudentSession(token)
        return jsonResponse(response, 403, { error: 'الاشتراك غير فعال.' })
      }
      const catalog = await readCatalog()
      if (!(catalog.news ?? []).some((item) => item.id === newsReactionMatch[1])) return jsonResponse(response, 404, { error: 'الخبر غير موجود.' })
      const reactions = await readNewsReactions()
      const likes = Array.isArray(reactions[newsReactionMatch[1]]) ? reactions[newsReactionMatch[1]] : []
      const existingIndex = likes.indexOf(session.email)
      if (existingIndex >= 0) likes.splice(existingIndex, 1)
      else likes.push(session.email)
      reactions[newsReactionMatch[1]] = likes
      await saveNewsReactions(reactions)
      return jsonResponse(response, 200, { isLiked: existingIndex < 0, reactionCount: likes.length })
    } catch {
      return jsonResponse(response, 500, { error: 'تعذر حفظ التفاعل.' })
    }
  }
  if (request.method === 'POST' && requestUrl.pathname === '/api/notifications/device') {
    try {
      const authenticated = await authenticateStudentRequest(request, requestUrl)
      if (authenticated.error) {
        return jsonResponse(response, authenticated.error.status, { error: authenticated.error.message })
      }
      const payload = await readJsonBody(request, 2000)
      const fid = typeof payload?.firebaseInstallationId === 'string'
        ? payload.firebaseInstallationId
        : ''
      if (!/^[A-Za-z0-9_-]{20,128}$/.test(fid)) {
        return jsonResponse(response, 400, { error: 'معرّف جهاز الإشعارات غير صالح.' })
      }
      const { devices } = readNotificationDevices()
      const studentDevices = devices.filter((device) =>
        device.subscriptionId === authenticated.subscription.id && device.fid !== fid)
      if (studentDevices.length >= 5) {
        return jsonResponse(response, 409, { error: 'تم تسجيل الحد الأقصى من الأجهزة لهذا الحساب.' })
      }
      saveNotificationDevices([
        ...devices.filter((device) => device.fid !== fid),
        {
          fid,
          requestId: null,
          subscriptionId: authenticated.subscription.id,
          updatedAt: new Date().toISOString(),
        },
      ])
      return jsonResponse(response, 200, { ok: true })
    } catch (error) {
      console.error('Notification device registration failed:', error.message)
      return jsonResponse(response, 500, { error: 'تعذر ربط جهاز الإشعارات.' })
    }
  }
  if (['/api/rewards', '/api/rewards/homework', '/api/rewards/objection'].includes(requestUrl.pathname)) {
    if (getValidAccessSession(getAccessToken(request, requestUrl))?.role === 'teacher') {
      return jsonResponse(response, 403, { error: 'حساب المكافآت متاح للطلاب المسجلين فقط.' })
    }
    let authenticated
    try {
      authenticated = await authenticateStudentRequest(request, requestUrl)
    } catch (error) {
      console.error('Reward account lookup failed:', error.message)
      return jsonResponse(response, 500, { error: 'تعذر التحقق من حساب الطالب.' })
    }
    if (authenticated.error) {
      return jsonResponse(response, authenticated.error.status, { error: authenticated.error.message })
    }
    const { subscription } = authenticated
    if (requestUrl.pathname === '/api/rewards' && request.method === 'GET') {
      const month = requestUrl.searchParams.get('month') ?? new Date().toISOString().slice(0, 7)
      if (!validRewardMonth(month)) return jsonResponse(response, 400, { error: 'الشهر المطلوب غير صالح.' })
      try {
        expireUnclaimedRewardStatements()
        let rewards = readRewards()
        let referralCode = rewards.referralCodes.find((item) =>
          item.subscriptionId === subscription.id)?.code
        if (!referralCode) {
          referralCode = updateRewards((current) => {
            const existing = current.referralCodes.find((item) =>
              item.subscriptionId === subscription.id)
            if (existing) return existing.code
            let code
            do {
              code = randomBytes(6).toString('hex').toUpperCase()
            } while (current.referralCodes.some((item) => item.code === code))
            current.referralCodes.push({ subscriptionId: subscription.id, code })
            return code
          })
          rewards = readRewards()
        }
        const [attendance, community] = await Promise.all([
          Promise.resolve(dataStore.get('attendance', { records: [] })),
          communityStore.read(),
        ])
        const summary = calculateRewardSummary({
          month,
          subscriptionId: subscription.id,
          attendance: attendance.records,
          marks: community.marks,
          rewards,
          subscription,
        })
        return jsonResponse(response, 200, {
          ...summary,
          referralCode,
          assignments: rewards.assignments
            .filter((item) => item.status === 'published' &&
              (Number(subscription.gradeId) === item.gradeId ||
                !subscription.gradeId && subscription.grade === item.gradeTitle) &&
              (!Array.isArray(subscription.subjectIds) || !subscription.subjectIds.length ||
                subscription.subjectIds.includes(item.subjectId)) &&
              (!Array.isArray(subscription.subjectNames) || !subscription.subjectNames.length ||
                subscription.subjectNames.includes(item.subject)))
            .map(({ id, title, dueAt, subject }) => ({ id, title, dueAt, subject })),
          submissions: rewards.submissions.filter((item) => item.subscriptionId === subscription.id),
        })
      } catch (error) {
        console.error('Reward summary could not be calculated:', error.message)
        return jsonResponse(response, 500, { error: 'تعذر تحميل رصيد المكافآت.' })
      }
    }
    if (requestUrl.pathname === '/api/rewards/homework' && request.method === 'POST') {
      try {
        if (!String(request.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
          return jsonResponse(response, 415, { error: 'يجب إرسال تسليم الواجب بصيغة JSON.' })
        }
        if (rewardMutationRateLimitExceeded(subscription.id, 'homework', 20)) {
          response.setHeader('retry-after', String(Math.ceil(rewardMutationWindowMs / 1000)))
          return jsonResponse(response, 429, { error: 'عدد تسليمات الواجب كثير جداً. انتظر قليلاً ثم حاول مجدداً.' })
        }
        const payload = await readJsonBody(request, 5_000)
        const assignmentId = typeof payload?.assignmentId === 'string' ? payload.assignmentId : ''
        const text = typeof payload?.text === 'string' ? payload.text.trim() : ''
        if (!/^[\da-f-]{36}$/i.test(assignmentId) || !text || text.length > 2000) {
          return jsonResponse(response, 400, { error: 'أدخل واجباً صالحاً ونصاً لا يتجاوز 2000 حرف.' })
        }
        const submittedAt = new Date().toISOString()
        const result = updateRewards((rewards) => {
          const assignment = rewards.assignments.find((item) =>
            item.id === assignmentId && item.status === 'published')
          if (!assignment) return { error: 'الواجب غير موجود أو غير متاح.' }
          if (rewards.closedMonths.includes(assignment.dueAt.slice(0, 7))) {
            return { error: 'أُغلق كشف شهر هذا الواجب ولم يعد التسليم متاحاً.' }
          }
          const sameGrade = Number(subscription.gradeId) === assignment.gradeId ||
            !subscription.gradeId && subscription.grade === assignment.gradeTitle
          const subjectAllowed =
            (!Array.isArray(subscription.subjectIds) || !subscription.subjectIds.length ||
              subscription.subjectIds.includes(assignment.subjectId)) &&
            (!Array.isArray(subscription.subjectNames) || !subscription.subjectNames.length ||
              subscription.subjectNames.includes(assignment.subject))
          if (!sameGrade || !subjectAllowed) return { error: 'هذا الواجب غير مخصص لاشتراكك.' }
          const existing = rewards.submissions.find((item) =>
            item.assignmentId === assignmentId && item.subscriptionId === subscription.id)
          if (existing?.status === 'approved') return { error: 'تم اعتماد تسليمك لهذا الواجب.' }
          if (existing) {
            existing.text = text
            existing.submittedAt = submittedAt
            existing.status = 'pending'
            existing.reviewedAt = null
            existing.reviewReason = ''
            return { submission: existing }
          }
          const submission = {
            id: randomUUID(),
            assignmentId,
            subscriptionId: subscription.id,
            text,
            submittedAt,
            status: 'pending',
            reviewedAt: null,
            reviewReason: '',
          }
          rewards.submissions.push(submission)
          return { submission }
        })
        if (result.error) return jsonResponse(response, 400, { error: result.error })
        return jsonResponse(response, 201, { item: result.submission })
      } catch (error) {
        const invalid = error instanceof SyntaxError || error instanceof RangeError
        if (!invalid) console.error('Homework submission failed:', error.message)
        return jsonResponse(response, error instanceof RangeError ? 413 : invalid ? 400 : 500, {
          error: invalid ? 'صيغة الطلب أو حجمه غير صالح.' : 'تعذر حفظ تسليم الواجب.',
        })
      }
    }
    if (requestUrl.pathname === '/api/rewards/objection' && request.method === 'POST') {
      try {
        if (!String(request.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
          return jsonResponse(response, 415, { error: 'يجب إرسال الاعتراض بصيغة JSON.' })
        }
        if (rewardMutationRateLimitExceeded(subscription.id, 'objection', 5)) {
          response.setHeader('retry-after', String(Math.ceil(rewardMutationWindowMs / 1000)))
          return jsonResponse(response, 429, { error: 'طلبات الاعتراض كثيرة جداً. انتظر قليلاً ثم حاول مجدداً.' })
        }
        const payload = await readJsonBody(request, 2_000)
        const month = payload?.month
        const reason = typeof payload?.reason === 'string' ? payload.reason.trim() : ''
        if (!validRewardMonth(month) || reason.length < 5 || reason.length > 1000) {
          return jsonResponse(response, 400, { error: 'اختر شهراً صالحاً واكتب سبب الاعتراض (5 إلى 1000 حرف).' })
        }
        const result = updateRewards((rewards) => {
          const statement = rewards.statements.find((item) =>
            item.subscriptionId === subscription.id && item.month === month)
          if (!statement || statement.status !== 'review' || Date.now() > Date.parse(statement.reviewUntil)) {
            return { status: 409, message: 'انتهت مهلة الاعتراض أو لا يوجد كشف قيد المراجعة.' }
          }
          if (statement.objection?.status === 'open') {
            return { status: 409, message: 'لديك اعتراض مفتوح على هذا الكشف بالفعل.' }
          }
          statement.objection = {
            status: 'open',
            reason,
            createdAt: new Date().toISOString(),
          }
          return { status: 201 }
        })
        return result.status === 201
          ? jsonResponse(response, 201, { ok: true })
          : jsonResponse(response, result.status, { error: result.message })
      } catch (error) {
        const invalid = error instanceof SyntaxError || error instanceof RangeError
        return jsonResponse(response, error instanceof RangeError ? 413 : invalid ? 400 : 500, {
          error: invalid ? 'صيغة الطلب أو حجمه غير صالح.' : 'تعذر حفظ الاعتراض.',
        })
      }
    }
    return jsonResponse(response, 405, { error: 'طريقة الطلب غير مدعومة.' })
  }
  if (requestUrl.pathname.startsWith('/api/community/') || requestUrl.pathname === '/api/announcements' ||
      requestUrl.pathname === '/api/notifications' || requestUrl.pathname.startsWith('/api/notifications/') ||
      requestUrl.pathname === '/api/marks') {
    let authenticated
    try {
      authenticated = await authenticateCommunityRequest(request, requestUrl)
    } catch (error) {
      console.error('Student session lookup failed for community request:', error.message)
      return jsonResponse(response, 500, { error: 'تعذر التحقق من جلسة الطالب.' })
    }
    if (authenticated.error) return jsonResponse(response, authenticated.error.status, { error: authenticated.error.message })
    const { role, ownerId, author } = authenticated
    if (role === 'teacher' && !requestUrl.pathname.startsWith('/api/community/')) {
      return jsonResponse(response, 403, { error: 'هذه الخدمة متاحة للطلاب فقط.' })
    }
    try {
      if (request.method === 'GET' && requestUrl.pathname === '/api/community/posts') {
        const data = await communityStore.read()
        const teachers = await readTeacherProfiles()
        const offset = Number(requestUrl.searchParams.get('cursor') ?? 0)
        const query = (requestUrl.searchParams.get('q') ?? '').trim().toLocaleLowerCase('ar')
        if (query.length > 100) return jsonResponse(response, 400, { error: 'عبارة البحث طويلة جداً.' })
        if (!Number.isInteger(offset) || offset < 0 || offset > data.posts.length) return jsonResponse(response, 400, { error: 'مؤشر الصفحة غير صالح.' })
        const visible = data.posts.filter((post) => post.hiddenAt == null && (!query || `${post.text} ${post.author.studentName} ${post.author.grade}`.toLocaleLowerCase('ar').includes(query))).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
        const page = visible.slice(offset, offset + 20)
        const items = page.map((post) => ({
          id: post.id,
          text: post.text,
          createdAt: post.createdAt,
          author: communityAuthorResponse(post.author, teachers),
          reactionCount: post.likes.length,
          isLiked: post.likes.includes(ownerId),
          isSaved: data.bookmarks.some((bookmark) => bookmark.subscriptionId === ownerId && bookmark.postId === post.id),
          comments: post.comments.slice(-20).map(({ id, author, text, createdAt }) => ({ id, author: communityAuthorResponse(author, teachers), text, createdAt })),
          commentCount: post.comments.length,
        }))
        return jsonResponse(response, 200, { items, nextCursor: offset + page.length < visible.length ? offset + page.length : null })
      }
      if (request.method === 'GET' && requestUrl.pathname === '/api/community/mine') {
        const data = await communityStore.read()
        const teachers = await readTeacherProfiles()
        const ownPosts = data.posts.filter((post) => post.subscriptionId === ownerId && post.hiddenAt == null)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
        const items = ownPosts.slice(0, 30).map((post) => ({
          id: post.id,
          text: post.text,
          createdAt: post.createdAt,
          author: communityAuthorResponse(post.author, teachers),
          reactionCount: post.likes.length,
          isLiked: post.likes.includes(ownerId),
          isSaved: data.bookmarks.some((bookmark) => bookmark.subscriptionId === ownerId && bookmark.postId === post.id),
          comments: post.comments.slice(-20).map(({ id, author, text, createdAt }) => ({ id, author: communityAuthorResponse(author, teachers), text, createdAt })),
          commentCount: post.comments.length,
        }))
        return jsonResponse(response, 200, {
          items,
          count: ownPosts.length,
          reactionCount: ownPosts.reduce((total, post) => total + post.likes.length, 0),
        })
      }
      if (request.method === 'POST' && requestUrl.pathname === '/api/community/posts') {
        const body = await readJsonBody(request, 5000)
        const text = typeof body.text === 'string' ? body.text.trim() : ''
        if (!text || text.length > 2000) return jsonResponse(response, 400, { error: 'اكتب منشوراً من 1 إلى 2000 حرف.' })
        const post = {
          id: randomUUID(),
          subscriptionId: ownerId,
          author: { ...author },
          text,
          createdAt: new Date().toISOString(),
          likes: [],
          comments: [],
          hiddenAt: null,
        }
        await communityStore.update((data) => { data.posts.push(post) })
        return jsonResponse(response, 201, { item: { id: post.id, text: post.text, createdAt: post.createdAt, author: communityAuthorResponse(post.author), reactionCount: 0, isLiked: false, isSaved: false, comments: [], commentCount: 0 } })
      }
      const postRoute = requestUrl.pathname.match(/^\/api\/community\/posts\/([\da-f-]{36})(?:\/(reaction|comments|bookmark|report))?$/i)
      if (postRoute) {
        const postId = postRoute[1]
        const action = postRoute[2]
        const data = await communityStore.read()
        const post = data.posts.find((item) => item.id === postId && item.hiddenAt == null)
        if (!post) return jsonResponse(response, 404, { error: 'المنشور غير موجود.' })
        if (request.method === 'DELETE' && !action) {
          if (post.subscriptionId !== ownerId) return jsonResponse(response, 403, { error: 'لا يمكنك حذف منشور طالب آخر.' })
          const deleted = await communityStore.update((current) => {
            const target = current.posts.find((item) => item.id === postId && item.subscriptionId === ownerId && item.hiddenAt == null)
            if (!target) return false
            target.hiddenAt = new Date().toISOString()
            current.bookmarks = current.bookmarks.filter((bookmark) => bookmark.postId !== postId)
            return true
          })
          return deleted ? jsonResponse(response, 200, { ok: true }) : jsonResponse(response, 404, { error: 'المنشور غير موجود.' })
        }
        if (request.method === 'POST' && action === 'reaction') {
          const result = await communityStore.update((current) => {
            const target = current.posts.find((item) => item.id === postId && item.hiddenAt == null)
            if (!target) return null
            const index = target.likes.indexOf(ownerId)
            if (index >= 0) target.likes.splice(index, 1)
            else target.likes.push(ownerId)
            return { isLiked: index < 0, reactionCount: target.likes.length }
          })
          return result ? jsonResponse(response, 200, result) : jsonResponse(response, 404, { error: 'المنشور غير موجود.' })
        }
        if (request.method === 'POST' && action === 'comments') {
          const body = await readJsonBody(request, 3000)
          const text = typeof body.text === 'string' ? body.text.trim() : ''
          if (!text || text.length > 1000) return jsonResponse(response, 400, { error: 'اكتب تعليقاً من 1 إلى 1000 حرف.' })
          const comment = {
            id: randomUUID(),
            subscriptionId: ownerId,
            author,
            text,
            createdAt: new Date().toISOString(),
          }
          const added = await communityStore.update((current) => {
            const target = current.posts.find((item) => item.id === postId && item.hiddenAt == null)
            if (!target) return false
            target.comments.push(comment)
            return true
          })
          if (!added) return jsonResponse(response, 404, { error: 'المنشور غير موجود.' })
          return jsonResponse(response, 201, { item: { id: comment.id, author: communityAuthorResponse(comment.author), text: comment.text, createdAt: comment.createdAt } })
        }
        if (request.method === 'POST' && action === 'bookmark') {
          const saved = await communityStore.update((current) => {
            if (!current.posts.some((item) => item.id === postId && item.hiddenAt == null)) return null
            const existing = current.bookmarks.findIndex((bookmark) => bookmark.subscriptionId === ownerId && bookmark.postId === postId)
            if (existing >= 0) {
              current.bookmarks.splice(existing, 1)
              return false
            }
            current.bookmarks.push({ subscriptionId: ownerId, postId, createdAt: new Date().toISOString() })
            return true
          })
          return saved === null ? jsonResponse(response, 404, { error: 'المنشور غير موجود.' }) : jsonResponse(response, 200, { isSaved: saved })
        }
        if (request.method === 'POST' && action === 'report') {
          const body = await readJsonBody(request, 1000)
          const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
          if (!reason || reason.length > 300) return jsonResponse(response, 400, { error: 'اذكر سبب الإبلاغ (حتى 300 حرف).' })
          const result = await communityStore.update((current) => {
            if (current.reports.some((report) => report.postId === postId && report.subscriptionId === ownerId)) return false
            current.reports.push({ id: randomUUID(), postId, subscriptionId: ownerId, reason, createdAt: new Date().toISOString(), resolvedAt: null })
            return true
          })
          return result ? jsonResponse(response, 201, { reported: true }) : jsonResponse(response, 200, { reported: true, duplicate: true })
        }
      }
      if (request.method === 'GET' && requestUrl.pathname === '/api/community/saved') {
        const data = await communityStore.read()
        const teachers = await readTeacherProfiles()
        const savedIds = new Set(data.bookmarks.filter((bookmark) => bookmark.subscriptionId === ownerId).map((bookmark) => bookmark.postId))
        const items = data.posts.filter((post) => savedIds.has(post.id) && post.hiddenAt == null)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .map((post) => ({
            id: post.id, text: post.text, createdAt: post.createdAt, author: communityAuthorResponse(post.author, teachers),
            reactionCount: post.likes.length, isLiked: post.likes.includes(ownerId), isSaved: true,
            comments: post.comments.slice(-20).map(({ id, author, text, createdAt }) => ({ id, author: communityAuthorResponse(author, teachers), text, createdAt })),
            commentCount: post.comments.length,
          }))
        return jsonResponse(response, 200, { items })
      }
      if (request.method === 'GET' && requestUrl.pathname === '/api/announcements') {
        await communityStore.update((store) => {
          for (const announcement of store.announcements) {
            if (announcement.archivedAt || store.notifications.some((item) => item.type === 'announcement' && item.subscriptionId === ownerId && item.referenceId === announcement.id)) continue
            store.notifications.push({
              id: randomUUID(), subscriptionId: ownerId, type: 'announcement', referenceId: announcement.id,
              text: `إعلان إداري جديد: ${announcement.text.slice(0, 150)}`, createdAt: announcement.createdAt, readAt: null,
            })
          }
        })
        const data = await communityStore.read()
        const readById = new Map(data.notifications.filter((item) => item.subscriptionId === ownerId && item.type === 'announcement').map((item) => [item.referenceId, item]))
        const items = data.announcements.filter((item) => !item.archivedAt).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((item) => ({
          id: item.id, text: item.text, createdAt: item.createdAt, isRead: Boolean(readById.get(item.id)?.readAt), notificationId: readById.get(item.id)?.id ?? '',
        }))
        return jsonResponse(response, 200, { items })
      }
      if (request.method === 'GET' && requestUrl.pathname === '/api/notifications') {
        await communityStore.update((store) => {
          for (const announcement of store.announcements) {
            if (announcement.archivedAt || store.notifications.some((item) => item.type === 'announcement' && item.subscriptionId === ownerId && item.referenceId === announcement.id)) continue
            store.notifications.push({
              id: randomUUID(), subscriptionId: ownerId, type: 'announcement', referenceId: announcement.id,
              text: `إعلان إداري جديد: ${announcement.text.slice(0, 150)}`, createdAt: announcement.createdAt, readAt: null,
            })
          }
        })
        const data = await communityStore.read()
        const items = data.notifications.filter((item) => item.subscriptionId === ownerId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((item) => ({
          id: item.id, type: item.type, text: item.text, referenceId: item.referenceId, createdAt: item.createdAt, isRead: Boolean(item.readAt),
        }))
        return jsonResponse(response, 200, { items, unreadCount: items.filter((item) => !item.isRead).length })
      }
      if (request.method === 'POST' && requestUrl.pathname === '/api/notifications/read-section') {
        const payload = await readJsonBody(request, 2000)
        const notificationTypes = new Set([
          'announcement',
          'marks',
          'request',
          'reward',
          'schedule',
          'tips',
        ])
        if (typeof payload?.type !== 'string' || !notificationTypes.has(payload.type)) {
          return jsonResponse(response, 400, { error: 'قسم الإشعار غير صالح.' })
        }
        await communityStore.update((data) => {
          const readAt = new Date().toISOString()
          for (const notification of data.notifications) {
            if (
              notification.subscriptionId === ownerId &&
              notification.type === payload.type &&
              !notification.readAt
            ) {
              notification.readAt = readAt
            }
          }
        })
        return jsonResponse(response, 200, { ok: true })
      }
      const readNotificationMatch = request.method === 'POST' && requestUrl.pathname.match(/^\/api\/notifications\/([\da-f-]{36})\/read$/i)
      if (readNotificationMatch) {
        const result = await communityStore.update((data) => {
          const notification = data.notifications.find((item) => item.id === readNotificationMatch[1] && item.subscriptionId === ownerId)
          if (!notification) return false
          notification.readAt ??= new Date().toISOString()
          return true
        })
        return result ? jsonResponse(response, 200, { ok: true }) : jsonResponse(response, 404, { error: 'الإشعار غير موجود.' })
      }
      if (request.method === 'GET' && requestUrl.pathname === '/api/marks') {
        const data = await communityStore.read()
        const items = data.marks.filter((mark) => mark.subscriptionId === ownerId).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)).map(({ id, subject, exam, term, score, maxScore, date }) => ({ id, subject, exam, term, score, maxScore, date }))
        return jsonResponse(response, 200, { items })
      }
      return jsonResponse(response, 404, { error: 'المسار غير موجود.' })
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof RangeError) return jsonResponse(response, error instanceof RangeError ? 413 : 400, { error: 'صيغة الطلب أو حجمه غير صالح.' })
      console.error('Student community request failed:', error.message)
      return jsonResponse(response, 500, { error: 'تعذر إتمام العملية. حاول مجدداً.' })
    }
  }
  if (requestUrl.pathname === '/api/teacher/learning-content') {
    if (!['GET', 'PUT'].includes(request.method)) {
      return jsonResponse(response, 405, { error: 'طريقة الطلب غير مدعومة.' })
    }
    const token = getAccessToken(request, requestUrl)
    const session = getValidAccessSession(token)
    if (!session) return jsonResponse(response, 401, { error: 'سجّل الدخول لإدارة المحتوى التعليمي.' })
    if (session.role !== 'teacher') {
      return jsonResponse(response, 403, { error: 'إدارة هذا المحتوى متاحة لحساب الأستاذ فقط.' })
    }
    try {
      const teachers = await readTeacherProfiles()
      const teacher = teachers[session.teacherUid]
      if (!teacher || teacher.active !== true || teacher.email !== session.email) {
        await revokeStudentSession(token)
        return jsonResponse(response, 403, { error: 'حساب الأستاذ غير معتمد أو موقوف.' })
      }

      const catalog = await readCatalog()
      if (request.method === 'GET') {
        return jsonResponse(response, 200, teacherLearningContent(catalog))
      }

      const payload = await readJsonBody(request, 1_000_000)
      const content = normalizeTeacherLearningContent(payload, catalog)
      if (!content) {
        return jsonResponse(response, 400, { error: 'بيانات النصائح أو جدول الحصص غير صالحة.' })
      }

      const previousContent = teacherLearningContent(catalog)
      let grades = catalog.grades
      if (content.schedule) {
        const scheduleByGrade = new Map(catalog.grades.map((grade) => [Number(grade.id), []]))
        for (const item of content.schedule) {
          scheduleByGrade.get(item.gradeId).push({
            subject: item.subject,
            day: item.day,
            time: item.time,
            teacher: item.teacher,
          })
        }
        grades = catalog.grades.map((grade) => ({
          ...grade,
          schedule: scheduleByGrade.get(Number(grade.id)),
        }))
      }
      await saveCatalog({
        ...catalog,
        grades,
        settings: content.studyTips
          ? { ...catalog.settings, studyTips: content.studyTips }
          : catalog.settings,
      })

      const changedTypes = []
      if (
        content.studyTips &&
        JSON.stringify(previousContent.studyTips) !== JSON.stringify(content.studyTips)
      ) {
        changedTypes.push({
          type: 'tips',
          title: 'نصائح إرشادية جديدة',
          text: 'أضاف الأستاذ تحديثاً إلى النصائح الإرشادية.',
        })
      }
      if (content.schedule) {
        const previousSchedule = previousContent.schedule.map((item) => ({
          gradeId: Number(item.gradeId),
          subject: typeof item.subject === 'string' ? item.subject.trim() : '',
          day: typeof item.day === 'string' ? item.day.trim() : '',
          time: typeof item.time === 'string' ? item.time.trim() : '',
          teacher: typeof item.teacher === 'string' ? item.teacher.trim() : '',
        }))
        if (JSON.stringify(previousSchedule) !== JSON.stringify(content.schedule)) {
        changedTypes.push({
          type: 'schedule',
          title: 'تحديث جدول الحصص',
          text: 'أضاف الأستاذ تحديثاً إلى جدول الحصص.',
        })
        }
      }
      if (changedTypes.length > 0) {
        const subscriptions = (await readSubscriptions()).codes
          .filter((item) => item.active !== false && typeof item.id === 'string')
        const createdAt = new Date().toISOString()
        await communityStore.update((store) => {
          for (const notification of changedTypes) {
            for (const subscription of subscriptions) {
              store.notifications.push({
                id: randomUUID(),
                subscriptionId: subscription.id,
                type: notification.type,
                referenceId: createdAt,
                text: notification.text,
                createdAt,
                readAt: null,
              })
            }
          }
        })
        for (const notification of changedTypes) {
          await pushStudentNotification({
            subscriptionIds: subscriptions.map((item) => item.id),
            title: notification.title,
            body: notification.text,
            data: { type: notification.type, referenceId: createdAt },
          })
        }
      }
      return jsonResponse(response, 200, { ok: true })
    } catch (error) {
      const invalid = error instanceof SyntaxError || error instanceof RangeError
      if (!invalid) console.error('Teacher learning content update failed:', error.message)
      return jsonResponse(response, error instanceof RangeError ? 413 : invalid ? 400 : 500, {
        error: invalid ? 'صيغة الطلب أو حجمه غير صالح.' : 'تعذر حفظ المحتوى التعليمي.',
      })
    }
  }
  if ((request.method === 'GET' || request.method === 'PUT') && requestUrl.pathname === '/api/profile') {
    const token = getAccessToken(request, requestUrl)
    const session = getValidAccessSession(token)
    if (!session) return jsonResponse(response, 401, { error: 'سجّل الدخول لعرض ملفك الشخصي.' })
    try {
      if (session.role === 'teacher') {
        const teachers = await readTeacherProfiles()
        const teacher = teachers[session.teacherUid]
        if (!teacher || teacher.active !== true || teacher.email !== session.email) {
          await revokeStudentSession(token)
          return jsonResponse(response, 403, { error: 'حساب الأستاذ غير معتمد أو موقوف.' })
        }
        if (request.method === 'PUT') return jsonResponse(response, 403, { error: 'تُعدّل بيانات حساب الأستاذ من إدارة المركز.' })
        const learningContent = teacherLearningContent(await readCatalog())
        return jsonResponse(response, 200, {
          email: teacher.email,
          name: teacher.displayName,
          phone: '',
          grade: teacher.specialty || 'أستاذ',
          title: teacher.title ?? '',
          role: 'teacher',
          isTeacher: true,
          isVerified: true,
          subjects: teacher.subjects ?? [],
          photoDataUrl: '',
          ...learningContent,
        })
      }
      const subscriptions = await readSubscriptions()
      const subscription = findSessionSubscription(subscriptions, session)
      if (!subscription) {
        await revokeStudentSession(token)
        return jsonResponse(response, 403, { error: 'الاشتراك غير فعال.' })
      }
      const profiles = await readStudentProfiles()
      const profile = profiles[session.email] ?? {}
      if (request.method === 'GET') {
        if ('name' in profile || 'phone' in profile) {
          delete profile.name
          delete profile.phone
          await saveStudentProfiles(profiles)
        }
        let photoDataUrl = ''
        if (/^[a-f0-9]{64}\.(png|jpg|webp)$/.test(profile.photoFile ?? '')) {
          try {
            const photo = await readFile(resolve(studentPhotosPath, profile.photoFile))
            const extension = profile.photoFile.split('.').at(-1)
            const mimeType = extension === 'jpg' ? 'image/jpeg' : `image/${extension}`
            photoDataUrl = `data:${mimeType};base64,${photo.toString('base64')}`
          } catch (error) {
            if (error.code !== 'ENOENT') throw error
          }
        }
        const [attendance, community] = await Promise.all([
          Promise.resolve(dataStore.get('attendance', { records: [] })),
          communityStore.read(),
        ])
        const performance = calculateStudentPerformance(
          subscription,
          subscriptions,
          attendance.records ?? [],
          community.marks,
        )
        const catalog = await readCatalog()
        const grade = catalog.grades?.find((item) =>
          Number(item.id) === Number(subscription.gradeId) ||
          String(item.title) === String(subscription.grade))
        const tips = Array.isArray(catalog.settings?.studyTips)
          ? catalog.settings.studyTips
          : []
        const streakSettings = {
          attendanceTargetDays: Number(catalog.settings?.streakAttendanceTargetDays ?? 7),
          studyTargetCount: Number(catalog.settings?.streakStudyTargetCount ?? 3),
          rewardSYP: Number(catalog.settings?.streakRewardSYP ?? 0),
        }
        return jsonResponse(response, 200, studentProfileResponse(
          profile,
          subscription,
          photoDataUrl,
          { ...performance, schedule: Array.isArray(grade?.schedule) ? grade.schedule : [], studyTips: tips, streakSettings },
        ))
      }

      const payload = await readJsonBody(request, maximumStudentPhotoBytes * 2 + 20_000)
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
          Object.keys(payload).some((key) => !['photoDataUrl', 'displayName', 'contactPhone'].includes(key))) {
        return jsonResponse(response, 400, { error: 'بيانات الملف الشخصي غير صالحة.' })
      }

      const displayName = typeof payload.displayName === 'string' ? payload.displayName.trim() : null
      if (payload.displayName !== undefined &&
          (displayName === null || (displayName.length > 0 && (displayName.length < 2 || displayName.length > 100)))) {
        return jsonResponse(response, 400, { error: 'أدخل اسماً من حرفين إلى 100 حرف.' })
      }
      const contactPhone = typeof payload.contactPhone === 'string' ? payload.contactPhone.trim() : null
      if (payload.contactPhone !== undefined &&
          (contactPhone === null || (contactPhone.length > 0 && !/^[+\d\s()-]{7,24}$/.test(contactPhone)))) {
        return jsonResponse(response, 400, { error: 'أدخل رقم هاتف صحيحاً أو اتركه فارغاً.' })
      }

      let photoFile = profile.photoFile ?? ''
      if (payload.photoDataUrl === '') {
        if (photoFile) await unlink(resolve(studentPhotosPath, photoFile)).catch(() => {})
        photoFile = ''
      } else if (payload.photoDataUrl !== undefined) {
        const parsedPhoto = parseStudentPhoto(payload.photoDataUrl)
        if (!parsedPhoto) return jsonResponse(response, 400, { error: 'اختر صورة PNG أو JPEG أو WebP بحجم لا يتجاوز 1.5 ميغابايت.' })
        await mkdir(studentPhotosPath, { recursive: true })
        const emailHash = createHash('sha256').update(session.email).digest('hex')
        photoFile = `${emailHash}.${parsedPhoto.extension}`
        await writeFile(resolve(studentPhotosPath, photoFile), parsedPhoto.buffer)
      }

      const { name: _name, phone: _phone, ...updatedProfile } = profile
      if (displayName !== null) {
        if (displayName) updatedProfile.displayName = displayName
        else delete updatedProfile.displayName
      }
      if (contactPhone !== null) {
        if (contactPhone) updatedProfile.contactPhone = contactPhone
        else delete updatedProfile.contactPhone
      }
      profiles[session.email] = { ...updatedProfile, photoFile, updatedAt: new Date().toISOString() }
      await saveStudentProfiles(profiles)
      let photoDataUrl = ''
      if (photoFile) {
        const photo = await readFile(resolve(studentPhotosPath, photoFile))
        const extension = photoFile.split('.').at(-1)
        photoDataUrl = `data:${extension === 'jpg' ? 'image/jpeg' : `image/${extension}`};base64,${photo.toString('base64')}`
      }
      const [attendance, community] = await Promise.all([
        Promise.resolve(dataStore.get('attendance', { records: [] })),
        communityStore.read(),
      ])
      const performance = calculateStudentPerformance(
        subscription,
        subscriptions,
        attendance.records ?? [],
        community.marks,
      )
      const catalog = await readCatalog()
      const grade = catalog.grades?.find((item) =>
        Number(item.id) === Number(subscription.gradeId) ||
        String(item.title) === String(subscription.grade))
      const tips = Array.isArray(catalog.settings?.studyTips)
        ? catalog.settings.studyTips
        : []
      const streakSettings = {
        attendanceTargetDays: Number(catalog.settings?.streakAttendanceTargetDays ?? 7),
        studyTargetCount: Number(catalog.settings?.streakStudyTargetCount ?? 3),
        rewardSYP: Number(catalog.settings?.streakRewardSYP ?? 0),
      }
      return jsonResponse(response, 200, studentProfileResponse(
        profiles[session.email],
        subscription,
        photoDataUrl,
        { ...performance, schedule: Array.isArray(grade?.schedule) ? grade.schedule : [], studyTips: tips, streakSettings },
      ))
    } catch (error) {
      const badPayload = error instanceof SyntaxError || error instanceof RangeError
      return jsonResponse(response, error instanceof RangeError ? 413 : badPayload ? 400 : 500, { error: badPayload ? 'صيغة الملف الشخصي غير صحيحة.' : 'تعذر حفظ الملف الشخصي.' })
    }
  }
  const googleStudentLogin = request.method === 'POST' && requestUrl.pathname === '/api/auth/google/student'
  if (googleStudentLogin) {
    if (googleAuthRateLimitExceeded(request)) {
      response.setHeader('retry-after', String(Math.ceil(registrationRateWindowMs / 1000)))
      return jsonResponse(response, 429, { error: 'محاولات تسجيل دخول كثيرة. انتظر قليلاً ثم حاول مجدداً.' })
    }
    try {
      const payload = await readJsonBody(request)
      const identity = await verifyGoogleIdentityToken(payload?.idToken)
      const links = await readFirebaseStudentLinks()
      const existingLink = links[identity.uid]
      const code = typeof payload.instituteCode === 'string' ? payload.instituteCode.trim().toUpperCase() : ''
      let subscription = null

      if (code) {
        const subscriptions = await readSubscriptions()
        subscription = /^[A-Z0-9-]{12,64}$/.test(code)
          ? await findAccessCodeSubscription(subscriptions, code, identity.email)
          : null
        if (!subscription) return jsonResponse(response, 403, { error: 'كود المعهد غير صالح أو لا يطابق بريد Google الموثق.' })
        if (existingLink && existingLink.subscriptionId !== subscription.id) {
          return jsonResponse(response, 409, { error: 'حساب Google مرتبط مسبقاً باشتراك معهد آخر.' })
        }
        const linkedByAnotherAccount = Object.entries(links).some(([uid, link]) =>
          uid !== identity.uid && link.subscriptionId === subscription.id)
        if (linkedByAnotherAccount) return jsonResponse(response, 409, { error: 'هذا الاشتراك مرتبط مسبقاً بحساب Google آخر.' })
        links[identity.uid] = {
          subscriptionId: subscription.id,
          email: identity.email,
          linkedAt: existingLink?.linkedAt ?? new Date().toISOString(),
        }
        await saveFirebaseStudentLinks(links)
      } else if (existingLink) {
        const subscriptions = await readSubscriptions()
        const linkedSubscription = subscriptions.codes.find((entry) =>
          entry.id === existingLink.subscriptionId)
        if (!linkedSubscription || linkedSubscription.active === false) {
          return jsonResponse(response, 403, { error: 'الاشتراك المرتبط غير فعال.' })
        }
        if (String(linkedSubscription.email ?? '').toLowerCase() !== identity.email) {
          return jsonResponse(response, 200, {
            needsInstituteCode: true,
            email: identity.email,
            studentName: identity.displayName || 'طالب',
          })
        }
        subscription = linkedSubscription
      } else {
        const [requests, subscriptions] = await Promise.all([
          readRegistrationRequests(),
          readSubscriptions(),
        ])
        const registrationState = googleStudentRegistrationState(
          identity,
          requests,
          subscriptions.codes,
        )
        if (registrationState.type === 'pendingApproval') {
          return jsonResponse(response, 200, { pendingApproval: true })
        }
        if (registrationState.type === 'needsInstituteCode') {
          return jsonResponse(response, 200, {
            needsInstituteCode: true,
            email: identity.email,
            studentName: identity.displayName || 'طالب',
          })
        }
        if (registrationState.type === 'needsRegistration') {
          return jsonResponse(response, 200, {
            needsRegistration: true,
            email: identity.email,
            studentName: identity.displayName || 'طالب',
          })
        }
        if (registrationState.type === 'inactive') {
          return jsonResponse(response, 403, { error: 'الاشتراك المرتبط غير فعال.' })
        }

        const linkedByAnotherAccount = Object.entries(links).some(([uid, link]) =>
          uid !== identity.uid && link.subscriptionId === registrationState.subscription.id)
        if (linkedByAnotherAccount) {
          return jsonResponse(response, 409, { error: 'طلب التسجيل مرتبط مسبقاً بحساب Google آخر.' })
        }
        subscription = registrationState.subscription
        links[identity.uid] = {
          subscriptionId: subscription.id,
          email: identity.email,
          linkedAt: new Date().toISOString(),
        }
        await saveFirebaseStudentLinks(links)
        registrationState.registration.googleLinkedAt = new Date().toISOString()
        await saveRegistrationRequests(requests)
      }

      const issued = await issueAccessSession(request, response, {
        subscriptionId: subscription.id,
        email: identity.email,
        role: 'student',
      })
      return jsonResponse(response, 200, {
        ok: true,
        ...issued,
        role: 'student',
        isVerified: true,
        studentName: subscription.studentName ?? identity.displayName ?? 'طالب',
        grade: subscription.grade ?? 'البكالوريا',
      })
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof RangeError) {
        return jsonResponse(response, error instanceof RangeError ? 413 : 400, {
          error: error instanceof RangeError ? 'حجم الطلب أكبر من المسموح.' : 'صيغة الطلب غير صحيحة.',
        })
      }
      if (error instanceof FirebaseConfigurationError) {
        console.error('Firebase authentication is not configured:', error.message)
        return jsonResponse(response, 503, { error: 'تسجيل Google غير مهيأ على الخادم حالياً.' })
      }
      if (error instanceof FirebaseIdentityError) {
        return jsonResponse(response, 401, { error: 'تعذر التحقق من حساب Google. سجّل الدخول مجدداً.' })
      }
      console.error('Google student sign-in failed:', error.message)
      return jsonResponse(response, 500, { error: 'تعذر إكمال تسجيل دخول الطالب.' })
    }
  }
  const googleTeacherLogin = request.method === 'POST' && requestUrl.pathname === '/api/auth/google/teacher'
  if (googleTeacherLogin) {
    if (googleAuthRateLimitExceeded(request)) {
      response.setHeader('retry-after', String(Math.ceil(registrationRateWindowMs / 1000)))
      return jsonResponse(response, 429, { error: 'محاولات تسجيل دخول كثيرة. انتظر قليلاً ثم حاول مجدداً.' })
    }
    try {
      const payload = await readJsonBody(request)
      const identity = await verifyGoogleIdentityToken(payload?.idToken)
      const teachers = await readTeacherProfiles()
      let teacher = teachers[identity.uid]
      if (!teacher) {
        const inviteUid = Object.keys(teachers).find((key) => key.startsWith('invite:') &&
          String(teachers[key].email ?? '').toLowerCase() === identity.email)
        if (inviteUid) {
          teacher = teachers[identity.uid] = { ...teachers[inviteUid], uid: identity.uid, invited: false }
          delete teachers[inviteUid]
          await saveTeacherProfiles(teachers)
        }
      }
      if (!teacher) {
        teacher = teachers[identity.uid] = {
          uid: identity.uid,
          email: identity.email,
          displayName: identity.displayName || 'أستاذ',
          specialty: '',
          title: '',
          subjects: [],
          active: false,
          createdAt: new Date().toISOString(),
          approvedAt: null,
        }
        await saveTeacherProfiles(teachers)
        return jsonResponse(response, 200, { pendingApproval: true })
      }
      teacher.email = identity.email
      await saveTeacherProfiles(teachers)
      if (teacher.active !== true) return jsonResponse(response, 200, { pendingApproval: true })
      const issued = await issueAccessSession(request, response, {
        role: 'teacher',
        teacherUid: identity.uid,
        email: identity.email,
      })
      return jsonResponse(response, 200, {
        ok: true,
        ...issued,
        role: 'teacher',
        isVerified: true,
        isTeacher: true,
        studentName: teacher.displayName,
        grade: teacher.specialty || 'أستاذ',
      })
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof RangeError) {
        return jsonResponse(response, error instanceof RangeError ? 413 : 400, {
          error: error instanceof RangeError ? 'حجم الطلب أكبر من المسموح.' : 'صيغة الطلب غير صحيحة.',
        })
      }
      if (error instanceof FirebaseConfigurationError) {
        console.error('Firebase authentication is not configured:', error.message)
        return jsonResponse(response, 503, { error: 'تسجيل Google غير مهيأ على الخادم حالياً.' })
      }
      if (error instanceof FirebaseIdentityError) {
        return jsonResponse(response, 401, { error: 'تعذر التحقق من حساب Google. سجّل الدخول مجدداً.' })
      }
      console.error('Google teacher sign-in failed:', error.message)
      return jsonResponse(response, 500, { error: 'تعذر إكمال طلب حساب الأستاذ.' })
    }
  }

  if (request.method === 'GET' && requestUrl.pathname === '/api/session') {
    const token = getAccessToken(request, requestUrl)
    const session = getValidAccessSession(token)
    if (!session) return jsonResponse(response, 401, { error: 'جلسة الطالب غير صالحة أو منتهية.' })
    try {
      if (session.role === 'teacher') {
        const teachers = await readTeacherProfiles()
        const teacher = teachers[session.teacherUid]
        if (!teacher || teacher.active !== true || teacher.email !== session.email) {
          await revokeStudentSession(token)
          return jsonResponse(response, 403, { error: 'حساب الأستاذ غير معتمد أو موقوف.' })
        }
        return jsonResponse(response, 200, {
          studentName: teacher.displayName,
          email: teacher.email,
          grade: teacher.specialty || 'أستاذ',
          title: teacher.title ?? '',
          subjects: teacher.subjects ?? [],
          role: 'teacher',
          isTeacher: true,
          isVerified: true,
          expiresAt: session.expiresAt,
        })
      }
      const subscriptions = await readSubscriptions()
      const subscription = findSessionSubscription(subscriptions, session)
      if (!subscription) {
        await revokeStudentSession(token)
        return jsonResponse(response, 403, { error: 'الاشتراك غير فعال.' })
      }
      const profiles = await readStudentProfiles()
      const profile = profiles[session.email] ?? {}
      const [attendance, community] = await Promise.all([
        Promise.resolve(dataStore.get('attendance', { records: [] })),
        communityStore.read(),
      ])
      const performance = calculateStudentPerformance(
        subscription,
        subscriptions,
        attendance.records ?? [],
        community.marks,
      )
      const catalog = await readCatalog()
      const grade = catalog.grades?.find((item) =>
        Number(item.id) === Number(subscription.gradeId) ||
        String(item.title) === String(subscription.grade))
      const tips = Array.isArray(catalog.settings?.studyTips)
        ? catalog.settings.studyTips
        : []
      const streakSettings = {
        attendanceTargetDays: Number(catalog.settings?.streakAttendanceTargetDays ?? 7),
        studyTargetCount: Number(catalog.settings?.streakStudyTargetCount ?? 3),
        rewardSYP: Number(catalog.settings?.streakRewardSYP ?? 0),
      }
      return jsonResponse(response, 200, {
        studentName: profile.displayName ?? subscription.studentName ?? 'طالب',
        subscriptionId: subscription.id,
        email: subscription.email,
        phone: profile.contactPhone ?? subscription.phone ?? '',
        grade: subscription.grade ?? 'البكالوريا',
        programType: 'center',
        subjects: subscription.subjectNames ?? [],
        role: 'student',
        isVerified: true,
        expiresAt: session.expiresAt,
        ...performance,
        schedule: Array.isArray(grade?.schedule) ? grade.schedule : [],
        studyTips: tips,
        streakSettings,
      })
    } catch {
      return jsonResponse(response, 500, { error: 'تعذر التحقق من جلسة الطالب.' })
    }
  }
  if (request.method === 'POST' && requestUrl.pathname === '/api/logout') {
    const token = getAccessToken(request, requestUrl)
    const session = getValidAccessSession(token)
    let firebaseInstallationId = ''
    if (Number(request.headers['content-length'] ?? 0) > 0) {
      try {
        const payload = await readJsonBody(request, 2000)
        if (typeof payload?.firebaseInstallationId === 'string') {
          firebaseInstallationId = payload.firebaseInstallationId
        }
      } catch (error) {
        if (error instanceof SyntaxError || error instanceof RangeError) {
          return jsonResponse(response, error instanceof SyntaxError ? 400 : 413, {
            error: error instanceof SyntaxError ? 'صيغة طلب تسجيل الخروج غير صحيحة.' : 'حجم الطلب أكبر من المسموح.',
          })
        }
        throw error
      }
    }
    if (session?.subscriptionId) {
      const { devices } = readNotificationDevices()
      saveNotificationDevices(/^[A-Za-z0-9_-]{20,128}$/.test(firebaseInstallationId)
        ? devices.filter((device) =>
            !(device.subscriptionId === session.subscriptionId &&
              device.fid === firebaseInstallationId))
        : devices)
    }
    await revokeStudentSession(token)
    response.setHeader('set-cookie', studentSessionCookie('', request, true))
    return jsonResponse(response, 200, { ok: true })
  }
  if (request.method === 'POST' && requestUrl.pathname === '/api/verify-code') {
    try {
      const clientAddress = trustedClientAddress(request)
      const now = Date.now()
      const recentAttempts = (codeVerificationRateLimits.get(clientAddress) ?? []).filter((timestamp) => now - timestamp < registrationRateWindowMs)
      if (recentAttempts.length >= 10) return jsonResponse(response, 429, { error: 'محاولات كثيرة. انتظر قليلاً ثم حاول مجدداً.' })
      recentAttempts.push(now)
      codeVerificationRateLimits.set(clientAddress, recentAttempts)

      const payload = await readJsonBody(request)
      const rawCode = typeof payload?.code === 'string' ? payload.code.trim().toUpperCase() : ''
      const rawEmail = typeof payload?.email === 'string' ? payload.email.trim().toLowerCase() : ''
      if (!rawCode || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) return jsonResponse(response, 400, { error: 'أدخل البريد الإلكتروني ورمز الدخول.' })
      const subscriptions = await readSubscriptions()
      const match = /^[A-Z0-9-]{12,64}$/.test(rawCode)
        ? await findAccessCodeSubscription(subscriptions, rawCode, rawEmail)
        : null
      if (!match) return jsonResponse(response, 403, { error: 'رمز الدخول غير صالح أو لا يطابق البريد الإلكتروني.' })
      const sessionToken = randomBytes(32).toString('base64url')
      const expiresAt = Date.now() + studentSessionDurationMs
      studentAccessSessions.set(studentSessionId(sessionToken), { subscriptionId: match.id, email: rawEmail, expiresAt })
      await persistStudentSessions()
      const isFlutterClient = flutterAppOrigins.has(origin)
      if (!isFlutterClient) response.setHeader('set-cookie', studentSessionCookie(sessionToken, request))
      return jsonResponse(response, 200, {
        ok: true,
        ...(isFlutterClient ? { sessionToken } : {}),
        expiresAt,
        studentName: match.studentName ?? 'طالب',
        grade: match.grade ?? 'البكالوريا',
      })
    } catch (error) {
      return jsonResponse(response,
        error instanceof SyntaxError ? 400 : error instanceof RangeError ? 413 : 500,
        { error: error instanceof SyntaxError ? 'صيغة الطلب غير صحيحة.' : error instanceof RangeError ? 'حجم الطلب أكبر من المسموح.' : 'تعذر التحقق من الرمز.' })
    }
  }
  if (request.method === 'POST' && requestUrl.pathname === '/api/requests') {
    try {
      const now = Date.now()
      const clientAddress = trustedClientAddress(request)
      const recentRequests = (registrationRateLimits.get(clientAddress) ?? []).filter((timestamp) => now - timestamp < registrationRateWindowMs)
      if (recentRequests.length >= 4) return jsonResponse(response, 429, { error: 'وصلت إلى الحد المؤقت للطلبات. حاول بعد قليل.' })

      const payload = await readJsonBody(request)
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return jsonResponse(response, 400, { error: 'صيغة الطلب غير صحيحة.' })
      let googleIdentity = null
      if (Object.hasOwn(payload, 'googleIdToken')) {
        if (typeof payload.googleIdToken !== 'string' || payload.googleIdToken.length > 10_000) {
          return jsonResponse(response, 400, { error: 'رمز Google غير صالح.' })
        }
        googleIdentity = await verifyGoogleIdentityToken(payload.googleIdToken)
      }
      const firebaseInstallationId = payload.firebaseInstallationId
      if (firebaseInstallationId !== undefined &&
          (!googleIdentity || typeof firebaseInstallationId !== 'string' ||
            !/^[A-Za-z0-9_-]{20,128}$/.test(firebaseInstallationId))) {
        return jsonResponse(response, 400, { error: 'بيانات جهاز الإشعارات غير صالحة.' })
      }
      const submittedEmail = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : ''
      if (googleIdentity && submittedEmail && submittedEmail !== googleIdentity.email) {
        return jsonResponse(response, 403, { error: 'يجب أن يطابق البريد الإلكتروني حساب Google الموثق.' })
      }
      const name = (typeof payload.name === 'string' ? payload.name : googleIdentity?.displayName ?? '').trim()
      const phone = typeof payload.phone === 'string' ? payload.phone.trim() : ''
      const email = googleIdentity?.email ?? submittedEmail
      const gradeId = Number(payload.gradeId)
      const programType = payload.programType === undefined || payload.programType === 'center' ? 'center' : ''
      const subjectIds = Array.isArray(payload.subjectIds) ? [...new Set(payload.subjectIds.filter((id) => typeof id === 'string'))] : []
      const selectedCount = subjectIds.length
      if (name.length < 2 || name.length > 100 || !/^[+\d\s()-]{7,24}$/.test(phone) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !programType || selectedCount < 1 || selectedCount > 8) {
        return jsonResponse(response, 400, { error: 'تحقق من الاسم والهاتف والبريد والمواد المختارة.' })
      }

      const catalog = await readCatalog()
      if (catalog.settings?.registrationOpen === false || catalog.settings?.registrationOpen === 'false') {
        return jsonResponse(response, 403, { error: 'التسجيل مغلق حالياً. تواصل مع إدارة المركز.' })
      }
      const grade = catalog.grades.find((item) => item.id === gradeId)
      if (!grade) return jsonResponse(response, 400, { error: 'الصف المختار غير موجود.' })
      const selectedSubjects = subjectIds.map((id) => grade.subjects.find((subject) => subject.id === id))
      if (selectedSubjects.some((subject) => !subject)) return jsonResponse(response, 400, { error: 'إحدى المواد المختارة غير متاحة لهذا الصف.' })

      const requests = await readRegistrationRequests()
      const duplicateRequest = requests.find((item) => item.email === email && item.gradeId === gradeId && item.programType === programType && item.status === 'pending')
      if (duplicateRequest) {
        if (!googleIdentity) {
          return jsonResponse(response, 409, { error: 'لديك طلب قيد المراجعة لهذا الصف بالفعل.', requestId: duplicateRequest.id })
        }
        if (duplicateRequest.firebaseUid && duplicateRequest.firebaseUid !== googleIdentity.uid) {
          return jsonResponse(response, 409, { error: 'طلب التسجيل مرتبط مسبقاً بحساب Google آخر.' })
        }
        duplicateRequest.firebaseUid = googleIdentity.uid
        await saveRegistrationRequests(requests)
        if (firebaseInstallationId) savePendingNotificationDevice(duplicateRequest.id, firebaseInstallationId)
        return jsonResponse(response, 200, accountRequestResponse(duplicateRequest))
      }

      const accountRequest = {
        id: randomUUID(),
        name,
        phone,
        email,
        gradeId,
        gradeTitle: grade.title,
        programType,
        subjectIds,
        subjectNames: selectedSubjects.map((subject) => subject.name),
        status: 'pending',
        statusMessage: '',
        createdAt: new Date(now).toISOString(),
        ...(googleIdentity ? { firebaseUid: googleIdentity.uid } : {}),
      }
      requests.unshift(accountRequest)
      await saveRegistrationRequests(requests)
      if (firebaseInstallationId) savePendingNotificationDevice(accountRequest.id, firebaseInstallationId)
      recentRequests.push(now)
      registrationRateLimits.set(clientAddress, recentRequests)
      return jsonResponse(response, 201, accountRequestResponse(accountRequest))
    } catch (error) {
      const invalidRequest = error instanceof SyntaxError
      const tooLargeRequest = error instanceof RangeError
      if (error instanceof FirebaseConfigurationError) {
        console.error('Firebase authentication is not configured:', error.message)
        return jsonResponse(response, 503, { error: 'تسجيل Google غير مهيأ على الخادم حالياً.' })
      }
      if (error instanceof FirebaseIdentityError) {
        return jsonResponse(response, 401, { error: 'تعذر التحقق من حساب Google. سجّل الدخول مجدداً.' })
      }
      return jsonResponse(response, tooLargeRequest ? 413 : invalidRequest ? 400 : 500, {
        error: tooLargeRequest ? 'حجم الطلب أكبر من المسموح.' : invalidRequest ? 'صيغة الطلب غير صحيحة.' : 'تعذر حفظ طلب التسجيل.',
      })
    }
  }
  if (request.method === 'GET' && requestUrl.pathname === '/api/my-requests') {
    const token = getAccessToken(request, requestUrl)
    const session = getValidAccessSession(token)
    if (!session) return jsonResponse(response, 401, { error: 'سجّل الدخول بكودك وبريدك لمتابعة الطلبات.' })
    try {
      const subscriptions = await readSubscriptions()
      if (!findSessionSubscription(subscriptions, session)) {
        await revokeStudentSession(token)
        return jsonResponse(response, 403, { error: 'الاشتراك غير فعال.' })
      }
      const requests = await readRegistrationRequests()
      const items = requests.filter((item) => String(item.email ?? '').toLowerCase() === session.email).map(accountRequestResponse)
      return jsonResponse(response, 200, { items })
    } catch {
      return jsonResponse(response, 500, { error: 'تعذر قراءة طلبات الطالب.' })
    }
  }
  const requestStatusMatch = request.method === 'GET' && requestUrl.pathname.match(/^\/api\/requests\/([\da-f-]{36})$/i)
  if (requestStatusMatch) {
    try {
      const token = getAccessToken(request, requestUrl)
      const session = getValidAccessSession(token)
      if (!session) return jsonResponse(response, 401, { error: 'سجّل الدخول لمتابعة حالة الطلب.' })
      const subscriptions = await readSubscriptions()
      if (!findSessionSubscription(subscriptions, session)) {
        await revokeStudentSession(token)
        return jsonResponse(response, 403, { error: 'الاشتراك غير فعال.' })
      }
      const requests = await readRegistrationRequests()
      const accountRequest = requests.find((item) => item.id === requestStatusMatch[1])
      if (!accountRequest || String(accountRequest.email ?? '').toLowerCase() !== session.email) {
        return jsonResponse(response, 404, { error: 'لم نعثر على طلب التسجيل.' })
      }
      return jsonResponse(response, 200, accountRequestResponse(accountRequest))
    } catch {
      return jsonResponse(response, 500, { error: 'تعذر قراءة حالة الطلب.' })
    }
  }
  return jsonResponse(response, 404, { error: 'المسار غير موجود.' })
})

async function main() {
  await loadLocalEnvironment()
  workerBridge = createWorkerBridge({
    keys: parseWorkerBridgeKeys(process.env.WORKER_BRIDGE_KEYS),
    store: dataStore,
    dependencies: {
      verifyGoogleIdentityToken,
      sendFirebasePush,
      hashAccessCode,
      matchesAccessCode,
    },
  })
  await initializeRuntimeData({
    dataDirectory,
    catalogSeedPath: resolve(projectDirectory, 'server', 'catalog.json'),
  })
  migrateLegacyData(dataStore, dataDirectory)
  await normalizeCatalogGradeOptions()
  await readSubscriptions()
  await loadStudentSessions()
  await runRewardJobs()
  const rewardExpiryTimer = setInterval(async () => {
    try {
      await runRewardJobs()
    } catch (error) {
      console.error('Reward schedule task failed:', error.message)
    }
  }, 24 * 60 * 60 * 1000)
  rewardExpiryTimer.unref()
  const port = Number(process.env.PORT ?? process.env.API_PORT ?? 3001)
  const host = process.env.API_HOST ?? '0.0.0.0'
  apiServer.listen(port, host, () => {
    console.log(`Server listening on http://${host}:${port}`)
  })
}

void main().catch((error) => {
  console.error(error)
  process.exit(1)
})

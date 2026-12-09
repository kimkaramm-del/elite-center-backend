import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { calculateRewardSummary, validRewardMonth } from './rewards.js'

const sessionDurationMs = 8 * 60 * 60 * 1000
const marksPreviewDurationMs = 15 * 60 * 1000
const maxAdminLoginAttempts = 8
const adminLoginWindowMs = 15 * 60 * 1000
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const staffRoles = new Set(['admin', 'manager', 'teacher', 'staff', 'counselor'])
const attendanceStatuses = new Set(['present', 'absent', 'late', 'excused'])
const staffRoleLabels = {
  manager: 'مدير',
  teacher: 'أستاذ',
  counselor: 'موجّه',
  admin: 'مدير',
  staff: 'موظف',
}

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex')
}

function adminCookie(token, request, clear = false) {
  const secure = Boolean(request.socket.encrypted) ||
    process.env.TRUST_PROXY === 'true' && request.headers['x-forwarded-proto'] === 'https'
  return `elite_admin_session=${clear ? '' : encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=${secure ? 'None' : 'Lax'}; Max-Age=${clear ? 0 : sessionDurationMs / 1000}${secure ? '; Secure' : ''}`
}

function getCookie(request) {
  const cookie = (request.headers.cookie ?? '').split(';').map((part) => part.trim())
    .find((part) => part.startsWith('elite_admin_session='))
  if (!cookie) return ''
  try {
    return decodeURIComponent(cookie.slice('elite_admin_session='.length))
  } catch {
    return ''
  }
}

function validGradeCatalog(catalog) {
  const gradeIds = new Set()
  return catalog && typeof catalog === 'object' && !Array.isArray(catalog) &&
    Array.isArray(catalog.grades) && catalog.grades.length <= 20 &&
    catalog.grades.every((grade) => {
      if (!grade || typeof grade !== 'object' || Array.isArray(grade)) return false
      if (gradeIds.has(grade.id)) return false
      gradeIds.add(grade.id)
      const subjectIds = new Set()
      return (
        Number.isInteger(grade.id) && grade.id >= 1 && grade.id <= 20 &&
        typeof grade.name === 'string' && grade.name.trim().length > 0 && grade.name.trim().length <= 100 &&
        typeof grade.title === 'string' && grade.title.trim().length > 0 && grade.title.trim().length <= 100 &&
        typeof grade.stage === 'string' && grade.stage.trim().length > 0 && grade.stage.trim().length <= 100 &&
        Array.isArray(grade.subjects) && grade.subjects.length <= 100 &&
        grade.subjects.every((subject) => {
          if (!subject || typeof subject !== 'object' || Array.isArray(subject)) return false
          if (subjectIds.has(subject.id)) return false
          subjectIds.add(subject.id)
          return (
            typeof subject.id === 'string' && /^[A-Za-z0-9_-]{1,24}$/.test(subject.id) &&
            typeof subject.name === 'string' && subject.name.trim().length > 0 && subject.name.trim().length <= 100 &&
            Number.isFinite(Number(subject.price)) && Number(subject.price) >= 0 &&
            typeof subject.currency === 'string' && subject.currency.length <= 8 &&
            Array.isArray(subject.teachers) && subject.teachers.every((teacher) => typeof teacher === 'string' && teacher.length <= 100)
          )
        })
      )
    }) &&
    (!catalog.news || Array.isArray(catalog.news) && catalog.news.length <= 500 && catalog.news.every((item) =>
      item && typeof item === 'object' && !Array.isArray(item) &&
      typeof item.id === 'string' && /^[\w-]{1,100}$/.test(item.id) &&
      typeof item.title === 'string' && item.title.trim().length > 0 && item.title.length <= 150 &&
      typeof (item.description ?? item.summary) === 'string' && (item.description ?? item.summary).length <= 1000 &&
      typeof (item.link ?? '') === 'string' && (item.link ?? '').length <= 500 &&
      (!item.link || (() => {
        try { return ['http:', 'https:'].includes(new URL(item.link).protocol) } catch { return false }
      })())
    )) &&
    catalog.settings && typeof catalog.settings === 'object' && !Array.isArray(catalog.settings)
}

function subscriptionSummary(entry) {
  const { code: _code, codeHash: _codeHash, codeSalt: _codeSalt, ...safeEntry } = entry
  return safeEntry
}

function normalizedEnrollmentLabel(value) {
  return String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('ar')
}

function isEnrolledForMark(subscription, requests, grade, subject) {
  const registration = requests.find((item) => item.id === subscription.requestId)
  const storedGradeId = subscription.gradeId ?? registration?.gradeId
  const gradeId = Number(storedGradeId)
  const gradeLabels = [grade.name, grade.title].map(normalizedEnrollmentLabel)
  const subscriptionGrade = normalizedEnrollmentLabel(subscription.grade)
  const registrationGrade = normalizedEnrollmentLabel(registration?.gradeTitle)
  const hasGradeId = storedGradeId !== undefined && storedGradeId !== null && Number.isInteger(gradeId)
  const matchesGrade = hasGradeId
    ? gradeId === grade.id
    : gradeLabels.includes(subscriptionGrade) || gradeLabels.includes(registrationGrade)
  if (!matchesGrade) return false

  const subjectIds = [
    ...(Array.isArray(subscription.subjectIds) ? subscription.subjectIds : []),
    ...(Array.isArray(registration?.subjectIds) ? registration.subjectIds : []),
  ]
  const subjectNames = [
    ...(Array.isArray(subscription.subjectNames) ? subscription.subjectNames : []),
    ...(Array.isArray(registration?.subjectNames) ? registration.subjectNames : []),
  ].map(normalizedEnrollmentLabel)
  if (!subjectIds.length && !subjectNames.length) return true
  return subjectIds.includes(subject.id) || subjectNames.includes(normalizedEnrollmentLabel(subject.name))
}

function staffAccessRole(role) {
  return {
    manager: 'admin',
    admin: 'admin',
    teacher: 'teacher',
    staff: 'staff',
    counselor: 'staff',
  }[role] ?? null
}

function teacherOwnsClass(account, profile, grade, subject) {
  if (profile.active === false) return false

  const classKey = `${grade.id}:${subject.id}`
  const assignedClasses = [
    ...(Array.isArray(account.classes) ? account.classes : []),
    ...(Array.isArray(profile.classes) ? profile.classes : []),
    ...(Array.isArray(account.classIds) ? account.classIds : []),
    ...(Array.isArray(profile.classIds) ? profile.classIds : []),
  ]
  if (assignedClasses.some((entry) => {
    if (typeof entry === 'string') {
      return [classKey, `${grade.id}/${subject.id}`].includes(entry)
    }
    return entry && typeof entry === 'object' &&
      Number(entry.gradeId) === grade.id && entry.subjectId === subject.id
  })) return true

  const gradeIds = [
    ...(Array.isArray(account.gradeIds) ? account.gradeIds : []),
    ...(Array.isArray(profile.gradeIds) ? profile.gradeIds : []),
  ]
  const subjects = [
    ...(Array.isArray(account.subjects) ? account.subjects : []),
    ...(Array.isArray(profile.subjects) ? profile.subjects : []),
  ].map(normalizedEnrollmentLabel)
  if (gradeIds.some((id) => Number(id) === grade.id) &&
      [subject.id, subject.name].some((value) =>
        subjects.includes(normalizedEnrollmentLabel(value)))) return true

  const identities = [
    account.id,
    account.uid,
    account.email,
    account.name,
    profile.uid,
    profile.email,
    profile.displayName,
  ].filter((value) => typeof value === 'string').map(normalizedEnrollmentLabel)
  return Array.isArray(subject.teachers) && subject.teachers.some((name) =>
    identities.includes(normalizedEnrollmentLabel(name)))
}

function isValidDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function createAdminApi({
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
  readAttendance,
  updateAttendance,
}) {
  const sessions = new Map()
  const staffSessions = new Map()
  const loginAttempts = new Map()
  const staffLoginAttempts = new Map()
  const previews = new Map()
  const loginMapMaximumEntries = 10_000

  function trustedClientAddress(request) {
    if (process.env.TRUST_PROXY === 'true') {
      const forwarded = request.headers['x-forwarded-for']
      if (typeof forwarded === 'string' && forwarded.trim()) {
        return forwarded.split(',')[0].trim()
      }
    }
    return request.socket.remoteAddress ?? 'unknown'
  }

  function pruneLoginAttempts() {
    const now = Date.now()
    for (const map of [loginAttempts, staffLoginAttempts]) {
      for (const [key, timestamps] of map) {
        const recent = timestamps.filter((timestamp) => now - timestamp < adminLoginWindowMs)
        if (recent.length) map.set(key, recent)
        else map.delete(key)
      }
      if (map.size > loginMapMaximumEntries) {
        const excess = map.size - loginMapMaximumEntries
        const keys = map.keys()
        for (let index = 0; index < excess; index += 1) {
          const entry = keys.next()
          if (entry.done) break
          map.delete(entry.value)
        }
      }
    }
  }
  const loginCleanup = setInterval(pruneLoginAttempts, 60_000)
  loginCleanup.unref()

  function authenticated(request) {
    const token = getCookie(request)
    if (!token) return false
    const id = tokenHash(token)
    const expiresAt = sessions.get(id)
    if (!expiresAt || expiresAt <= Date.now()) {
      sessions.delete(id)
      return false
    }
    return id
  }

  function csrfIsValid(request, allowedOrigins) {
    const origin = request.headers.origin
    let sameOrigin = false
    try {
      sameOrigin = new URL(origin).host === request.headers.host
    } catch {}
    return request.headers['x-elite-csrf'] === '1' &&
      Boolean(origin) && (allowedOrigins.has(origin) || sameOrigin)
  }

  async function getDashboardData(principal) {
    const [catalog, dataRequests, dataSubscriptions, staff, community, teachers] = await Promise.all([
      readCatalog(),
      readRegistrationRequests(),
      readSubscriptions(),
      readStaffAccounts(),
      communityStore.read(),
      readTeacherProfiles(),
    ])
    const data = {
      catalog: { ...catalog, digitalCourses: undefined },
      requests: dataRequests.map((item) => Object.fromEntries(
        Object.entries(item).filter(([key]) => !key.startsWith('telegram')),
      )),
      subscriptions: dataSubscriptions.codes.map(subscriptionSummary),
      staff: staff.accounts.map(staffSummary),
      teachers: Object.values(teachers).map((teacher) => ({
        uid: teacher.uid,
        email: teacher.email,
        displayName: teacher.displayName,
        specialty: teacher.specialty ?? '',
        title: teacher.title ?? '',
        subjects: Array.isArray(teacher.subjects) ? teacher.subjects : [],
        active: teacher.active === true,
        createdAt: teacher.createdAt,
        approvedAt: teacher.approvedAt ?? null,
        invited: String(teacher.uid).startsWith('invite:'),
      })).sort((left, right) => left.displayName.localeCompare(right.displayName, 'ar')),
      announcements: community.announcements,
      reports: community.reports,
      posts: community.posts,
      marks: community.marks,
      imports: community.imports,
      rewards: readRewards(),
    }
    if (principal.role === 'staff') {
      return { ...data, rewards: undefined, staff: [], teachers: [], imports: [] }
    }
    if (principal.role !== 'teacher') return data

    const teacherProfile = await getTeacherProfile(principal.account)
    const classes = catalog.grades.map((grade) => ({
      ...grade,
      subjects: grade.subjects.filter((subject) =>
        teacherOwnsClass(principal.account, teacherProfile, grade, subject)),
    })).filter((grade) => grade.subjects.length > 0)
    const requests = await readRegistrationRequests()
    const subscriptions = (await readSubscriptions()).codes
    const allowedSubscriptions = subscriptions.filter((subscription) =>
      subscription.active !== false && classes.some((grade) =>
        grade.subjects.some((subject) =>
          isEnrolledForMark(subscription, requests, grade, subject))))
    const allowedStudentIds = new Set(allowedSubscriptions.map((item) => item.id))
    const allowedSubjectNames = new Set(classes.flatMap((grade) =>
      grade.subjects.map((subject) => normalizedEnrollmentLabel(subject.name))))
    return {
      ...data,
      catalog: { ...data.catalog, grades: classes },
      requests: [],
      subscriptions: allowedSubscriptions.map(subscriptionSummary),
      staff: [],
      teachers: [],
      announcements: [],
      reports: [],
      posts: [],
      marks: community.marks.filter((mark) =>
        allowedStudentIds.has(mark.subscriptionId) &&
        allowedSubjectNames.has(normalizedEnrollmentLabel(mark.subject))),
      rewards: undefined,
      imports: [],
    }
  }

  async function getTeacherProfile(account) {
    const profiles = await readTeacherProfiles()
    return Object.values(profiles).find((profile) =>
      String(profile.email ?? '').toLowerCase() === String(account.email ?? '').toLowerCase()) ?? account
  }

  async function teacherCanAccessClass(account, grade, subject) {
    const profile = await getTeacherProfile(account)
    return teacherOwnsClass(account, profile, grade, subject)
  }

  async function getClassRoster(grade, subject) {
    const [subscriptions, requests] = await Promise.all([
      readSubscriptions(),
      readRegistrationRequests(),
    ])
    return subscriptions.codes
      .filter((item) =>
        item.active !== false &&
        typeof item.id === 'string' &&
        item.id.length > 0 &&
        isEnrolledForMark(item, requests, grade, subject))
      .map((item) => ({
        id: item.id,
        studentName: String(item.studentName ?? 'طالب').slice(0, 100),
        grade: String(item.grade ?? grade.title).slice(0, 100),
      }))
      .sort((left, right) => left.studentName.localeCompare(right.studentName, 'ar'))
  }

  async function canAccessClass(principal, grade, subject) {
    if (principal.role !== 'teacher') return true
    return teacherCanAccessClass(principal.account, grade, subject)
  }

  function roleCanAccessPath(role, method, pathname) {
    if (role === 'admin') return true
    if (role === 'teacher' && method === 'GET' && pathname === '/api/admin/rewards/review') return true
    if (role === 'teacher' && method === 'POST' && pathname === '/api/admin/rewards') return true
    if (pathname === '/api/admin/rewards') return false
    if (method === 'GET' && pathname === '/api/admin/data') return true
    if (['GET', 'POST'].includes(method) && pathname === '/api/admin/attendance') return true
    return role === 'teacher' && (
      method === 'GET' && pathname === '/api/admin/marks/roster' ||
      method === 'POST' && pathname === '/api/admin/marks/entry'
    )
  }

  function rewardMonthIsClosed(month) {
    const rewards = readRewards()
    return rewards.closedMonths.includes(month) ||
      rewards.statements.some((item) => item.month === month)
  }

  function staffSummary(account) {
    const { codeHash: _codeHash, codeSalt: _codeSalt, ...safeAccount } = account
    return {
      ...safeAccount,
      accessRole: staffAccessRole(account.role),
      roleLabel: staffRoleLabels[account.role],
    }
  }

  async function getStaffSession(token) {
    if (!token) return null
    const id = tokenHash(token)
    const session = staffSessions.get(id)
    if (!session) return null
    if (session.expiresAt <= Date.now()) {
      staffSessions.delete(id)
      return null
    }
    const { accounts } = await readStaffAccounts()
    const account = accounts.find((item) =>
      item.id === session.accountId && item.active !== false && staffRoles.has(item.role))
    if (!account) {
      staffSessions.delete(id)
      return null
    }
    return staffSummary(account)
  }

  async function handle(request, response, requestUrl, allowedOrigins) {
    const { pathname } = requestUrl
    if (!pathname.startsWith('/api/admin/') && !pathname.startsWith('/api/staff/')) return false

    if (request.method === 'POST' && pathname === '/api/staff/login') {
      try {
        const ip = trustedClientAddress(request)
        const now = Date.now()
        const attempts = (staffLoginAttempts.get(ip) ?? []).filter((timestamp) => now - timestamp < adminLoginWindowMs)
        if (attempts.length >= maxAdminLoginAttempts) return jsonResponse(response, 429, { error: 'محاولات كثيرة. انتظر قليلاً ثم حاول مجدداً.' })
        attempts.push(now)
        staffLoginAttempts.set(ip, attempts)
        const payload = await readJsonBody(request, 2000)
        const email = String(payload?.email ?? '').trim().toLowerCase()
        const password = typeof payload?.password === 'string' ? payload.password : ''
        if (!emailPattern.test(email) || password.length < 8 || password.length > 200) {
          return jsonResponse(response, 401, { error: 'بيانات دخول الموظف غير صحيحة.' })
        }
        const { accounts } = await readStaffAccounts()
        const account = accounts.find((item) => item.email === email && item.active !== false)
        if (!account || !staffRoles.has(account.role) ||
            !(await matchesAccessCode(password, account))) {
          return jsonResponse(response, 401, { error: 'بيانات دخول الموظف غير صحيحة.' })
        }
        staffLoginAttempts.delete(ip)
        const token = randomBytes(32).toString('base64url')
        staffSessions.set(tokenHash(token), { accountId: account.id, expiresAt: now + sessionDurationMs })
        return jsonResponse(response, 200, { sessionToken: token, staff: staffSummary(account) })
      } catch (error) {
        const invalid = error instanceof SyntaxError
        const tooLarge = error instanceof RangeError
        if (!invalid && !tooLarge) console.error('Staff login failed:', error.message)
        return jsonResponse(response, tooLarge ? 413 : invalid ? 400 : 500, {
          error: tooLarge ? 'حجم الطلب أكبر من المسموح.' : invalid ? 'صيغة الطلب غير صحيحة.' : 'تعذر تسجيل دخول الموظف.',
        })
      }
    }

    if (pathname === '/api/staff/session' && request.method === 'GET') {
      const token = (request.headers.authorization ?? '').match(/^Bearer\s+(\S+)$/i)?.[1]
      const staff = await getStaffSession(token)
      return staff
        ? jsonResponse(response, 200, { staff })
        : jsonResponse(response, 401, { error: 'سجّل الدخول بحساب الموظف.' })
    }

    if (pathname === '/api/staff/logout' && request.method === 'POST') {
      const token = (request.headers.authorization ?? '').match(/^Bearer\s+(\S+)$/i)?.[1]
      if (token) staffSessions.delete(tokenHash(token))
      return jsonResponse(response, 200, { ok: true })
    }

    if (request.method === 'POST' && pathname === '/api/admin/login') {
      try {
        const configuredCode = process.env.ADMIN_ACCESS_CODE
        if (!configuredCode) return jsonResponse(response, 503, { error: 'رمز دخول الإدارة غير مضبوط على الخادم.' })
        const ip = trustedClientAddress(request)
        const now = Date.now()
        const attempts = (loginAttempts.get(ip) ?? []).filter((timestamp) => now - timestamp < adminLoginWindowMs)
        if (attempts.length >= maxAdminLoginAttempts) return jsonResponse(response, 429, { error: 'محاولات كثيرة. انتظر قليلاً ثم حاول مجدداً.' })
        attempts.push(now)
        loginAttempts.set(ip, attempts)
        const payload = await readJsonBody(request, 1000)
        const submitted = typeof payload?.code === 'string' ? payload.code : ''
        const expectedHash = createHash('sha256').update(configuredCode).digest()
        const submittedHash = createHash('sha256').update(submitted).digest()
        if (!timingSafeEqual(expectedHash, submittedHash)) return jsonResponse(response, 401, { error: 'رمز الدخول غير صحيح.' })
        loginAttempts.delete(ip)
        const token = randomBytes(32).toString('base64url')
        sessions.set(tokenHash(token), now + sessionDurationMs)
        response.setHeader('set-cookie', adminCookie(token, request))
        return jsonResponse(response, 200, { ok: true })
      } catch (error) {
        const tooLarge = error instanceof RangeError
        const invalid = error instanceof SyntaxError
        return jsonResponse(response, tooLarge ? 413 : invalid ? 400 : 500, {
          error: tooLarge ? 'حجم الطلب أكبر من المسموح.' : invalid ? 'صيغة الطلب غير صحيحة.' : 'تعذر تسجيل الدخول إلى لوحة الإدارة.',
        })
      }
    }

    if (request.method === 'GET' && pathname === '/api/admin/session') {
      return authenticated(request)
        ? jsonResponse(response, 200, { authenticated: true })
        : jsonResponse(response, 401, { authenticated: false, error: 'سجّل الدخول إلى لوحة الإدارة.' })
    }

    const bearerToken = (request.headers.authorization ?? '').match(/^Bearer\s+(\S+)$/i)?.[1]
    const staff = bearerToken ? await getStaffSession(bearerToken) : null
    const sessionId = bearerToken ? null : authenticated(request)
    const principal = staff
      ? { role: staff.accessRole, account: staff, sessionId: tokenHash(bearerToken), isStaff: true }
      : sessionId ? { role: 'admin', account: null, sessionId, isStaff: false } : null
    if (!principal) return jsonResponse(response, 401, { error: 'سجّل الدخول إلى لوحة الإدارة.' })
    if (!roleCanAccessPath(principal.role, request.method, pathname)) {
      return jsonResponse(response, 403, { error: 'لا تملك صلاحية الوصول إلى هذا الإجراء.' })
    }
    if (['POST', 'PUT', 'PATCH'].includes(request.method) &&
        pathname !== '/api/admin/logout' &&
        pathname !== '/api/staff/logout' &&
        !String(request.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
      return jsonResponse(response, 415, { error: 'يجب إرسال الطلب بصيغة JSON.' })
    }
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method) &&
        !csrfIsValid(request, allowedOrigins)) {
      return jsonResponse(response, 403, { error: 'تعذر التحقق من مصدر الطلب.' })
    }

    if (request.method === 'POST' && pathname === '/api/admin/logout') {
      if (principal.isStaff) staffSessions.delete(principal.sessionId)
      else sessions.delete(sessionId)
      response.setHeader('set-cookie', adminCookie('', request, true))
      return jsonResponse(response, 200, { ok: true })
    }
    if (request.method === 'GET' && pathname === '/api/admin/data') {
      try {
        return jsonResponse(response, 200, await getDashboardData(principal))
      } catch (error) {
        console.error('Admin dashboard data could not be loaded:', error.message)
        return jsonResponse(response, 500, { error: 'تعذر تحميل بيانات لوحة الإدارة.' })
      }
    }

    try {
      if (request.method === 'POST' && pathname === '/api/admin/teachers') {
        const payload = await readJsonBody(request)
        const email = String(payload?.email ?? '').trim().toLowerCase()
        const displayName = String(payload?.displayName ?? '').trim()
        const specialty = String(payload?.specialty ?? '').trim()
        const title = String(payload?.title ?? '').trim()
        const subjects = Array.isArray(payload?.subjects) ? payload.subjects : []
        if (!emailPattern.test(email) || email.length > 200) return jsonResponse(response, 400, { error: 'بريد الأستاذ غير صالح.' })
        if (displayName.length < 2 || displayName.length > 100) return jsonResponse(response, 400, { error: 'اسم الأستاذ يجب أن يكون بين حرفين و100 حرف.' })
        if (specialty.length > 100 || title.length > 100) return jsonResponse(response, 400, { error: 'التخصص أو المسمى غير صالح.' })
        if (subjects.length > 12 || subjects.some((subject) => typeof subject !== 'string' || !subject.trim() || subject.trim().length > 100)) {
          return jsonResponse(response, 400, { error: 'قائمة المواد غير صالحة.' })
        }
        const teachers = await readTeacherProfiles()
        if (Object.values(teachers).some((teacher) => String(teacher.email ?? '').toLowerCase() === email)) {
          return jsonResponse(response, 409, { error: 'يوجد أستاذ بهذا البريد مسبقاً.' })
        }
        const now = new Date().toISOString()
        const uid = `invite:${randomUUID()}`
        teachers[uid] = {
          uid, email, displayName, specialty, title,
          subjects: [...new Set(subjects.map((subject) => subject.trim()))],
          active: true, createdAt: now, approvedAt: now, invited: true,
        }
        await saveTeacherProfiles(teachers)
        return jsonResponse(response, 201, { uid, email, displayName, active: true })
      }

      const teacherMatch = pathname.match(/^\/api\/admin\/teachers\/([^/]+)$/)
      let teacherUid = ''
      if (teacherMatch) {
        try {
          teacherUid = decodeURIComponent(teacherMatch[1])
        } catch {
          teacherUid = ''
        }
      }
      if (teacherMatch && request.method === 'DELETE' &&
          /^[A-Za-z0-9_.:-]{1,128}$/.test(teacherUid)) {
        const teachers = await readTeacherProfiles()
        if (!teachers[teacherUid]) return jsonResponse(response, 404, { error: 'حساب الأستاذ غير موجود.' })
        await revokeTeacherSessions(teacherUid)
        delete teachers[teacherUid]
        await saveTeacherProfiles(teachers)
        return jsonResponse(response, 200, { ok: true })
      }
      if (teacherMatch && request.method === 'PATCH' &&
          /^[A-Za-z0-9_.:-]{1,128}$/.test(teacherUid)) {
        const payload = await readJsonBody(request)
        const teachers = await readTeacherProfiles()
        const teacher = teachers[teacherUid]
        if (!teacher) return jsonResponse(response, 404, { error: 'حساب الأستاذ غير موجود.' })

        if (payload?.displayName !== undefined) {
          if (typeof payload.displayName !== 'string' || payload.displayName.trim().length < 2 || payload.displayName.trim().length > 100) {
            return jsonResponse(response, 400, { error: 'اسم الأستاذ يجب أن يكون بين حرفين و100 حرف.' })
          }
          teacher.displayName = payload.displayName.trim()
        }
        if (payload?.specialty !== undefined) {
          if (typeof payload.specialty !== 'string' || payload.specialty.trim().length > 100) {
            return jsonResponse(response, 400, { error: 'التخصص غير صالح.' })
          }
          teacher.specialty = payload.specialty.trim()
        }
        if (payload?.title !== undefined) {
          if (typeof payload.title !== 'string' || payload.title.trim().length > 100) {
            return jsonResponse(response, 400, { error: 'المسمى الوظيفي غير صالح.' })
          }
          teacher.title = payload.title.trim()
        }
        if (payload?.subjects !== undefined) {
          if (!Array.isArray(payload.subjects) || payload.subjects.length > 12 ||
              payload.subjects.some((subject) => typeof subject !== 'string' || !subject.trim() || subject.trim().length > 100)) {
            return jsonResponse(response, 400, { error: 'قائمة المواد غير صالحة.' })
          }
          teacher.subjects = [...new Set(payload.subjects.map((subject) => subject.trim()))]
        }
        if (payload?.active !== undefined) {
          if (typeof payload.active !== 'boolean') return jsonResponse(response, 400, { error: 'حالة الاعتماد غير صالحة.' })
          teacher.active = payload.active
          teacher.approvedAt = payload.active ? teacher.approvedAt ?? new Date().toISOString() : null
        }
        await saveTeacherProfiles(teachers)
        if (teacher.active !== true) await revokeTeacherSessions(teacher.uid)
        return jsonResponse(response, 200, {
          uid: teacher.uid,
          email: teacher.email,
          displayName: teacher.displayName,
          specialty: teacher.specialty ?? '',
          title: teacher.title ?? '',
          subjects: teacher.subjects ?? [],
          active: teacher.active === true,
          createdAt: teacher.createdAt,
          approvedAt: teacher.approvedAt ?? null,
        })
      }

      if (request.method === 'PUT' && pathname === '/api/admin/catalog') {
        const catalog = await readJsonBody(request, 1_000_000)
        if (!validGradeCatalog(catalog)) return jsonResponse(response, 400, { error: 'بيانات الكتالوج غير صالحة.' })
        const existingCatalog = await readCatalog()
        catalog.digitalCourses = existingCatalog.digitalCourses
        await saveCatalog(catalog)
        return jsonResponse(response, 200, { ok: true })
      }

      if (request.method === 'POST' && pathname === '/api/admin/requests') {
        const payload = await readJsonBody(request)
        if (!['approved', 'rejected'].includes(payload?.status) || typeof payload.id !== 'string') {
          return jsonResponse(response, 400, { error: 'إجراء الطلب غير صالح.' })
        }
        const requests = await readRegistrationRequests()
        const target = requests.find((item) => item.id === payload.id)
        if (!target) return jsonResponse(response, 404, { error: 'الطلب غير موجود.' })
        if (target.status !== 'pending') return jsonResponse(response, 409, { error: 'تمت معالجة هذا الطلب مسبقاً.' })
        const subscriptions = await readSubscriptions()
        let issuedCode = ''
        let subscription = subscriptions.codes.find((item) => item.requestId === target.id)
        if (payload.status === 'approved') {
          if (!emailPattern.test(String(target.email ?? ''))) return jsonResponse(response, 400, { error: 'لا يمكن قبول الطلب قبل إضافة بريد إلكتروني صحيح.' })
          issuedCode = generateAccessCode()
          const codeHash = await hashAccessCode(issuedCode)
          if (subscription) {
            Object.assign(subscription, codeHash)
            subscription.active = true
            await revokeStudentSessions(subscription.id)
            await unlinkFirebaseStudent(subscription.id)
          } else {
            subscription = {
              id: randomUUID(),
              ...codeHash,
              email: target.email.toLowerCase(),
              studentName: target.name,
              phone: target.phone,
              gradeId: target.gradeId,
              grade: target.gradeTitle,
              programType: target.programType ?? 'center',
              subjectIds: target.subjectIds ?? [],
              subjectNames: target.subjectNames ?? [],
              requestId: target.id,
              active: true,
              createdAt: new Date().toISOString(),
            }
            subscriptions.codes.unshift(subscription)
          }
          await saveSubscriptions(subscriptions)
        } else if (subscription) {
          subscription.active = false
          await revokeStudentSessions(subscription.id)
          await saveSubscriptions(subscriptions)
        }
        target.status = payload.status
        target.codeDeliveryStatus = payload.status === 'approved' ? 'manual' : 'not_applicable'
        await saveRegistrationRequests(requests)
        const statusText = payload.status === 'approved'
          ? 'تمت الموافقة على طلب التسجيل. تواصل مع الإدارة لاستلام كود الدخول.'
          : 'نعتذر، لم تتم الموافقة على طلب التسجيل. تواصل مع إدارة المركز للاستفسار.'
        if (subscription) {
          await communityStore.update((store) => {
            store.notifications.push({
              id: randomUUID(),
              subscriptionId: subscription.id,
              type: 'request',
              referenceId: target.id,
              text: statusText,
              createdAt: new Date().toISOString(),
              readAt: null,
            })
          })
        }
        await pushStudentNotification({
          subscriptionIds: subscription ? [subscription.id] : [],
          requestId: target.id,
          subscriptionIdForRequest: payload.status === 'approved' ? subscription?.id : undefined,
          removeRequestDevices: payload.status === 'rejected',
          title: payload.status === 'approved' ? 'تمت الموافقة على طلبك' : 'تحديث طلب التسجيل',
          body: statusText,
          data: { type: 'request', status: payload.status, referenceId: target.id },
        })
        return jsonResponse(response, 200, { ok: true, request: target, ...(issuedCode ? { code: issuedCode } : {}) })
      }

      const requestMatch = pathname.match(/^\/api\/admin\/requests\/([\da-f-]{36})$/i)
      if (requestMatch && request.method === 'DELETE') {
        const requests = await readRegistrationRequests()
        const index = requests.findIndex((item) => item.id === requestMatch[1])
        if (index < 0) return jsonResponse(response, 404, { error: 'الطلب غير موجود.' })
        requests.splice(index, 1)
        await saveRegistrationRequests(requests)
        return jsonResponse(response, 200, { ok: true })
      }

      if (request.method === 'POST' && pathname === '/api/admin/codes') {
        const payload = await readJsonBody(request)
        const email = String(payload?.email ?? '').trim().toLowerCase()
        const studentName = String(payload?.studentName ?? '').trim()
        const grade = String(payload?.grade ?? '').trim()
        if (!emailPattern.test(email) || !studentName || studentName.length > 100 || !grade || grade.length > 100) {
          return jsonResponse(response, 400, { error: 'أدخل بريداً صحيحاً واسم الطالب والمرحلة.' })
        }
        const subscriptions = await readSubscriptions()
        if (subscriptions.codes.some((item) => String(item.email ?? '').toLowerCase() === email && item.active !== false)) {
          return jsonResponse(response, 409, { error: 'يوجد اشتراك نشط لهذا البريد.' })
        }
        const code = generateAccessCode()
        const entry = {
          id: randomUUID(),
          ...await hashAccessCode(code),
          email,
          studentName,
          grade,
          active: true,
          createdAt: new Date().toISOString(),
        }
        subscriptions.codes.unshift(entry)
        await saveSubscriptions(subscriptions)
        return jsonResponse(response, 201, { item: subscriptionSummary(entry), code })
      }

      const codeMatch = pathname.match(/^\/api\/admin\/codes\/([\da-f-]{36})$/i)
      if (codeMatch) {
        const subscriptions = await readSubscriptions()
        const item = subscriptions.codes.find((entry) => entry.id === codeMatch[1])
        if (!item) return jsonResponse(response, 404, { error: 'الاشتراك غير موجود.' })
        if (request.method === 'DELETE') {
          await revokeStudentSessions(item.id)
          await unlinkFirebaseStudent(item.id)
          subscriptions.codes.splice(subscriptions.codes.indexOf(item), 1)
          await saveSubscriptions(subscriptions)
          return jsonResponse(response, 200, { ok: true })
        }
        if (request.method === 'PATCH') {
          const payload = await readJsonBody(request)
          if (payload?.action === 'toggle') {
            item.active = item.active === false
            if (!item.active) await revokeStudentSessions(item.id)
            await saveSubscriptions(subscriptions)
            return jsonResponse(response, 200, { item: subscriptionSummary(item) })
          }
          if (payload?.action === 'reissue') {
            const code = generateAccessCode()
            Object.assign(item, await hashAccessCode(code))
            item.active = true
            item.updatedAt = new Date().toISOString()
            await revokeStudentSessions(item.id)
            await unlinkFirebaseStudent(item.id)
            await saveSubscriptions(subscriptions)
            return jsonResponse(response, 200, { item: subscriptionSummary(item), code })
          }
          const email = String(payload?.email ?? item.email ?? '').trim().toLowerCase()
          const studentName = String(payload?.studentName ?? item.studentName ?? '').trim()
          const grade = String(payload?.grade ?? item.grade ?? '').trim()
          if (!emailPattern.test(email) || !studentName || studentName.length > 100 || !grade || grade.length > 100) {
            return jsonResponse(response, 400, { error: 'بيانات الاشتراك غير صالحة.' })
          }
          if (email !== String(item.email ?? '').toLowerCase()) {
            await revokeStudentSessions(item.id)
            await unlinkFirebaseStudent(item.id)
          }
          Object.assign(item, { email, studentName, grade })
          await saveSubscriptions(subscriptions)
          return jsonResponse(response, 200, { item: subscriptionSummary(item) })
        }
      }

      if (request.method === 'POST' && pathname === '/api/admin/announcements') {
        const payload = await readJsonBody(request)
        const action = payload?.action
        if (action === 'publish') {
          const text = typeof payload.text === 'string' ? payload.text.trim() : ''
          if (!text || text.length > 2000) return jsonResponse(response, 400, { error: 'اكتب إعلاناً من 1 إلى 2000 حرف.' })
          const subscriptions = (await readSubscriptions()).codes.filter((item) => item.active !== false)
          const id = randomUUID()
          const createdAt = new Date().toISOString()
          await communityStore.update((store) => {
            store.announcements.unshift({ id, text, createdAt, publishedByAdminId: 'web-admin', archivedAt: null })
            for (const subscription of subscriptions) {
              store.notifications.push({
                id: randomUUID(), subscriptionId: subscription.id, type: 'announcement', referenceId: id,
                text: `إعلان إداري جديد: ${text.slice(0, 150)}`, createdAt, readAt: null,
              })
            }
          })
          await pushStudentNotification({
            subscriptionIds: subscriptions.map((subscription) => subscription.id),
            title: 'إعلان جديد من الإدارة',
            body: text.slice(0, 180),
            data: { type: 'announcement', referenceId: id },
          })
          return jsonResponse(response, 201, { id })
        }
        if (action === 'archive' && typeof payload.id === 'string') {
          const archived = await communityStore.update((store) => {
            const item = store.announcements.find((entry) => entry.id === payload.id)
            if (!item || item.archivedAt) return false
            item.archivedAt = new Date().toISOString()
            return true
          })
          return archived ? jsonResponse(response, 200, { ok: true }) : jsonResponse(response, 404, { error: 'الإعلان غير موجود أو مؤرشف.' })
        }
        if (action === 'edit' && typeof payload.id === 'string') {
          const text = typeof payload.text === 'string' ? payload.text.trim() : ''
          if (!text || text.length > 2000) return jsonResponse(response, 400, { error: 'اكتب إعلاناً من 1 إلى 2000 حرف.' })
          const edited = await communityStore.update((store) => {
            const item = store.announcements.find((entry) => entry.id === payload.id)
            if (!item) return false
            item.text = text
            item.editedAt = new Date().toISOString()
            return true
          })
          return edited ? jsonResponse(response, 200, { ok: true }) : jsonResponse(response, 404, { error: 'الإعلان غير موجود.' })
        }
        if (action === 'delete' && typeof payload.id === 'string') {
          const removed = await communityStore.update((store) => {
            const index = store.announcements.findIndex((entry) => entry.id === payload.id)
            if (index === -1) return false
            store.announcements.splice(index, 1)
            store.notifications = store.notifications.filter((entry) => !(entry.type === 'announcement' && entry.referenceId === payload.id))
            return true
          })
          return removed ? jsonResponse(response, 200, { ok: true }) : jsonResponse(response, 404, { error: 'الإعلان غير موجود.' })
        }
        return jsonResponse(response, 400, { error: 'إجراء الإعلان غير صالح.' })
      }

      const reportMatch = pathname.match(/^\/api\/admin\/reports\/([\da-f-]{36})$/i)
      if (reportMatch && request.method === 'POST') {
        const payload = await readJsonBody(request)
        if (!['hide', 'resolve'].includes(payload?.action)) return jsonResponse(response, 400, { error: 'إجراء الإشراف غير صالح.' })
        const changed = await communityStore.update((store) => {
          const report = store.reports.find((item) => item.id === reportMatch[1])
          if (!report || report.resolvedAt) return false
          report.resolvedAt = new Date().toISOString()
          if (payload.action === 'hide') {
            const post = store.posts.find((item) => item.id === report.postId)
            if (post) post.hiddenAt = report.resolvedAt
          }
          return true
        })
        return changed ? jsonResponse(response, 200, { ok: true }) : jsonResponse(response, 404, { error: 'البلاغ غير موجود أو عولج مسبقاً.' })
      }

      const postMatch = pathname.match(/^\/api\/admin\/posts\/([\da-f-]{36})$/i)
      if (postMatch && request.method === 'POST') {
        const changed = await communityStore.update((store) => {
          const post = store.posts.find((item) => item.id === postMatch[1])
          if (!post || post.hiddenAt) return false
          post.hiddenAt = new Date().toISOString()
          store.bookmarks = store.bookmarks.filter((item) => item.postId !== post.id)
          return true
        })
        return changed ? jsonResponse(response, 200, { ok: true }) : jsonResponse(response, 404, { error: 'المنشور غير موجود أو مخفي.' })
      }

      if (pathname === '/api/admin/rewards/review' && request.method === 'GET' && principal.role === 'teacher') {
        const [rewards, subscriptions, catalog] = await Promise.all([
          Promise.resolve(readRewards()),
          readSubscriptions(),
          readCatalog(),
        ])
        const allowed = new Map()
        for (const assignment of rewards.assignments) {
          const grade = catalog.grades.find((item) => item.id === assignment.gradeId)
          const subject = grade?.subjects.find((item) => item.id === assignment.subjectId)
          if (grade && subject && await canAccessClass(principal, grade, subject)) {
            allowed.set(assignment.id, assignment)
          }
        }
        const names = new Map(subscriptions.codes.map((item) => [item.id, item.studentName ?? 'طالب']))
        const items = rewards.submissions.filter((item) =>
          item.status === 'pending' && allowed.has(item.assignmentId)).map((item) => ({
          ...item,
          studentName: names.get(item.subscriptionId) ?? 'طالب',
          assignmentTitle: allowed.get(item.assignmentId).title,
          subject: allowed.get(item.assignmentId).subject,
        }))
        return jsonResponse(response, 200, { items })
      }

      if (pathname === '/api/admin/rewards' && request.method === 'GET' && principal.role === 'admin') {
        const month = requestUrl.searchParams.get('month') ?? new Date().toISOString().slice(0, 7)
        if (!validRewardMonth(month)) return jsonResponse(response, 400, { error: 'الشهر المطلوب غير صالح.' })
        const [rewards, attendance, community, subscriptions] = await Promise.all([
          Promise.resolve(readRewards()),
          Promise.resolve(readAttendance()),
          communityStore.read(),
          readSubscriptions(),
        ])
        const items = subscriptions.codes.filter((item) =>
          item.active !== false && typeof item.id === 'string').map((item) => {
          const summary = calculateRewardSummary({
            month,
            subscriptionId: item.id,
            attendance: attendance.records ?? [],
            marks: community.marks,
            rewards,
            subscription: item,
          })
          return {
            subscriptionId: item.id,
            studentName: item.studentName ?? 'طالب',
            grade: item.grade ?? '',
            eligible: Boolean(item.gradeId || item.grade || item.requestId),
            ...summary,
          }
        })
        return jsonResponse(response, 200, { month, rewards, items })
      }

      if (pathname === '/api/admin/rewards' && request.method === 'POST') {
        const payload = await readJsonBody(request, 20_000)
        const action = payload?.action
        if (principal.role === 'teacher' && action !== 'review-homework') {
          return jsonResponse(response, 403, { error: 'يُسمح للمعلم بمراجعة واجبات صفوفه فقط.' })
        }
        if (action === 'settings') {
          const cash = payload.cash
          const points = payload.points
          const unclaimedPolicy = payload.unclaimedPolicy
          const maxExcusedAbsences = Number(payload.maxExcusedAbsences)
          const reason = typeof payload.reason === 'string' ? payload.reason.trim() : ''
          if (!cash || !points ||
              ['attendance', 'homework', 'results', 'referral'].some((key) =>
                !Number.isFinite(Number(cash[key])) || Number(cash[key]) < 0 || Number(cash[key]) > 1500 ||
                !Number.isFinite(Number(points[key])) || Number(points[key]) < 0 || Number(points[key]) > 10000) ||
              Object.values(cash).reduce((total, value) => total + Number(value), 0) <= 0 ||
              Object.values(cash).reduce((total, value) => total + Number(value), 0) > 1500 ||
              !Number.isInteger(maxExcusedAbsences) || maxExcusedAbsences < 0 || maxExcusedAbsences > 31 ||
              reason.length < 5 || reason.length > 500 ||
              !['forfeit', 'invoice-credit'].includes(unclaimedPolicy)) {
            return jsonResponse(response, 400, { error: 'تحقق من قواعد البرنامج وسبب التعديل (5 إلى 500 حرف).' })
          }
          updateRewards((rewards) => {
            rewards.settings = {
              cash: Object.fromEntries(['attendance', 'homework', 'results', 'referral'].map((key) => [key, Number(cash[key])])),
              points: Object.fromEntries(['attendance', 'homework', 'results', 'referral'].map((key) => [key, Number(points[key])])),
              cap: 1500,
              maxExcusedAbsences,
              unclaimedPolicy,
            }
            rewards.settingsConfigured = true
            rewards.settingsHistory.push({
              effectiveAt: new Date().toISOString(),
              points: rewards.settings.points,
              cash: rewards.settings.cash,
              cap: 1500,
              changedBy: principal.account?.id ?? 'admin',
              reason,
            })
          })
          return jsonResponse(response, 200, { ok: true })
        }

        if (action === 'assignment') {
          const gradeId = Number(payload.gradeId)
          const subjectId = typeof payload.subjectId === 'string' ? payload.subjectId : ''
          const title = typeof payload.title === 'string' ? payload.title.trim() : ''
          const dueAt = payload.dueAt
          const catalog = await readCatalog()
          const grade = catalog.grades.find((item) => item.id === gradeId)
          const subject = grade?.subjects.find((item) => item.id === subjectId)
          if (!grade || !subject || !title || title.length > 150 || !isValidDate(dueAt)) {
            return jsonResponse(response, 400, { error: 'أدخل صفاً ومادة وعنواناً وتاريخ استحقاق صالحاً.' })
          }
          if (rewardMonthIsClosed(dueAt.slice(0, 7))) {
            return jsonResponse(response, 409, { error: 'لا يمكن نشر واجب ضمن شهر أُغلق كشفه.' })
          }
          const assignment = {
            id: randomUUID(),
            gradeId,
            gradeTitle: grade.title,
            subjectId,
            subject: subject.name,
            title,
            dueAt: `${dueAt}T23:59:59.999Z`,
            status: 'published',
            createdAt: new Date().toISOString(),
            createdBy: principal.account?.id ?? 'admin',
          }
          updateRewards((rewards) => rewards.assignments.push(assignment))
          return jsonResponse(response, 201, { item: assignment })
        }

        if (action === 'review-homework') {
          const submissionId = typeof payload.submissionId === 'string' ? payload.submissionId : ''
          const decision = payload.decision
          const reason = typeof payload.reason === 'string' ? payload.reason.trim() : ''
          if (!/^[\da-f-]{36}$/i.test(submissionId) || !['approve', 'reject'].includes(decision) ||
              decision === 'reject' && (!reason || reason.length > 500)) {
            return jsonResponse(response, 400, { error: 'بيانات مراجعة الواجب غير صالحة؛ سبب الرفض إلزامي.' })
          }
          const currentRewards = readRewards()
          const currentSubmission = currentRewards.submissions.find((item) => item.id === submissionId)
          const currentAssignment = currentRewards.assignments.find((item) =>
            item.id === currentSubmission?.assignmentId)
          if (currentAssignment && rewardMonthIsClosed(currentAssignment.dueAt.slice(0, 7))) {
            return jsonResponse(response, 409, { error: 'أُغلق شهر هذا الواجب؛ سجّل التصحيح كاعتراض على الكشف.' })
          }
          if (principal.role === 'teacher') {
            const rewards = readRewards()
            const assignment = rewards.assignments.find((item) =>
              item.id === rewards.submissions.find((submission) => submission.id === submissionId)?.assignmentId)
            const catalog = await readCatalog()
            const grade = catalog.grades.find((item) => item.id === assignment?.gradeId)
            const subject = grade?.subjects.find((item) => item.id === assignment?.subjectId)
            if (!assignment || !grade || !subject ||
                !(await canAccessClass(principal, grade, subject))) {
              return jsonResponse(response, 403, { error: 'لا تملك صلاحية مراجعة هذا الواجب.' })
            }
          }
          const result = updateRewards((rewards) => {
            const submission = rewards.submissions.find((item) => item.id === submissionId)
            if (!submission || submission.status !== 'pending') return false
            submission.status = decision === 'approve' ? 'approved' : 'rejected'
            submission.reviewedAt = new Date().toISOString()
            submission.reviewedBy = principal.account?.id ?? 'admin'
            submission.reviewReason = reason
            rewards.adjustments.push({
              id: randomUUID(),
              subscriptionId: submission.subscriptionId,
              currency: 'audit',
              amount: 0,
              reason: `مراجعة واجب ${submissionId}: ${submission.status}${reason ? ` — ${reason}` : ''}`,
              createdAt: submission.reviewedAt,
              createdBy: principal.account?.id ?? 'admin',
            })
            return true
          })
          return result
            ? jsonResponse(response, 200, { ok: true })
            : jsonResponse(response, 409, { error: 'تمت مراجعة التسليم أو لم يعد موجوداً.' })
        }

        if (action === 'referral') {
          const referrerSubscriptionId = typeof payload.referrerSubscriptionId === 'string' ? payload.referrerSubscriptionId : ''
          const referredSubscriptionId = typeof payload.referredSubscriptionId === 'string' ? payload.referredSubscriptionId : ''
          const referralCode = typeof payload.referralCode === 'string' ? payload.referralCode.trim().toUpperCase() : ''
          if (!referrerSubscriptionId || !referredSubscriptionId ||
              referrerSubscriptionId === referredSubscriptionId || payload.sameFamilyConfirmed !== true) {
            return jsonResponse(response, 400, { error: 'يجب تحديد طالبين مختلفين وتأكيد أن الإحالة ليست داخل الأسرة نفسها.' })
          }
          const codeOwner = readRewards().referralCodes.find((item) => item.code === referralCode)
          if (!codeOwner || codeOwner.subscriptionId !== referrerSubscriptionId) {
            return jsonResponse(response, 400, { error: 'رمز الإحالة غير معروف أو لا يطابق الطالب المُحيل.' })
          }
          const subscriptions = await readSubscriptions()
          const referrer = subscriptions.codes.find((item) => item.id === referrerSubscriptionId && item.active !== false)
          const referred = subscriptions.codes.find((item) => item.id === referredSubscriptionId && item.active !== false)
          if (!referrer || !referred ||
              String(referrer.email ?? '').toLowerCase() === String(referred.email ?? '').toLowerCase()) {
            return jsonResponse(response, 400, { error: 'يجب أن يكون الطرفان اشتراكين نشطين ومختلفين.' })
          }
          const firstPaymentAt = typeof payload.firstPaymentAt === 'string' && isValidDate(payload.firstPaymentAt)
            ? `${payload.firstPaymentAt}T00:00:00.000Z`
            : ''
          if (!firstPaymentAt || Date.parse(firstPaymentAt) > Date.now() ||
              referred.createdAt && firstPaymentAt.slice(0, 10) < String(referred.createdAt).slice(0, 10)) {
            return jsonResponse(response, 400, { error: 'سجّل تاريخاً صالحاً لدفع أول شهر بعد تسجيل الطالب الجديد.' })
          }
          if (rewardMonthIsClosed(firstPaymentAt.slice(0, 7))) {
            return jsonResponse(response, 409, { error: 'أُغلق شهر الدفع الأول؛ سجّل الإحالة في دورة المكافآت التالية.' })
          }
          const referral = updateRewards((rewards) => {
            if (rewards.referrals.some((item) => item.referredSubscriptionId === referredSubscriptionId)) return null
            const item = {
              id: randomUUID(),
              referrerSubscriptionId,
              referredSubscriptionId,
              referralCode,
              status: 'confirmed',
              firstPaymentAt,
              createdAt: new Date().toISOString(),
              createdBy: principal.account?.id ?? 'admin',
            }
            rewards.referrals.push(item)
            return item
          })
          return referral
            ? jsonResponse(response, 201, { item: referral })
            : jsonResponse(response, 409, { error: 'سُجلت إحالة لهذا الطالب الجديد مسبقاً.' })
        }

        if (action === 'adjust') {
          const subscriptionId = typeof payload.subscriptionId === 'string' ? payload.subscriptionId : ''
          const currency = payload.currency
          const amount = Number(payload.amount)
          const reason = typeof payload.reason === 'string' ? payload.reason.trim() : ''
          const month = payload.month
          const subscriptions = await readSubscriptions()
          if (!subscriptions.codes.some((item) => item.id === subscriptionId) ||
              !['points', 'cash'].includes(currency) || !Number.isFinite(amount) ||
              amount === 0 ||
              currency === 'cash' && Math.abs(amount) > 1500 ||
              currency === 'points' && Math.abs(amount) > 10000 ||
              !validRewardMonth(month) ||
              reason.length < 5 || reason.length > 500) {
            return jsonResponse(response, 400, { error: 'الشهر أو تعديل الرصيد أو سببه غير صالح.' })
          }
          if (rewardMonthIsClosed(month)) {
            return jsonResponse(response, 409, { error: 'أُغلق كشف الشهر المحدد؛ استخدم معالجة الاعتراض لتعديل المبلغ.' })
          }
          const adjustment = {
            id: randomUUID(),
            subscriptionId,
            month,
            currency,
            amount,
            reason,
            createdAt: new Date().toISOString(),
            createdBy: principal.account?.id ?? 'admin',
          }
          updateRewards((rewards) => rewards.adjustments.push(adjustment))
          return jsonResponse(response, 201, { item: adjustment })
        }

        if (action === 'close-month') {
          const result = await closeRewardMonth(
            payload.month,
            principal.account?.id ?? 'admin',
          )
          return jsonResponse(response, result.status, result.status === 201
            ? { count: result.count, reviewUntil: result.reviewUntil }
            : { error: result.error })
        }

        if (action === 'statement') {
          const statementId = typeof payload.statementId === 'string' ? payload.statementId : ''
          const decision = payload.decision
          const reason = typeof payload.reason === 'string' ? payload.reason.trim() : ''
          const result = updateRewards((rewards) => {
            const statement = rewards.statements.find((item) => item.id === statementId)
            if (!statement) return { status: 404, message: 'الكشف غير موجود.' }
            if (decision === 'approve') {
              if (statement.status !== 'review' || Date.now() < Date.parse(statement.reviewUntil) ||
                  statement.objection?.status === 'open') {
                return { status: 409, message: 'لا يمكن اعتماد الكشف قبل انتهاء نافذة الاعتراض وإغلاق الاعتراضات.' }
              }
              statement.status = 'approved'
              statement.approvedAt = new Date().toISOString()
              statement.approvedBy = principal.account?.id ?? 'admin'
              return { status: 200 }
            }
            if (decision === 'resolve-objection') {
              if (statement.objection?.status !== 'open' || !['accept', 'reject'].includes(payload.resolution) ||
                  !reason || reason.length > 500 ||
                  payload.resolution === 'accept' &&
                  (!Number.isFinite(Number(payload.amount)) || Number(payload.amount) < 0 || Number(payload.amount) > 1500)) {
                return { status: 400, message: 'أدخل قراراً وسبباً صالحين لمعالجة الاعتراض.' }
              }
              statement.objection.status = 'resolved'
              statement.objection.resolution = payload.resolution
              statement.objection.response = reason
              statement.objection.resolvedAt = new Date().toISOString()
              if (payload.resolution === 'accept') {
                statement.amount = Number(payload.amount)
              }
              return { status: 200 }
            }
            if (decision === 'pay') {
              const method = payload.method
              const receivedBy = typeof payload.receivedBy === 'string' ? payload.receivedBy.trim() : ''
              const receiptReference = typeof payload.receiptReference === 'string' ? payload.receiptReference.trim() : ''
              if (statement.status !== 'approved' || !['cash', 'invoice-credit'].includes(method) ||
                  receivedBy.length < 2 || receivedBy.length > 100 ||
                  receiptReference.length < 2 || receiptReference.length > 100) {
                return { status: 400, message: 'اعتمد الكشف وأدخل طريقة الصرف واسم المستلم ومرجع توقيع الاستلام.' }
              }
              statement.status = 'paid'
              statement.payment = {
                method,
                receivedBy,
                receiptReference,
                amount: statement.amount,
                paidAt: new Date().toISOString(),
                paidBy: principal.account?.id ?? 'admin',
              }
              return { status: 200 }
            }
            return { status: 400, message: 'قرار الكشف غير صالح.' }
          })
          return result.status === 200
            ? jsonResponse(response, 200, { ok: true })
            : jsonResponse(response, result.status, { error: result.message })
        }
        return jsonResponse(response, 400, { error: 'إجراء المكافآت غير صالح.' })
      }

      if (request.method === 'GET' && pathname === '/api/admin/attendance') {
        const gradeId = Number(requestUrl.searchParams.get('gradeId'))
        const subjectId = requestUrl.searchParams.get('subjectId') ?? ''
        const date = requestUrl.searchParams.get('date') ?? ''
        if (!Number.isInteger(gradeId) || gradeId < 1 ||
            !/^[A-Za-z0-9_-]{1,24}$/.test(subjectId) || !isValidDate(date)) {
          return jsonResponse(response, 400, { error: 'اختر صفاً ومادة وتاريخاً صالحين.' })
        }
        const catalog = await readCatalog()
        const grade = catalog.grades.find((item) => item.id === gradeId)
        const subject = grade?.subjects.find((item) => item.id === subjectId)
        if (!grade || !subject) return jsonResponse(response, 404, { error: 'الصف أو المادة غير موجودين.' })
        if (!(await canAccessClass(principal, grade, subject))) {
          return jsonResponse(response, 403, { error: 'لا تملك صلاحية هذا الصف أو المادة.' })
        }
        const students = await getClassRoster(grade, subject)
        const attendance = await readAttendance()
        const studentIds = new Set(students.map((student) => student.id))
        const records = attendance.records.filter((record) =>
          record.date === date && record.gradeId === gradeId &&
          record.subjectId === subjectId && studentIds.has(record.studentId))
        return jsonResponse(response, 200, { students, records })
      }

      if (request.method === 'POST' && pathname === '/api/admin/attendance') {
        const payload = await readJsonBody(request, 1_000_000)
        const gradeId = Number(payload?.gradeId)
        const subjectId = typeof payload?.subjectId === 'string' ? payload.subjectId : ''
        const date = payload?.date
        if (!Number.isInteger(gradeId) || gradeId < 1 ||
            !/^[A-Za-z0-9_-]{1,24}$/.test(subjectId) || !isValidDate(date) ||
            !Array.isArray(payload?.entries) || payload.entries.length < 1 ||
            payload.entries.length > 5000) {
          return jsonResponse(response, 400, { error: 'تحقق من الصف والمادة والتاريخ وقائمة الحضور.' })
        }
        if (rewardMonthIsClosed(date.slice(0, 7))) {
          return jsonResponse(response, 409, { error: 'أُغلق كشف هذا الشهر ولا يمكن تعديل أحداثه.' })
        }
        const catalog = await readCatalog()
        const grade = catalog.grades.find((item) => item.id === gradeId)
        const subject = grade?.subjects.find((item) => item.id === subjectId)
        if (!grade || !subject) return jsonResponse(response, 404, { error: 'الصف أو المادة غير موجودين.' })
        if (!(await canAccessClass(principal, grade, subject))) {
          return jsonResponse(response, 403, { error: 'لا تملك صلاحية هذا الصف أو المادة.' })
        }
        const students = await getClassRoster(grade, subject)
        const studentsById = new Map(students.map((student) => [student.id, student]))
        const seenStudents = new Set()
        const entries = []
        for (const entry of payload.entries) {
          const studentId = typeof entry?.studentId === 'string' ? entry.studentId : ''
          const status = typeof entry?.status === 'string' ? entry.status : ''
          if (!studentId || seenStudents.has(studentId) || !studentsById.has(studentId) ||
              !attendanceStatuses.has(status)) {
            return jsonResponse(response, 400, { error: 'إحدى سجلات الحضور غير صالحة أو الطالب غير مسجل في المادة.' })
          }
          seenStudents.add(studentId)
          entries.push({ student: studentsById.get(studentId), status })
        }
        const updatedAt = new Date().toISOString()
        await updateAttendance((attendance) => {
          attendance.records = attendance.records.filter((record) =>
            record.date !== date || record.gradeId !== gradeId ||
            record.subjectId !== subjectId || !seenStudents.has(record.studentId))
          for (const { student, status } of entries) {
            attendance.records.push({
              id: `${date}:${gradeId}:${subjectId}:${student.id}`,
              date,
              gradeId,
              gradeTitle: grade.title,
              subjectId,
              subject: subject.name,
              studentId: student.id,
              studentName: student.studentName,
              status,
              recordedBy: principal.account?.id ?? 'admin',
              updatedAt,
            })
          }
        })
        return jsonResponse(response, 200, { saved: entries.length })
      }

      if (request.method === 'GET' && pathname === '/api/admin/student-ids') {
        const subscriptions = await readSubscriptions()
        const items = subscriptions.codes.filter((item) => item.active !== false)
          .map(({ id, studentName, grade }) => ({ id, studentName: studentName ?? '', grade: grade ?? '' }))
        return jsonResponse(response, 200, { items })
      }

      if (request.method === 'GET' && pathname === '/api/admin/marks/roster') {
        const gradeId = Number(requestUrl.searchParams.get('gradeId'))
        const subjectId = requestUrl.searchParams.get('subjectId') ?? ''
        if (!Number.isInteger(gradeId) || gradeId < 1 || !/^[A-Za-z0-9_-]{1,24}$/.test(subjectId)) {
          return jsonResponse(response, 400, { error: 'اختر صفاً ومادة صالحين.' })
        }
        const catalog = await readCatalog()
        const grade = catalog.grades.find((item) => item.id === gradeId)
        const subject = grade?.subjects.find((item) => item.id === subjectId)
        if (!grade || !subject) return jsonResponse(response, 404, { error: 'الصف أو المادة غير موجودين.' })
        if (!(await canAccessClass(principal, grade, subject))) {
          return jsonResponse(response, 403, { error: 'لا تملك صلاحية هذا الصف أو المادة.' })
        }
        const items = await getClassRoster(grade, subject)
        return jsonResponse(response, 200, { items })
      }

      if (request.method === 'POST' && pathname === '/api/admin/marks/entry') {
        const payload = await readJsonBody(request, 1_000_000)
        const gradeId = Number(payload?.gradeId)
        const subjectId = typeof payload?.subjectId === 'string' ? payload.subjectId : ''
        const exam = typeof payload?.exam === 'string' ? payload.exam.trim() : ''
        const term = typeof payload?.term === 'string' ? payload.term.trim() : ''
        const date = payload?.date
        const maxScore = Number(payload?.maxScore)
        if (!Number.isInteger(gradeId) || gradeId < 1 ||
            !/^[A-Za-z0-9_-]{1,24}$/.test(subjectId) ||
            !exam || exam.length > 120 || !term || term.length > 120 ||
            !isValidDate(date) || !Number.isFinite(maxScore) || maxScore <= 0 || maxScore > 100000 ||
            !Array.isArray(payload?.entries) || payload.entries.length < 1 || payload.entries.length > 5000) {
          return jsonResponse(response, 400, { error: 'تحقق من الصف والمادة والاختبار والفصل والتاريخ والدرجات المدخلة.' })
        }
        if (rewardMonthIsClosed(date.slice(0, 7))) {
          return jsonResponse(response, 409, { error: 'أُغلق كشف هذا الشهر ولا يمكن تعديل أحداثه.' })
        }

        const catalog = await readCatalog()
        const grade = catalog.grades.find((item) => item.id === gradeId)
        const subject = grade?.subjects.find((item) => item.id === subjectId)
        if (!grade || !subject) return jsonResponse(response, 404, { error: 'الصف أو المادة غير موجودين.' })
        if (!(await canAccessClass(principal, grade, subject))) {
          return jsonResponse(response, 403, { error: 'لا تملك صلاحية هذا الصف أو المادة.' })
        }
        const [subscriptions, requests] = await Promise.all([
          readSubscriptions(),
          readRegistrationRequests(),
        ])
        const activeSubscriptions = subscriptions.codes.filter((item) => item.active !== false)
        const subscriptionsById = new Map(activeSubscriptions.map((item) => [item.id, item]))
        const seenStudents = new Set()
        const entries = []
        for (const entry of payload.entries) {
          const subscriptionId = typeof entry?.subscriptionId === 'string' ? entry.subscriptionId : ''
          const scoreValue = entry?.score
          const hasScore = typeof scoreValue === 'number' ||
            typeof scoreValue === 'string' && scoreValue.trim() !== ''
          const score = hasScore ? Number(scoreValue) : Number.NaN
          const subscription = subscriptionsById.get(subscriptionId)
          if (!subscriptionId || seenStudents.has(subscriptionId) ||
              !Number.isFinite(score) || score < 0 || score > maxScore ||
              !subscription || !isEnrolledForMark(subscription, requests, grade, subject)) {
            return jsonResponse(response, 400, { error: 'إحدى العلامات غير صالحة أو أن الطالب غير مسجل في هذه المادة.' })
          }
          seenStudents.add(subscriptionId)
          entries.push({ subscriptionId, score })
        }

        const batchId = randomUUID()
        const result = await communityStore.update((store) => {
          const importedAt = new Date().toISOString()
          let replacedCount = 0
          for (const entry of entries) {
            const record = {
              id: randomUUID(),
              subscriptionId: entry.subscriptionId,
              subject: subject.name,
              exam,
              term,
              score: entry.score,
              maxScore,
              date,
              batchId,
              createdAt: importedAt,
            }
            const key = [record.subscriptionId, record.subject, record.exam, record.term].join('\u0000')
            const index = store.marks.findIndex((item) =>
              [item.subscriptionId, item.subject, item.exam, item.term].join('\u0000') === key)
            if (index < 0) store.marks.push(record)
            else {
              store.marks[index] = { ...store.marks[index], ...record }
              replacedCount += 1
            }
            store.notifications.push({
              id: randomUUID(),
              subscriptionId: entry.subscriptionId,
              type: 'marks',
              referenceId: batchId,
              text: 'نُشرت علامات جديدة في ملفك الدراسي.',
              createdAt: importedAt,
              readAt: null,
            })
          }
          store.imports.push({
            id: randomUUID(),
            source: 'manual',
            batchId,
            gradeId,
            gradeTitle: grade.title,
            subjectId,
            subject: subject.name,
            exam,
            term,
            rowCount: entries.length,
            replacedCount,
            importedByAdminId: 'web-admin',
            importedAt,
          })
          return { count: entries.length, replacedCount, batchId }
        })
        await pushStudentNotification({
          subscriptionIds: entries.map((entry) => entry.subscriptionId),
          title: 'نُشرت علامات جديدة',
          body: `أُضيفت علامات ${subject.name} إلى ملفك الدراسي.`,
          data: { type: 'marks', referenceId: result.batchId },
        })
        return jsonResponse(response, 200, result)
      }

      if (request.method === 'POST' && pathname === '/api/admin/marks/preview') {
        const payload = await readJsonBody(request, 7_000_000)
        if (typeof payload?.file !== 'string' || payload.file.length > 7_000_000) {
          return jsonResponse(response, 400, { error: 'ملف العلامات غير صالح أو أكبر من الحد المسموح.' })
        }
        const buffer = Buffer.from(payload.file, 'base64')
        const subscriptions = (await readSubscriptions()).codes.filter((item) => item.active !== false)
        const preview = await inspectMarksWorkbook(buffer, subscriptions)
        const community = await communityStore.read()
        const existingKeys = new Set(community.marks.map((item) => [item.subscriptionId, item.subject, item.exam, item.term].join('\u0000')))
        const overwriteCount = preview.records.filter((row) => row.valid && existingKeys.has([row.studentId, row.subject, row.exam, row.term].join('\u0000'))).length
        previews.set(preview.previewId, { preview, overwriteCount, sessionId, expiresAt: Date.now() + marksPreviewDurationMs })
        return jsonResponse(response, 200, {
          previewId: preview.previewId,
          fileHash: preview.fileHash,
          rowCount: preview.rowCount,
          validCount: preview.validCount,
          blockingCount: preview.blockingCount,
          overwriteCount,
          rows: preview.rows,
        })
      }

      const markConfirm = pathname.match(/^\/api\/admin\/marks\/preview\/([\da-f-]{36})\/confirm$/i)
      if (markConfirm && request.method === 'POST') {
        const pending = previews.get(markConfirm[1])
        if (!pending || pending.sessionId !== sessionId || pending.expiresAt <= Date.now()) {
          previews.delete(markConfirm[1])
          return jsonResponse(response, 410, { error: 'انتهت صلاحية المعاينة؛ ارفع الملف مجدداً.' })
        }
        if (pending.preview.blockingCount) return jsonResponse(response, 400, { error: 'لا يمكن استيراد ملف يحتوي على أخطاء.' })
        if (pending.preview.records.some((record) => rewardMonthIsClosed(record.date.slice(0, 7)))) {
          return jsonResponse(response, 409, { error: 'يتضمن الملف أحداثاً لشهر أُغلق كشفه؛ لا يمكن استيراده.' })
        }
        const affected = new Set()
        const result = await communityStore.update((store) => {
          if (store.imports.some((item) => item.fileHash === pending.preview.fileHash)) return { duplicate: true, count: 0 }
          const batchId = pending.preview.fileHash
          const records = pending.preview.records.map((row) => ({
            id: randomUUID(), subscriptionId: row.studentId, subject: row.subject, exam: row.exam,
            term: row.term, score: row.score, maxScore: row.maxScore, date: row.date,
            batchId, createdAt: new Date().toISOString(),
          }))
          for (const record of records) {
            const key = [record.subscriptionId, record.subject, record.exam, record.term].join('\u0000')
            const index = store.marks.findIndex((item) => [item.subscriptionId, item.subject, item.exam, item.term].join('\u0000') === key)
            if (index < 0) store.marks.push(record)
            else store.marks[index] = { ...store.marks[index], ...record }
            affected.add(record.subscriptionId)
          }
          const importedAt = new Date().toISOString()
          store.imports.push({
            id: randomUUID(), fileHash: batchId, rowCount: records.length,
            replacedCount: pending.overwriteCount, importedByAdminId: 'web-admin', importedAt,
          })
          for (const subscriptionId of affected) {
            store.notifications.push({
              id: randomUUID(), subscriptionId, type: 'marks', referenceId: batchId,
              text: 'نُشرت علامات جديدة في ملفك الدراسي.', createdAt: importedAt, readAt: null,
            })
          }
          return { duplicate: false, count: records.length }
        })
        previews.delete(markConfirm[1])
        if (!result.duplicate) {
          await pushStudentNotification({
            subscriptionIds: [...affected],
            title: 'نُشرت علامات جديدة',
            body: 'أُضيفت علامات جديدة إلى ملفك الدراسي.',
            data: { type: 'marks', referenceId: pending.preview.fileHash },
          })
        }
        return jsonResponse(response, 200, result)
      }

      return jsonResponse(response, 404, { error: 'المسار الإداري غير موجود.' })
    } catch (error) {
      const invalid = error instanceof SyntaxError
      const tooLarge = error instanceof RangeError
      if (!invalid && !tooLarge) console.error('Admin API request failed:', error.message)
      return jsonResponse(response, tooLarge ? 413 : invalid ? 400 : 500, {
        error: tooLarge ? 'حجم الطلب أكبر من المسموح.' : invalid ? 'صيغة الطلب أو حجمه غير صالح.' : error.message.match(/[\u0600-\u06FF]/) ? error.message : 'تعذر إتمام العملية الإدارية.',
      })
    }
  }

  return { handle }
}

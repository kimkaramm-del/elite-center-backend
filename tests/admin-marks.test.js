import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { scryptSync } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import Database from 'better-sqlite3'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, before, test } from 'node:test'

const projectDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const gradeTitle = 'الصف التجريبي'
const requestId = '11111111-1111-4111-8111-111111111111'
const adminSiteOrigin = 'https://elite-center-admin.onrender.com'
let dataDirectory
let baseUrl
let serverProcess

async function findAvailablePort() {
  const server = createServer()
  await new Promise((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolveListen)
  })
  const { port } = server.address()
  await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()))
  return port
}

async function writeFixture(name, value) {
  await writeFile(join(dataDirectory, name), JSON.stringify(value), 'utf8')
}

function readStoredData(key) {
  const database = new Database(join(dataDirectory, 'elite-center.sqlite'))
  try {
    const row = database.prepare('SELECT value FROM app_data WHERE key = ?').get(key)
    assert.ok(row, `Missing database entry: ${key}`)
    return JSON.parse(row.value)
  } finally {
    database.close()
  }
}

function writeStoredData(key, value) {
  const database = new Database(join(dataDirectory, 'elite-center.sqlite'))
  try {
    database.prepare(`
      INSERT INTO app_data (key, value, updated_at)
      VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
    `).run(key, JSON.stringify(value))
  } finally {
    database.close()
  }
}

function startApiServer() {
  serverProcess = spawn(process.execPath, [resolve(projectDirectory, 'server', 'api.js')], {
    cwd: projectDirectory,
    env: {
      ...process.env,
      PORT: String(new URL(baseUrl).port),
      API_PORT: String(new URL(baseUrl).port),
      API_HOST: '127.0.0.1',
      ADMIN_ACCESS_CODE: 'test-admin-code',
      CORS_ORIGINS: `${baseUrl},${adminSiteOrigin}`,
      TRUST_PROXY: 'true',
      ELITE_DATA_DIR: dataDirectory,
      ELITE_SKIP_DOTENV: 'true',
    },
    stdio: process.env.ELITE_TEST_SERVER_LOGS === 'true' ? 'inherit' : 'ignore',
  })
}

async function waitForApiServer() {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if (serverProcess.exitCode !== null) throw new Error(`API server exited with code ${serverProcess.exitCode}`)
    try {
      const response = await fetch(`${baseUrl}/api/health`)
      if (response.ok) return
    } catch {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 100))
    }
  }
  throw new Error('API server did not become ready in time.')
}

async function stopApiServer() {
  if (!serverProcess || serverProcess.exitCode !== null) return
  serverProcess.kill()
  await once(serverProcess, 'exit')
}

before(async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), 'elite-center-admin-marks-'))
  const port = await findAvailablePort()
  baseUrl = `http://127.0.0.1:${port}`
  const safeHash = '0'.repeat(128)
  const safeSalt = '0'.repeat(32)
  await Promise.all([
    writeFixture('catalog.json', {
      grades: [{
        id: 1,
        name: 'التجريبي',
        title: gradeTitle,
        stage: 'المرحلة التجريبية',
        subjects: [
          { id: 'math', name: 'رياضيات' },
          { id: 'science', name: 'علوم' },
        ],
      }],
      news: [],
      digitalCourses: [],
      settings: {},
    }),
    writeFixture('requests.json', [{
      id: requestId,
      status: 'approved',
      gradeId: 1,
      gradeTitle,
      subjectIds: ['math'],
      subjectNames: ['رياضيات'],
    }]),
    writeFixture('subscriptions.json', {
      codes: [
        { id: 'math-student', studentName: 'طالب الرياضيات', grade: gradeTitle, subjectIds: ['math'], active: true, codeHash: safeHash, codeSalt: safeSalt },
        { id: 'science-student', studentName: 'طالب العلوم', grade: gradeTitle, subjectIds: ['science'], active: true, codeHash: safeHash, codeSalt: safeSalt },
        { id: 'inactive-student', studentName: 'طالب متوقف', grade: gradeTitle, subjectIds: ['math'], active: false, codeHash: safeHash, codeSalt: safeSalt },
        { id: 'other-grade-student', studentName: 'طالب صف آخر', grade: 'صف آخر', subjectIds: ['math'], active: true, codeHash: safeHash, codeSalt: safeSalt },
        { id: 'stale-grade-id-student', studentName: 'طالب بمعرف صف قديم', grade: gradeTitle, gradeId: 2, subjectIds: ['math'], active: true, codeHash: safeHash, codeSalt: safeSalt },
        { id: 'request-student', studentName: 'طالب طلب التسجيل', requestId, active: true, codeHash: safeHash, codeSalt: safeSalt },
        { id: 'grade-wide-student', studentName: 'طالب اشتراك عام', grade: gradeTitle, active: true, codeHash: safeHash, codeSalt: safeSalt },
      ],
    }),
  ])
  startApiServer()
  await waitForApiServer()
})

after(async () => {
  await stopApiServer()
  if (dataDirectory) await rm(dataDirectory, { recursive: true, force: true })
})

test('lists enrolled students and saves marks only for the selected grade and subject', async () => {
  const originHeaders = { origin: baseUrl, 'X-Elite-CSRF': '1' }
  const loginResponse = await fetch(`${baseUrl}/api/admin/login`, {
    method: 'POST',
    headers: { ...originHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ code: 'test-admin-code' }),
  })
  assert.equal(loginResponse.status, 200)
  const cookie = loginResponse.headers.get('set-cookie')?.split(';', 1)[0]
  assert.ok(cookie?.startsWith('elite_admin_session='))
  const headers = { ...originHeaders, cookie }

  const rosterResponse = await fetch(`${baseUrl}/api/admin/marks/roster?gradeId=1&subjectId=math`, { headers })
  assert.equal(rosterResponse.status, 200)
  const roster = await rosterResponse.json()
  assert.deepEqual(roster.items.map((item) => item.id), [
    'grade-wide-student',
    'math-student',
    'request-student',
  ])

  const body = {
    gradeId: 1,
    subjectId: 'math',
    exam: 'الاختبار الأول',
    term: 'الفصل الأول',
    maxScore: 100,
    date: '2026-11-14',
    entries: [
      { subscriptionId: 'math-student', score: 95 },
      { subscriptionId: 'request-student', score: 91 },
    ],
  }
  const saveResponse = await fetch(`${baseUrl}/api/admin/marks/entry`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  assert.equal(saveResponse.status, 200)
  assert.deepEqual(await saveResponse.json(), {
    count: 2,
    replacedCount: 0,
    batchId: readStoredData('community').imports.at(-1).batchId,
  })

  const invalidSaveResponse = await fetch(`${baseUrl}/api/admin/marks/entry`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ ...body, entries: [{ subscriptionId: 'science-student', score: 70 }] }),
  })
  assert.equal(invalidSaveResponse.status, 400)

  const invalidScoreResponse = await fetch(`${baseUrl}/api/admin/marks/entry`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ ...body, entries: [{ subscriptionId: 'math-student', score: 101 }] }),
  })
  assert.equal(invalidScoreResponse.status, 400)

  const replaceResponse = await fetch(`${baseUrl}/api/admin/marks/entry`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ ...body, entries: [{ subscriptionId: 'math-student', score: 97 }] }),
  })
  assert.equal(replaceResponse.status, 200)
  assert.deepEqual(await replaceResponse.json(), {
    count: 1,
    replacedCount: 1,
    batchId: readStoredData('community').imports.at(-1).batchId,
  })

  const community = readStoredData('community')
  assert.equal(community.marks.length, 2)
  assert.equal(community.marks.find((item) => item.subscriptionId === 'math-student').score, 97)
  assert.equal(community.notifications.filter((item) => item.type === 'marks').length, 3)
  assert.equal(community.imports.filter((item) => item.source === 'manual').length, 2)
})

test('allows the deployed admin origin to use credentialed, secure admin sessions', async () => {
  const health = await fetch(`${baseUrl}/api/health`)
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(health.headers.get('x-frame-options'), 'DENY')
  assert.equal(health.headers.get('cross-origin-opener-policy'), 'same-origin')
  assert.ok(health.headers.get('strict-transport-security')?.includes('max-age='))

  const preflight = await fetch(`${baseUrl}/api/admin/session`, {
    method: 'OPTIONS',
    headers: {
      origin: adminSiteOrigin,
      'access-control-request-method': 'GET',
      'access-control-request-headers': 'content-type,x-elite-csrf',
    },
  })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), adminSiteOrigin)
  assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true')

  const login = await fetch(`${baseUrl}/api/admin/login`, {
    method: 'POST',
    headers: {
      origin: adminSiteOrigin,
      'x-forwarded-proto': 'https',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ code: 'test-admin-code' }),
  })
  assert.equal(login.status, 200)
  assert.equal(login.headers.get('access-control-allow-origin'), adminSiteOrigin)
  assert.equal(login.headers.get('access-control-allow-credentials'), 'true')
  assert.match(login.headers.get('set-cookie'), /HttpOnly/)
  assert.match(login.headers.get('set-cookie'), /SameSite=None/)
  assert.match(login.headers.get('set-cookie'), /Secure/)
})

test('limits teacher data and attendance to assigned classes and keeps staff read-only', async () => {
  const teacherPassword = 'teacher-password'
  const staffPassword = 'staff-password'
  const managerPassword = 'manager-password'
  const teacherSalt = '1'.repeat(32)
  const staffSalt = '2'.repeat(32)
  const managerSalt = '3'.repeat(32)
  writeStoredData('staffAccounts', {
    accounts: [
      {
        id: 'teacher-account',
        email: 'teacher@example.test',
        role: 'teacher',
        classes: [{ gradeId: 1, subjectId: 'math' }],
        active: true,
        codeSalt: teacherSalt,
        codeHash: scryptSync(teacherPassword.toUpperCase(), Buffer.from(teacherSalt, 'hex'), 64).toString('hex'),
      },
      {
        id: 'staff-account',
        email: 'staff@example.test',
        role: 'counselor',
        active: true,
        codeSalt: staffSalt,
        codeHash: scryptSync(staffPassword.toUpperCase(), Buffer.from(staffSalt, 'hex'), 64).toString('hex'),
      },
      {
        id: 'manager-account',
        email: 'manager@example.test',
        role: 'manager',
        active: true,
        codeSalt: managerSalt,
        codeHash: scryptSync(managerPassword.toUpperCase(), Buffer.from(managerSalt, 'hex'), 64).toString('hex'),
      },
    ],
  })

  async function staffHeaders(email, password) {
    const login = await fetch(`${baseUrl}/api/staff/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    })
    assert.equal(login.status, 200)
    const result = await login.json()
    return { authorization: `Bearer ${result.sessionToken}`, role: result.staff.accessRole }
  }

  const teacher = await staffHeaders('teacher@example.test', teacherPassword)
  assert.equal(teacher.role, 'teacher')
  const teacherDataResponse = await fetch(`${baseUrl}/api/admin/data`, { headers: teacher })
  assert.equal(teacherDataResponse.status, 200)
  const teacherData = await teacherDataResponse.json()
  assert.deepEqual(teacherData.catalog.grades[0].subjects.map((item) => item.id), ['math'])
  assert.deepEqual(teacherData.requests, [])

  const teacherRosterResponse = await fetch(
    `${baseUrl}/api/admin/marks/roster?gradeId=1&subjectId=math`,
    { headers: teacher },
  )
  assert.equal(teacherRosterResponse.status, 200)
  const forbiddenRoster = await fetch(
    `${baseUrl}/api/admin/marks/roster?gradeId=1&subjectId=science`,
    { headers: teacher },
  )
  assert.equal(forbiddenRoster.status, 403)
  const forbiddenMarkEntry = await fetch(`${baseUrl}/api/admin/marks/entry`, {
    method: 'POST',
    headers: { ...teacher, origin: baseUrl, 'X-Elite-CSRF': '1', 'content-type': 'application/json' },
    body: JSON.stringify({
      gradeId: 1,
      subjectId: 'science',
      exam: 'اختبار',
      term: 'الفصل الأول',
      maxScore: 100,
      date: '2026-11-15',
      entries: [{ subscriptionId: 'science-student', score: 80 }],
    }),
  })
  assert.equal(forbiddenMarkEntry.status, 403)

  const attendanceResponse = await fetch(`${baseUrl}/api/admin/attendance`, {
    method: 'POST',
    headers: { ...teacher, origin: baseUrl, 'X-Elite-CSRF': '1', 'content-type': 'application/json' },
    body: JSON.stringify({
      gradeId: 1,
      subjectId: 'math',
      date: '2026-11-15',
      entries: [{ studentId: 'math-student', status: 'present' }],
    }),
  })
  assert.equal(attendanceResponse.status, 200)
  const attendanceDataResponse = await fetch(
    `${baseUrl}/api/admin/attendance?gradeId=1&subjectId=math&date=2026-11-15`,
    { headers: teacher },
  )
  assert.equal(attendanceDataResponse.status, 200)
  assert.equal((await attendanceDataResponse.json()).records[0].status, 'present')
  const forbiddenAttendance = await fetch(
    `${baseUrl}/api/admin/attendance?gradeId=1&subjectId=science&date=2026-11-15`,
    { headers: teacher },
  )
  assert.equal(forbiddenAttendance.status, 403)

  const staff = await staffHeaders('staff@example.test', staffPassword)
  assert.equal(staff.role, 'staff')
  assert.equal((await fetch(`${baseUrl}/api/admin/data`, { headers: staff })).status, 200)
  assert.equal((await fetch(`${baseUrl}/api/admin/marks/roster?gradeId=1&subjectId=math`, {
    headers: staff,
  })).status, 403)
  assert.equal((await fetch(`${baseUrl}/api/admin/attendance?gradeId=1&subjectId=math&date=2026-11-15`, {
    headers: staff,
  })).status, 200)
  const staffAttendance = await fetch(`${baseUrl}/api/admin/attendance`, {
    method: 'POST',
    headers: { ...staff, origin: baseUrl, 'X-Elite-CSRF': '1', 'content-type': 'application/json' },
    body: JSON.stringify({
      gradeId: 1,
      subjectId: 'science',
      date: '2026-11-16',
      entries: [{ studentId: 'science-student', status: 'absent' }],
    }),
  })
  assert.equal(staffAttendance.status, 200)
  const forbiddenMarks = await fetch(`${baseUrl}/api/admin/marks/entry`, {
    method: 'POST',
    headers: { ...staff, origin: baseUrl, 'X-Elite-CSRF': '1', 'content-type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(forbiddenMarks.status, 403)

  const manager = await staffHeaders('manager@example.test', managerPassword)
  assert.equal(manager.role, 'admin')
  const managerLogout = await fetch(`${baseUrl}/api/admin/logout`, {
    method: 'POST',
    headers: { ...manager, origin: baseUrl, 'X-Elite-CSRF': '1' },
  })
  assert.equal(managerLogout.status, 200)
  assert.equal((await fetch(`${baseUrl}/api/staff/session`, { headers: manager })).status, 401)
})

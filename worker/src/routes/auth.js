import { jsonResponse } from '../security.js'
import { createAccessCode, hashAccessCode, matchesAccessCode } from '../auth/access-code.js'
import { createSession, findSession, revokeSession } from '../auth/sessions.js'
import { createFirebaseBridge, FirebaseBridgeError } from '../services/firebase-bridge.js'

const studentLifetimeSeconds = 6 * 60 * 60
const adminLoginWindowMs = 15 * 60 * 1000
const maximumAdminLoginAttempts = 5
const adminLifetimeSeconds = 8 * 60 * 60
const staffRoles = new Set(['admin', 'manager', 'teacher', 'staff', 'counselor'])

export async function handleAuthRoute(request, env, dependencies = {}) {
  const url = new URL(request.url)
  if (!isAuthPath(url.pathname)) return null

  if (isMutation(request.method) && !cookieCsrfIsValid(request, env)) {
    return jsonResponse(request, env, { error: 'Request origin could not be verified.' }, 403)
  }

  try {
    if (request.method === 'POST' && url.pathname === '/api/auth/google/student') {
      return await googleStudentLogin(request, env, dependencies)
    }
    if (request.method === 'POST' && url.pathname === '/api/auth/google/teacher') {
      return await googleTeacherLogin(request, env, dependencies)
    }
    if (request.method === 'POST' && url.pathname === '/api/verify-code') {
      return await verifyCode(request, env)
    }
    if (request.method === 'GET' && url.pathname === '/api/session') {
      return await currentSession(request, env)
    }
    if (request.method === 'POST' && url.pathname === '/api/logout') {
      return await logout(request, env, 'elite_student_session')
    }
    if (request.method === 'POST' && url.pathname === '/api/admin/login') {
      return await adminLogin(request, env)
    }
    if (request.method === 'GET' && url.pathname === '/api/admin/session') {
      return await adminSession(request, env)
    }
    if (request.method === 'POST' && url.pathname === '/api/admin/logout') {
      return await logout(request, env, 'elite_admin_session')
    }
    if (request.method === 'POST' && url.pathname === '/api/staff/login') {
      return await staffLogin(request, env, dependencies)
    }
    if (request.method === 'GET' && url.pathname === '/api/staff/session') {
      return await staffSession(request, env)
    }
    if (request.method === 'POST' && url.pathname === '/api/staff/logout') {
      return await logout(request, env, 'elite_staff_session')
    }
    if (request.method === 'POST' && url.pathname === '/api/admin/requests') {
      return await approveRegistration(request, env)
    }
    const teacherMatch = url.pathname.match(/^\/api\/admin\/teachers\/([^/]{1,384})$/)
    if (request.method === 'PATCH' && teacherMatch) {
      return await updateTeacher(request, env)
    }
    if (request.method === 'GET' && url.pathname === '/api/my-requests') {
      return await myRequests(request, env)
    }
    const requestMatch = url.pathname.match(/^\/api\/requests\/([A-Za-z0-9-]{1,64})$/)
    if (request.method === 'GET' && requestMatch) {
      return await getRequestStatus(request, env, requestMatch[1])
    }
  } catch (error) {
    if (error instanceof SyntaxError) {
      return jsonResponse(request, env, { error: 'Request payload is invalid.' }, 400)
    }
    if (error instanceof RangeError) {
      return jsonResponse(request, env, { error: 'Request is too large.' }, 413)
    }
    if (error instanceof FirebaseBridgeError) {
      return jsonResponse(request, env, { error: 'خدمة التحقق غير متاحة حالياً.' }, error.status)
    }
    throw error
  }

  return jsonResponse(request, env, { error: 'Route not found.' }, 404)
}

async function googleStudentLogin(request, env, dependencies) {
  const payload = await readJsonBody(request, 12_000)
  let bridge
  let identity
  try {
    bridge = getBridge(env, dependencies)
    identity = await bridge.verifyIdentity(payload?.idToken)
  } catch (error) {
    const status = error instanceof FirebaseBridgeError ? error.status : 401
    return jsonResponse(request, env, { error: 'Google account could not be verified.' }, status)
  }

  const existingLink = await env.DB.prepare(`
    SELECT subscription_id, email FROM firebase_student_links WHERE firebase_uid = ?
  `).bind(identity.uid).first()
  let subscription = null
  if (typeof payload?.instituteCode === 'string' && payload.instituteCode.trim()) {
    subscription = await matchingSubscription(env, identity.email, payload.instituteCode)
    if (!subscription) {
      return jsonResponse(request, env, { error: 'Institute code is invalid or does not match the verified email.' }, 403)
    }
    if (existingLink && existingLink.subscription_id !== subscription.id) {
      return jsonResponse(request, env, { error: 'Google account is already linked to another subscription.' }, 409)
    }
    const otherLink = await env.DB.prepare(`
      SELECT firebase_uid FROM firebase_student_links WHERE subscription_id = ? AND firebase_uid != ?
    `).bind(subscription.id, identity.uid).first()
    if (otherLink) return jsonResponse(request, env, { error: 'Subscription is already linked to another Google account.' }, 409)
    await env.DB.prepare(`
      INSERT INTO firebase_student_links (firebase_uid, subscription_id, email, created_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(firebase_uid) DO UPDATE SET
        subscription_id = excluded.subscription_id,
        email = excluded.email
    `).bind(identity.uid, subscription.id, identity.email, new Date().toISOString()).run()
  } else if (existingLink) {
    subscription = await env.DB.prepare(`
      SELECT * FROM subscriptions WHERE id = ? AND active = 1
    `).bind(existingLink.subscription_id).first()
    if (!subscription || String(subscription.email ?? '').toLowerCase() !== identity.email) {
      return jsonResponse(request, env, {
        needsInstituteCode: true,
        email: identity.email,
        studentName: identity.displayName || 'طالب',
      })
    }
  } else {
    const approved = await env.DB.prepare(`
      SELECT s.* FROM registration_requests r
      JOIN subscriptions s ON s.request_id = r.id
      WHERE r.firebase_uid = ? AND lower(r.email) = ?
        AND r.status = 'approved' AND s.active = 1
      ORDER BY r.created_at DESC LIMIT 1
    `).bind(identity.uid, identity.email).first()
    if (approved) {
      const otherLink = await env.DB.prepare(`
        SELECT firebase_uid FROM firebase_student_links WHERE subscription_id = ?
      `).bind(approved.id).first()
      if (otherLink) return jsonResponse(request, env, { error: 'Subscription is already linked to another Google account.' }, 409)
      subscription = approved
      await env.DB.prepare(`
        INSERT INTO firebase_student_links (firebase_uid, subscription_id, email, created_at)
        VALUES (?, ?, ?, ?)
      `).bind(identity.uid, subscription.id, identity.email, new Date().toISOString()).run()
    } else {
      const activeByEmail = await env.DB.prepare(`
        SELECT id FROM subscriptions WHERE lower(email) = ? AND active = 1 LIMIT 1
      `).bind(identity.email).first()
      if (activeByEmail) {
        return jsonResponse(request, env, {
          needsInstituteCode: true,
          email: identity.email,
          studentName: identity.displayName || 'طالب',
        })
      }
      const pending = await env.DB.prepare(`
        SELECT id FROM registration_requests
        WHERE firebase_uid = ? AND lower(email) = ? AND status = 'pending'
        LIMIT 1
      `).bind(identity.uid, identity.email).first()
      if (pending) return jsonResponse(request, env, { pendingApproval: true })
      return jsonResponse(request, env, { needsRegistration: true, email: identity.email })
    }
  }

  return issueStudentSession(request, env, subscription, identity.email, {
    studentName: subscription.student_name ?? identity.displayName ?? 'طالب',
    grade: subscription.grade ?? 'البكالوريا',
  })
}

async function googleTeacherLogin(request, env, dependencies) {
  const payload = await readJsonBody(request, 12_000)
  let bridge
  let identity
  try {
    bridge = getBridge(env, dependencies)
    identity = await bridge.verifyIdentity(payload?.idToken)
  } catch (error) {
    const status = error instanceof FirebaseBridgeError ? error.status : 401
    return jsonResponse(request, env, { error: 'Google account could not be verified.' }, status)
  }
  let teacher = await env.DB.prepare(`
    SELECT * FROM teacher_profiles WHERE firebase_uid = ?
  `).bind(identity.uid).first()

  if (!teacher) {
    const invite = await env.DB.prepare(`
      SELECT * FROM teacher_profiles WHERE firebase_uid = ? AND lower(email) = ?
    `).bind(`invite:${identity.email}`, identity.email).first()
    if (invite) {
      await env.DB.prepare(`
        UPDATE teacher_profiles SET firebase_uid = ?, email = ?, updated_at = ?
        WHERE firebase_uid = ?
      `).bind(identity.uid, identity.email, new Date().toISOString(), invite.firebase_uid).run()
      teacher = { ...invite, firebase_uid: identity.uid, email: identity.email }
    } else {
      const createdAt = new Date().toISOString()
      const profile = JSON.stringify({ specialty: '', title: '', subjects: [] })
      await env.DB.prepare(`
        INSERT INTO teacher_profiles
          (firebase_uid, email, display_name, active, profile_json, created_at, updated_at)
        VALUES (?, ?, ?, 0, ?, ?, ?)
      `).bind(identity.uid, identity.email, identity.displayName || 'أستاذ', profile, createdAt, createdAt).run()
      return jsonResponse(request, env, { pendingApproval: true })
    }
  }

  if (teacher.active !== 1) return jsonResponse(request, env, { pendingApproval: true })
  return issueSession(request, env, {
    principalId: identity.uid,
    role: 'teacher',
    lifetimeSeconds: studentLifetimeSeconds,
    cookieName: 'elite_student_session',
    body: {
      ok: true,
      role: 'teacher',
      isVerified: true,
      isTeacher: true,
      studentName: teacher.display_name ?? identity.displayName,
      grade: profileObject(teacher.profile_json).specialty || 'أستاذ',
    },
  }, identity.email)
}

async function verifyCode(request, env) {
  const payload = await readJsonBody(request, 2_000)
  const email = normalizedEmail(payload?.email)
  const code = typeof payload?.code === 'string' ? payload.code.trim().toUpperCase() : ''
  if (!validEmail(email) || !/^[A-Z0-9-]{12,64}$/.test(code)) {
    return jsonResponse(request, env, { error: 'Enter a valid email and access code.' }, 400)
  }
  const subscription = await matchingSubscription(env, email, code)
  if (!subscription) return jsonResponse(request, env, { error: 'Access code is invalid.' }, 403)
  return issueStudentSession(request, env, subscription, email, {
    studentName: subscription.student_name ?? 'طالب',
    grade: subscription.grade ?? 'البكالوريا',
  })
}

async function currentSession(request, env) {
  const token = getToken(request, ['elite_student_session', 'elite_admin_session', 'elite_staff_session'])
  const session = await findSession(env, token)
  if (!session) return jsonResponse(request, env, { error: 'Session is invalid or expired.' }, 401)

  if (session.role === 'admin') return jsonResponse(request, env, { authenticated: true })
  if (session.role === 'staff') return staffSessionFor(request, env, session)
  if (session.role === 'teacher') {
    const teacher = await env.DB.prepare(`
      SELECT * FROM teacher_profiles WHERE firebase_uid = ? AND active = 1
    `).bind(session.principalId).first()
    if (!teacher || teacher.email !== session.email) {
      await revokeSession(env, token)
      return jsonResponse(request, env, { error: 'Teacher account is inactive.' }, 403)
    }
    const profile = profileObject(teacher.profile_json)
    return jsonResponse(request, env, {
      studentName: teacher.display_name,
      email: teacher.email,
      grade: profile.specialty || 'أستاذ',
      title: profile.title ?? '',
      subjects: profile.subjects ?? [],
      role: 'teacher',
      isTeacher: true,
      isVerified: true,
      expiresAt: Date.parse(session.expiresAt),
    })
  }

  const subscription = await activeSubscription(env, session.principalId)
  if (!subscription) {
    await revokeSession(env, token)
    return jsonResponse(request, env, { error: 'Subscription is inactive.' }, 403)
  }
  const profile = await getStudentProfile(env, subscription.id)
  return jsonResponse(request, env, {
    studentName: profile.displayName ?? subscription.student_name ?? 'طالب',
    subscriptionId: subscription.id,
    email: subscription.email,
    phone: profile.contactPhone ?? subscription.phone ?? '',
    grade: subscription.grade ?? 'البكالوريا',
    programType: 'center',
    subjects: parseJson(subscription.subject_names_json, []),
    role: 'student',
    isVerified: true,
    expiresAt: Date.parse(session.expiresAt),
  })
}

async function adminLogin(request, env) {
  const payload = await readJsonBody(request, 1_000)
  if (!env.ADMIN_ACCESS_CODE) {
    return jsonResponse(request, env, { error: 'Administrator login is not configured.' }, 503)
  }
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown'
  const timestamp = typeof env.now === 'function' ? env.now() : Date.now()
  await env.DB.prepare('DELETE FROM admin_login_attempts WHERE attempted_at <= ?')
    .bind(timestamp - adminLoginWindowMs).run()
  // Record first, then count, so parallel guesses cannot slip past the limit.
  await env.DB.prepare('INSERT INTO admin_login_attempts (ip, attempted_at) VALUES (?, ?)')
    .bind(ip, timestamp).run()
  const attempts = await env.DB.prepare('SELECT COUNT(*) AS total FROM admin_login_attempts WHERE ip = ?')
    .bind(ip).first()
  if (Number(attempts.total) > maximumAdminLoginAttempts) {
    return jsonResponse(request, env, { error: 'محاولات كثيرة. انتظر قليلاً ثم حاول مجدداً.' }, 429)
  }
  if (typeof payload?.code !== 'string' ||
      !constantTimeStringEqual(payload.code, env.ADMIN_ACCESS_CODE)) {
    return jsonResponse(request, env, { error: 'Invalid administrator access code.' }, 401)
  }
  await env.DB.prepare('DELETE FROM admin_login_attempts WHERE ip = ?').bind(ip).run()
  return issueSession(request, env, {
    principalId: 'admin',
    role: 'admin',
    lifetimeSeconds: adminLifetimeSeconds,
    cookieName: 'elite_admin_session',
    body: { ok: true },
  })
}

async function adminSession(request, env) {
  const session = await findSession(env, getToken(request, ['elite_admin_session']))
  return session?.role === 'admin'
    ? jsonResponse(request, env, { authenticated: true })
    : jsonResponse(request, env, { authenticated: false, error: 'Sign in to the administration panel.' }, 401)
}

async function staffLogin(request, env, dependencies) {
  const payload = await readJsonBody(request, 2_000)
  const email = normalizedEmail(payload?.email)
  const code = typeof payload?.password === 'string' ? payload.password : ''
  if (!validEmail(email) || code.length < 8 || code.length > 200) {
    return jsonResponse(request, env, { error: 'Invalid staff credentials.' }, 401)
  }
  const account = await env.DB.prepare(`
    SELECT * FROM staff_accounts WHERE lower(email) = ? AND active = 1
  `).bind(email).first()
  if (!account || !staffRoles.has(account.role) ||
      !await getBridge(env, dependencies).matchesAccessCode(code, {
        codeSalt: account.code_salt,
        codeHash: account.code_hash,
      })) {
    return jsonResponse(request, env, { error: 'Invalid staff credentials.' }, 401)
  }
  const token = createToken()
  const result = await createSession(env, {
    principalId: account.id,
    role: 'staff',
    token,
    lifetimeSeconds: adminLifetimeSeconds,
  })
  return jsonResponse(request, env, {
    sessionToken: token,
    staff: staffSummary(account),
    expiresAt: Date.parse(result.expiresAt),
  })
}

async function staffSession(request, env) {
  const session = await findSession(env, getToken(request, ['elite_staff_session']))
  return session?.role === 'staff'
    ? staffSessionFor(request, env, session)
    : jsonResponse(request, env, { error: 'Sign in with a staff account.' }, 401)
}

async function staffSessionFor(request, env, session) {
  const staff = await env.DB.prepare(`
    SELECT * FROM staff_accounts WHERE id = ? AND active = 1
  `).bind(session.principalId).first()
  return staff && staffRoles.has(staff.role)
    ? jsonResponse(request, env, { staff: staffSummary(staff) })
    : jsonResponse(request, env, { error: 'Staff account is inactive.' }, 401)
}

async function logout(request, env, cookieName) {
  const token = getToken(request, [cookieName])
  await revokeSession(env, token)
  const response = jsonResponse(request, env, { ok: true })
  response.headers.append('set-cookie', clearCookie(cookieName, request))
  return response
}

async function approveRegistration(request, env) {
  const authenticated = await requireAdmin(request, env)
  if (authenticated.response) return authenticated.response
  const payload = await readJsonBody(request, 12_000)
  if (!['approved', 'rejected'].includes(payload?.status) || typeof payload.id !== 'string') {
    return jsonResponse(request, env, { error: 'Registration action is invalid.' }, 400)
  }
  const registration = await env.DB.prepare(`
    SELECT * FROM registration_requests WHERE id = ?
  `).bind(payload.id).first()
  if (!registration) return jsonResponse(request, env, { error: 'Registration request was not found.' }, 404)
  if (registration.status !== 'pending') {
    return jsonResponse(request, env, { error: 'Registration request was already processed.' }, 409)
  }

  const now = new Date().toISOString()
  let subscription = await env.DB.prepare(`
    SELECT * FROM subscriptions WHERE request_id = ?
  `).bind(registration.id).first()
  let code = ''
  if (payload.status === 'approved') {
    if (!validEmail(registration.email)) {
      return jsonResponse(request, env, { error: 'A valid email is required before approval.' }, 400)
    }
    code = createAccessCode()
    const hashes = await hashAccessCode(code)
    if (subscription) {
      await env.DB.prepare(`
        UPDATE subscriptions SET code_salt = ?, code_hash = ?, active = 1, updated_at = ?
        WHERE id = ?
      `).bind(hashes.codeSalt, hashes.codeHash, now, subscription.id).run()
      subscription = { ...subscription, active: 1, code_salt: hashes.codeSalt, code_hash: hashes.codeHash }
      await env.DB.prepare('DELETE FROM firebase_student_links WHERE subscription_id = ?')
        .bind(subscription.id).run()
    } else {
      const id = crypto.randomUUID()
      const inserted = await env.DB.prepare(`
        INSERT INTO subscriptions
          (id, request_id, email, student_name, phone, grade, grade_id,
           subject_ids_json, subject_names_json, code_salt, code_hash, active, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        ON CONFLICT(request_id) DO NOTHING
      `).bind(
        id,
        registration.id,
        registration.email.toLowerCase(),
        registration.name,
        registration.phone,
        registration.grade_title,
        registration.grade_id,
        registration.subject_ids_json,
        registration.subject_names_json,
        hashes.codeSalt,
        hashes.codeHash,
        now,
        now,
      ).run()
      if (inserted.meta?.changes !== 1) {
        return jsonResponse(request, env, {
          error: 'Registration request was already processed.',
        }, 409)
      }
      subscription = { id, email: registration.email, student_name: registration.name }
    }
  } else if (subscription) {
    await env.DB.prepare('UPDATE subscriptions SET active = 0, updated_at = ? WHERE id = ?')
      .bind(now, subscription.id).run()
    await env.DB.prepare(`
      UPDATE student_sessions SET revoked_at = ?
      WHERE subscription_id = ? AND revoked_at IS NULL
    `).bind(now, subscription.id).run()
    await env.DB.prepare('DELETE FROM firebase_student_links WHERE subscription_id = ?')
      .bind(subscription.id).run()
  }

  await env.DB.prepare(`
    UPDATE registration_requests
    SET status = ?, status_message = ?, updated_at = ?
    WHERE id = ?
  `).bind(payload.status, '', now, registration.id).run()
  if (subscription) {
    await env.DB.prepare(`
      INSERT INTO notifications (id, subscription_id, type, reference_id, text, created_at)
      VALUES (?, ?, 'request', ?, ?, ?)
    `).bind(
      crypto.randomUUID(),
      subscription.id,
      registration.id,
      payload.status === 'approved'
        ? 'تمت الموافقة على طلب التسجيل. تواصل مع الإدارة لاستلام كود الدخول.'
        : 'نعتذر، لم تتم الموافقة على طلب التسجيل. تواصل مع إدارة المركز للاستفسار.',
      now,
    ).run()
  }
  const response = {
    ok: true,
    request: { ...mapRegistrationRequest(registration), status: payload.status },
    ...(code ? { code } : {}),
  }
  return jsonResponse(request, env, response)
}

async function updateTeacher(request, env) {
  const authenticated = await requireAdmin(request, env)
  if (authenticated.response) return authenticated.response
  let uid
  try {
    uid = decodeURIComponent(new URL(request.url).pathname.split('/').at(-1))
  } catch {
    return jsonResponse(request, env, { error: 'Teacher identifier is invalid.' }, 400)
  }
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(uid)) {
    return jsonResponse(request, env, { error: 'Teacher identifier is invalid.' }, 400)
  }
  const teacher = await env.DB.prepare(`
    SELECT * FROM teacher_profiles WHERE firebase_uid = ?
  `).bind(uid).first()
  if (!teacher) return jsonResponse(request, env, { error: 'Teacher account was not found.' }, 404)
  const payload = await readJsonBody(request, 12_000)
  const profile = profileObject(teacher.profile_json)
  if (payload?.displayName !== undefined) {
    if (typeof payload.displayName !== 'string' ||
        payload.displayName.trim().length < 2 || payload.displayName.trim().length > 100) {
      return jsonResponse(request, env, { error: 'Teacher display name is invalid.' }, 400)
    }
    teacher.display_name = payload.displayName.trim()
  }
  if (payload?.specialty !== undefined) {
    if (typeof payload.specialty !== 'string' || payload.specialty.trim().length > 100) {
      return jsonResponse(request, env, { error: 'Teacher specialty is invalid.' }, 400)
    }
    profile.specialty = payload.specialty.trim()
  }
  if (payload?.title !== undefined) {
    if (typeof payload.title !== 'string' || payload.title.trim().length > 100) {
      return jsonResponse(request, env, { error: 'Teacher title is invalid.' }, 400)
    }
    profile.title = payload.title.trim()
  }
  if (payload?.subjects !== undefined) {
    if (!Array.isArray(payload.subjects) || payload.subjects.length > 12 ||
        payload.subjects.some((item) => typeof item !== 'string' || !item.trim() || item.trim().length > 100)) {
      return jsonResponse(request, env, { error: 'Teacher subjects are invalid.' }, 400)
    }
    profile.subjects = [...new Set(payload.subjects.map((item) => item.trim()))]
  }
  if (payload?.active !== undefined && typeof payload.active !== 'boolean') {
    return jsonResponse(request, env, { error: 'Teacher activation state is invalid.' }, 400)
  }
  const active = payload?.active === undefined ? teacher.active : Number(payload.active)
  const now = new Date().toISOString()
  await env.DB.prepare(`
    UPDATE teacher_profiles
    SET display_name = ?, active = ?, profile_json = ?, updated_at = ?
    WHERE firebase_uid = ?
  `).bind(teacher.display_name, active, JSON.stringify(profile), now, uid).run()
  if (active !== 1) {
    await env.DB.prepare(`
      UPDATE student_sessions SET revoked_at = ?
      WHERE teacher_uid = ? AND revoked_at IS NULL
    `).bind(now, uid).run()
  }
  return jsonResponse(request, env, {
    uid,
    email: teacher.email,
    displayName: teacher.display_name,
    specialty: profile.specialty ?? '',
    title: profile.title ?? '',
    subjects: profile.subjects ?? [],
    active: active === 1,
    createdAt: teacher.created_at,
    approvedAt: active === 1 ? profile.approvedAt ?? now : null,
  })
}

async function myRequests(request, env) {
  const authenticated = await authenticatedPrincipal(request, env)
  if (authenticated.response) return authenticated.response
  const { session, principal } = authenticated
  if (session.role !== 'student') {
    return jsonResponse(request, env, { error: 'Only students can view registration requests.' }, 403)
  }
  const result = await env.DB.prepare(`
    SELECT * FROM registration_requests WHERE lower(email) = ? ORDER BY created_at DESC
  `).bind(normalizedEmail(principal.email)).all()
  return jsonResponse(request, env, { items: result.results.map(mapRegistrationRequest) })
}

async function getRequestStatus(request, env, requestId) {
  const authenticated = await authenticatedPrincipal(request, env)
  if (authenticated.response) return authenticated.response
  const result = await env.DB.prepare(`
    SELECT * FROM registration_requests WHERE id = ? AND lower(email) = ?
  `).bind(requestId, normalizedEmail(authenticated.principal.email)).first()
  return result
    ? jsonResponse(request, env, mapRegistrationRequest(result))
    : jsonResponse(request, env, { error: 'Registration request was not found.' }, 404)
}

async function authenticatedPrincipal(request, env) {
  const token = getToken(request, ['elite_student_session', 'elite_admin_session', 'elite_staff_session'])
  const session = await findSession(env, token)
  if (!session) return { response: jsonResponse(request, env, { error: 'Sign in to access your profile.' }, 401) }
  if (session.role === 'student') {
    const principal = await activeSubscription(env, session.principalId)
    if (!principal) {
      await revokeSession(env, token)
      return { response: jsonResponse(request, env, { error: 'Subscription is inactive.' }, 403) }
    }
    return { session, principal }
  }
  if (session.role === 'teacher') {
    const principal = await env.DB.prepare(`
      SELECT * FROM teacher_profiles WHERE firebase_uid = ? AND active = 1
    `).bind(session.principalId).first()
    if (!principal) {
      await revokeSession(env, token)
      return { response: jsonResponse(request, env, { error: 'Teacher account is inactive.' }, 403) }
    }
    return { session, principal }
  }
  return { session, principal: null }
}

async function requireAdmin(request, env) {
  const session = await findSession(env, getToken(request, ['elite_admin_session']))
  return session?.role === 'admin'
    ? { session }
    : { response: jsonResponse(request, env, { error: 'Administrator session is required.' }, 401) }
}

async function activeSubscription(env, id) {
  return env.DB.prepare('SELECT * FROM subscriptions WHERE id = ? AND active = 1').bind(id).first()
}

async function matchingSubscription(env, email, code) {
  if (!/^[A-Z0-9-]{12,64}$/.test(code)) return null
  const subscriptions = await env.DB.prepare(`
    SELECT * FROM subscriptions WHERE lower(email) = ? AND active = 1
  `).bind(email).all()
  for (const subscription of subscriptions.results) {
    if (await matchesAccessCode(code, {
      codeSalt: subscription.code_salt,
      codeHash: subscription.code_hash,
    })) return subscription
  }
  return null
}

async function getStudentProfile(env, subscriptionId) {
  const row = await env.DB.prepare(`
    SELECT profile_json FROM student_profiles WHERE subscription_id = ?
  `).bind(subscriptionId).first()
  return profileObject(row?.profile_json)
}

function isAuthPath(pathname) {
  return pathname.startsWith('/api/auth/google/') ||
    ['/api/verify-code', '/api/session', '/api/logout',
      '/api/admin/login', '/api/admin/session', '/api/admin/logout',
      '/api/admin/requests', '/api/staff/login', '/api/staff/session',
      '/api/staff/logout', '/api/requests', '/api/my-requests'].includes(pathname) ||
    pathname.startsWith('/api/admin/teachers/') ||
    /^\/api\/requests\/[A-Za-z0-9-]{1,64}$/.test(pathname)
}

function isMutation(method) {
  return ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)
}

function cookieCsrfIsValid(request, env) {
  if (!isMutation(request.method)) return true
  if (/^Bearer\s+\S+$/i.test(request.headers.get('authorization') ?? '')) return true
  const cookie = request.headers.get('cookie') ?? ''
  if (!/(?:^|;\s*)(?:elite_student_session|elite_admin_session|elite_staff_session)=/.test(cookie)) {
    return true
  }
  const origin = request.headers.get('origin')
  const allowedOrigins = String(env.CORS_ORIGINS ?? '').split(',').map((item) => item.trim())
  return request.headers.get('x-elite-csrf') === '1' &&
    request.headers.get('sec-fetch-site') === 'same-origin' &&
    Boolean(origin && allowedOrigins.includes(origin))
}

function getToken(request, cookieNames) {
  const bearer = request.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1]
  if (bearer) return bearer
  const cookie = request.headers.get('cookie') ?? ''
  for (const name of cookieNames) {
    const match = cookie.split(';').map((part) => part.trim())
      .find((part) => part.startsWith(`${name}=`))
    if (!match) continue
    try {
      return decodeURIComponent(match.slice(name.length + 1))
    } catch {
      return ''
    }
  }
  return ''
}

async function issueStudentSession(request, env, subscription, email, body) {
  return issueSession(request, env, {
    principalId: subscription.id,
    role: 'student',
    lifetimeSeconds: studentLifetimeSeconds,
    cookieName: 'elite_student_session',
    body: {
      ok: true,
      role: 'student',
      isVerified: true,
      studentName: body.studentName,
      grade: body.grade,
    },
  }, email)
}

async function issueSession(request, env, session, email = null) {
  const token = createToken()
  const { body: responseBody, cookieName, ...sessionInput } = session
  const result = await createSession(env, { ...sessionInput, token, email })
  const body = {
    ...responseBody,
    ...(email && isFlutterClient(request) ? { sessionToken: token } : {}),
    expiresAt: Date.parse(result.expiresAt),
  }
  const response = jsonResponse(request, env, body)
  if (!isFlutterClient(request)) {
    response.headers.append('set-cookie', sessionCookie(cookieName, token, request, session.lifetimeSeconds))
  }
  return response
}

function isFlutterClient(request) {
  return request.headers.get('origin') === 'https://localhost'
}

function sessionCookie(name, token, request, lifetimeSeconds) {
  const secure = new URL(request.url).protocol === 'https:'
  return `${name}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=${name === 'elite_admin_session' && secure ? 'None' : 'Lax'}; Max-Age=${lifetimeSeconds}${secure ? '; Secure' : ''}`
}

function clearCookie(name, request) {
  const secure = new URL(request.url).protocol === 'https:'
  return `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`
}

function getBridge(env, dependencies) {
  return dependencies.bridge ?? createFirebaseBridge(env, dependencies.bridgeOptions)
}

async function readJsonBody(request, maximumBytes) {
  const declaredLength = Number(request.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > maximumBytes) {
    throw new RangeError('Request body exceeds the allowed size.')
  }
  if (!request.body) throw new SyntaxError('Request body is missing.')
  const reader = request.body.getReader()
  const chunks = []
  let length = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    length += value.byteLength
    if (length > maximumBytes) {
      await reader.cancel()
      throw new RangeError('Request body exceeds the allowed size.')
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return JSON.parse(new TextDecoder().decode(bytes))
}

function constantTimeStringEqual(left, right) {
  const leftBytes = new TextEncoder().encode(left)
  const rightBytes = new TextEncoder().encode(right)
  const length = Math.max(leftBytes.length, rightBytes.length)
  let difference = leftBytes.length ^ rightBytes.length
  for (let index = 0; index < length; index += 1) {
    difference |= (leftBytes[index] ?? 0) ^ (rightBytes[index] ?? 0)
  }
  return difference === 0
}

function createToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return encodeBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function encodeBase64(bytes) {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function profileObject(value) {
  const parsed = parseJson(value, {})
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
}

function parseJson(value, fallback) {
  if (typeof value !== 'string') return fallback
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

function staffSummary(account) {
  return {
    id: account.id,
    email: account.email,
    displayName: account.display_name,
    role: account.role,
    accessRole: account.role === 'manager' ? 'admin' : account.role,
  }
}

function mapRegistrationRequest(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    gradeId: Number(row.grade_id),
    gradeTitle: row.grade_title,
    programType: row.program_type,
    subjectIds: parseJson(row.subject_ids_json, []),
    subjectNames: parseJson(row.subject_names_json, []),
    status: row.status,
    statusMessage: row.status_message,
    createdAt: row.created_at,
  }
}

function normalizedEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function validEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
}


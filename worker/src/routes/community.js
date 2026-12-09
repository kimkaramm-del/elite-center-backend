import {
  listComments,
  listOwnPosts,
  listSavedPosts,
  listVisiblePosts,
  loadTeacherProfiles,
  toggleBookmark,
  toggleReaction,
} from '../db/community.js'
import { findSession, revokeSession } from '../auth/sessions.js'
import { jsonResponse } from '../security.js'
import { cookieCsrfIsValid, getRequestToken } from '../auth/request.js'

const postIdPattern = /^[\da-f-]{36}$/i

export async function handleCommunityRoute(request, env) {
  try {
    return await dispatchCommunityRoute(request, env)
  } catch (error) {
    if (error instanceof SyntaxError) {
      return jsonResponse(request, env, { error: 'Request payload is invalid.' }, 400)
    }
    if (error instanceof RangeError) {
      return jsonResponse(request, env, { error: 'Request is too large.' }, 413)
    }
    throw error
  }
}

async function dispatchCommunityRoute(request, env) {
  const url = new URL(request.url)
  const adminReportMatch = url.pathname.match(/^\/api\/admin\/reports\/([^/]+)$/)
  const adminPostMatch = url.pathname.match(/^\/api\/admin\/posts\/([^/]+)$/)
  const communityPath = url.pathname.startsWith('/api/community/')

  if (!communityPath && !adminReportMatch && !adminPostMatch) return null

  if ((adminReportMatch || adminPostMatch) && request.method === 'POST') {
    if (!cookieCsrfIsValid(request, env)) {
      return jsonResponse(request, env, { error: 'Request origin could not be verified.' }, 403)
    }
    return adminModeration(request, env, adminReportMatch, adminPostMatch)
  }
  if (adminReportMatch || adminPostMatch) {
    return jsonResponse(request, env, { error: 'Route not found.' }, 404)
  }

  const authenticated = await authenticateCommunity(request, env)
  if (authenticated.response) return authenticated.response
  const { ownerType, ownerId, author } = authenticated
  if (isMutation(request.method) && !cookieCsrfIsValid(request, env)) {
    return jsonResponse(request, env, { error: 'Request origin could not be verified.' }, 403)
  }

  if (request.method === 'GET' && url.pathname === '/api/community/posts') {
    const cursor = Number(url.searchParams.get('cursor') ?? 0)
    const query = (url.searchParams.get('q') ?? '').trim().toLocaleLowerCase('ar')
    if (query.length > 100) return jsonResponse(request, env, { error: 'Search query is too long.' }, 400)
    if (!Number.isSafeInteger(cursor) || cursor < 0) {
      return jsonResponse(request, env, { error: 'Page cursor is invalid.' }, 400)
    }
    const total = await env.DB.prepare('SELECT COUNT(*) AS count FROM community_posts')
      .first()
    if (cursor > Number(total?.count ?? 0)) {
      return jsonResponse(request, env, { error: 'Page cursor is invalid.' }, 400)
    }
    const { rows, count } = await listVisiblePosts(env.DB, { ownerType, ownerId, query, cursor })
    const page = rows.slice(0, 20)
    const items = await postItems(env.DB, page)
    return jsonResponse(request, env, {
      items,
      nextCursor: cursor + page.length < count ? cursor + page.length : null,
    })
  }

  if (request.method === 'GET' && url.pathname === '/api/community/mine') {
    const posts = await listOwnPosts(env.DB, { ownerType, ownerId })
    const items = await postItems(env.DB, posts.slice(0, 30))
    return jsonResponse(request, env, {
      items,
      count: posts.length,
      reactionCount: posts.reduce((total, post) => total + Number(post.reaction_count), 0),
    })
  }

  if (request.method === 'GET' && url.pathname === '/api/community/saved') {
    const posts = await listSavedPosts(env.DB, { ownerType, ownerId })
    return jsonResponse(request, env, { items: await postItems(env.DB, posts) })
  }

  if (request.method === 'POST' && url.pathname === '/api/community/posts') {
    const payload = await readJsonBody(request, 5_000)
    const text = typeof payload?.text === 'string' ? payload.text.trim() : ''
    if (!text || text.length > 2_000) {
      return jsonResponse(request, env, { error: 'Post text must contain 1 to 2000 characters.' }, 400)
    }
    const id = crypto.randomUUID()
    const createdAt = now(env)
    await env.DB.prepare(`
      INSERT INTO community_posts
        (id, author_type, author_id, author_snapshot_json, text, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(id, ownerType, ownerId, JSON.stringify(author), text, createdAt, createdAt).run()
    return jsonResponse(request, env, {
      item: {
        id,
        text,
        createdAt,
        author,
        reactionCount: 0,
        isLiked: false,
        isSaved: false,
        comments: [],
        commentCount: 0,
      },
    }, 201)
  }

  const postMatch = url.pathname.match(/^\/api\/community\/posts\/([^/]+)(?:\/(reaction|comments|bookmark|report))?$/)
  if (postMatch) {
    if (!postIdPattern.test(postMatch[1])) {
      return jsonResponse(request, env, { error: 'Post identifier is invalid.' }, 400)
    }
    return handlePostRoute(request, env, postMatch[1], postMatch[2], authenticated)
  }

  return jsonResponse(request, env, { error: 'Route not found.' }, 404)
}

async function handlePostRoute(request, env, postId, action, authenticated) {
  const { ownerType, ownerId } = authenticated
  const post = await env.DB.prepare(`
    SELECT id, author_type, author_id
    FROM community_posts WHERE id = ? AND hidden_at IS NULL
  `).bind(postId).first()
  if (!post) return jsonResponse(request, env, { error: 'Post was not found.' }, 404)

  if (request.method === 'DELETE' && !action) {
    if (post.author_type !== ownerType || post.author_id !== ownerId) {
      return jsonResponse(request, env, { error: 'You cannot delete another user’s post.' }, 403)
    }
    const deletedAt = now(env)
    const results = await env.DB.batch([
      env.DB.prepare(`
        UPDATE community_posts SET hidden_at = ?, updated_at = ?
        WHERE id = ? AND author_type = ? AND author_id = ? AND hidden_at IS NULL
      `).bind(deletedAt, deletedAt, postId, ownerType, ownerId),
      env.DB.prepare('DELETE FROM community_bookmarks WHERE post_id = ?').bind(postId),
    ])
    return results[0]?.meta?.changes === 1
      ? jsonResponse(request, env, { ok: true })
      : jsonResponse(request, env, { error: 'Post was not found.' }, 404)
  }

  if (request.method === 'POST' && action === 'reaction') {
    await toggleReaction(env.DB, { postId, ownerType, ownerId, id: crypto.randomUUID(), now: now(env) })
    const state = await env.DB.prepare(`
      SELECT COUNT(*) AS reaction_count,
        EXISTS (SELECT 1 FROM community_reactions
          WHERE post_id = ? AND owner_type = ? AND owner_id = ?) AS is_liked
      FROM community_reactions WHERE post_id = ?
    `).bind(postId, ownerType, ownerId, postId).first()
    if (!state || !(await isVisible(env.DB, postId))) {
      return jsonResponse(request, env, { error: 'Post was not found.' }, 404)
    }
    return jsonResponse(request, env, {
      isLiked: Boolean(state.is_liked),
      reactionCount: Number(state.reaction_count),
    })
  }

  if (request.method === 'POST' && action === 'comments') {
    const payload = await readJsonBody(request, 3_000)
    const text = typeof payload?.text === 'string' ? payload.text.trim() : ''
    if (!text || text.length > 1_000) {
      return jsonResponse(request, env, { error: 'Comment text must contain 1 to 1000 characters.' }, 400)
    }
    const id = crypto.randomUUID()
    const createdAt = now(env)
    const result = await env.DB.prepare(`
      INSERT INTO community_comments
        (id, post_id, author_type, author_id, author_snapshot_json, text, created_at)
      SELECT ?, ?, ?, ?, ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM community_posts WHERE id = ? AND hidden_at IS NULL)
    `).bind(id, postId, ownerType, ownerId, JSON.stringify(authenticated.author), text, createdAt, postId).run()
    if (result.meta?.changes !== 1) {
      return jsonResponse(request, env, { error: 'Post was not found.' }, 404)
    }
    return jsonResponse(request, env, {
      item: { id, author: authenticated.author, text, createdAt },
    }, 201)
  }

  if (request.method === 'POST' && action === 'bookmark') {
    await toggleBookmark(env.DB, { postId, ownerType, ownerId, id: crypto.randomUUID(), now: now(env) })
    const state = await env.DB.prepare(`
      SELECT EXISTS (SELECT 1 FROM community_bookmarks
        WHERE post_id = ? AND owner_type = ? AND owner_id = ?) AS is_saved
    `).bind(postId, ownerType, ownerId).first()
    if (!(await isVisible(env.DB, postId))) {
      return jsonResponse(request, env, { error: 'Post was not found.' }, 404)
    }
    return jsonResponse(request, env, { isSaved: Boolean(state?.is_saved) })
  }

  if (request.method === 'POST' && action === 'report') {
    const payload = await readJsonBody(request, 1_000)
    const reason = typeof payload?.reason === 'string' ? payload.reason.trim() : ''
    if (!reason || reason.length > 300) {
      return jsonResponse(request, env, { error: 'Report reason must contain 1 to 300 characters.' }, 400)
    }
    const result = await env.DB.prepare(`
      INSERT INTO community_reports
        (id, post_id, owner_type, owner_id, reason, status, created_at)
      SELECT ?, ?, ?, ?, ?, 'open', ?
      WHERE EXISTS (SELECT 1 FROM community_posts WHERE id = ? AND hidden_at IS NULL)
      ON CONFLICT(post_id, owner_type, owner_id) DO NOTHING
    `).bind(crypto.randomUUID(), postId, ownerType, ownerId, reason, now(env), postId).run()
    if (!(await isVisible(env.DB, postId))) {
      return jsonResponse(request, env, { error: 'Post was not found.' }, 404)
    }
    return result.meta?.changes === 1
      ? jsonResponse(request, env, { reported: true }, 201)
      : jsonResponse(request, env, { reported: true, duplicate: true })
  }

  return jsonResponse(request, env, { error: 'Route not found.' }, 404)
}

async function adminModeration(request, env, reportMatch, postMatch) {
  const token = getRequestToken(request, ['elite_admin_session'])
  const session = await findSession(env, token)
  if (session?.role !== 'admin') {
    return jsonResponse(request, env, { error: 'Administrator session is required.' }, 401)
  }

  if (postMatch) {
    if (!postIdPattern.test(postMatch[1])) {
      return jsonResponse(request, env, { error: 'Post identifier is invalid.' }, 400)
    }
    const hiddenAt = now(env)
    const results = await env.DB.batch([
      env.DB.prepare(`
        UPDATE community_posts SET hidden_at = ?, updated_at = ?
        WHERE id = ? AND hidden_at IS NULL
      `).bind(hiddenAt, hiddenAt, postMatch[1]),
      env.DB.prepare('DELETE FROM community_bookmarks WHERE post_id = ?').bind(postMatch[1]),
    ])
    return results[0]?.meta?.changes === 1
      ? jsonResponse(request, env, { ok: true })
      : jsonResponse(request, env, { error: 'Post was not found or is already hidden.' }, 404)
  }

  if (!postIdPattern.test(reportMatch[1])) {
    return jsonResponse(request, env, { error: 'Report identifier is invalid.' }, 400)
  }
  const payload = await readJsonBody(request, 1_000)
  if (!['hide', 'resolve'].includes(payload?.action)) {
    return jsonResponse(request, env, { error: 'Moderation action is invalid.' }, 400)
  }
  const report = await env.DB.prepare(`
    SELECT post_id FROM community_reports WHERE id = ? AND status = 'open'
  `).bind(reportMatch[1]).first()
  if (!report) return jsonResponse(request, env, { error: 'Report was not found or was already handled.' }, 404)

  const resolvedAt = now(env)
  const results = await env.DB.batch([
    env.DB.prepare(`
      UPDATE community_reports
      SET status = 'resolved', resolved_at = ?, resolved_by = ?
      WHERE id = ? AND status = 'open'
    `).bind(resolvedAt, session.principalId, reportMatch[1]),
    ...(payload.action === 'hide' ? [
      env.DB.prepare(`
        UPDATE community_posts SET hidden_at = ?, updated_at = ?
        WHERE id = ? AND hidden_at IS NULL
      `).bind(resolvedAt, resolvedAt, report.post_id),
      env.DB.prepare('DELETE FROM community_bookmarks WHERE post_id = ?').bind(report.post_id),
    ] : []),
  ])
  return results[0]?.meta?.changes === 1
    ? jsonResponse(request, env, { ok: true })
    : jsonResponse(request, env, { error: 'Report was not found or was already handled.' }, 404)
}

async function authenticateCommunity(request, env) {
  const token = getRequestToken(request, ['elite_student_session'])
  const session = await findSession(env, token)
  if (!session) {
    return { response: jsonResponse(request, env, { error: 'Sign in to access the Community Feed.' }, 401) }
  }

  if (session.role === 'student') {
    const student = await env.DB.prepare(`
      SELECT id, student_name, grade, active
      FROM subscriptions WHERE id = ? AND active = 1
    `).bind(session.principalId).first()
    if (!student) {
      await revokeSession(env, token)
      return { response: jsonResponse(request, env, { error: 'Subscription is inactive.' }, 403) }
    }
    return {
      ownerType: 'student',
      ownerId: student.id,
      author: {
        studentName: String(student.student_name ?? 'طالب').slice(0, 100),
        grade: String(student.grade ?? '').slice(0, 100),
        role: 'student',
        isTeacher: false,
        isVerified: true,
      },
    }
  }

  if (session.role === 'teacher') {
    const teacher = await env.DB.prepare(`
      SELECT firebase_uid, email, display_name, profile_json, active
      FROM teacher_profiles WHERE firebase_uid = ? AND active = 1
    `).bind(session.principalId).first()
    if (!teacher || normalizedEmail(teacher.email) !== normalizedEmail(session.email)) {
      await revokeSession(env, token)
      return { response: jsonResponse(request, env, { error: 'Teacher account is inactive.' }, 403) }
    }
    const profile = parseJson(teacher.profile_json, {})
    return {
      ownerType: 'teacher',
      ownerId: teacher.firebase_uid,
      author: {
        studentName: String(teacher.display_name ?? 'أستاذ').slice(0, 100),
        grade: String(profile.specialty || 'أستاذ').slice(0, 100),
        role: 'teacher',
        isTeacher: true,
        isVerified: true,
      },
    }
  }

  return { response: jsonResponse(request, env, { error: 'Student or teacher session is required.' }, 403) }
}

async function postItems(db, posts) {
  const commentsByPost = await Promise.all(posts.map(async (post) =>
    [post.id, await listComments(db, post.id)],
  ))
  const comments = new Map(commentsByPost)
  const authorRows = posts.flatMap((post) => [post, ...(comments.get(post.id) ?? [])])
  const teachers = await loadTeacherProfiles(db, authorRows)
  return posts.map((post) => {
    const postComments = comments.get(post.id) ?? []
    return {
      id: post.id,
      text: post.text,
      createdAt: post.created_at,
      author: publicAuthor(post, teachers),
      reactionCount: Number(post.reaction_count),
      isLiked: Boolean(post.is_liked),
      isSaved: Boolean(post.is_saved),
      comments: postComments.map((comment) => ({
        id: comment.id,
        author: publicAuthor(comment, teachers),
        text: comment.text,
        createdAt: comment.created_at,
      })),
      commentCount: Number(post.comment_count),
    }
  })
}

function publicAuthor(row, teachers) {
  const snapshot = parseJson(row.author_snapshot_json, {})
  const author = {
    studentName: typeof snapshot.studentName === 'string' ? snapshot.studentName : 'طالب',
    grade: typeof snapshot.grade === 'string' ? snapshot.grade : '',
    role: row.author_type,
    isTeacher: false,
    isVerified: row.author_type !== 'teacher',
  }
  if (row.author_type !== 'teacher') return author
  const teacher = teachers.get(row.author_id)
  if (!teacher || teacher.active !== 1) return author
  const profile = parseJson(teacher.profile_json, {})
  return {
    ...author,
    studentName: teacher.display_name ?? author.studentName,
    grade: profile.specialty || 'أستاذ',
    isTeacher: true,
    isVerified: true,
  }
}

async function isVisible(db, postId) {
  const post = await db.prepare(`
    SELECT 1 AS visible FROM community_posts WHERE id = ? AND hidden_at IS NULL
  `).bind(postId).first()
  return Boolean(post)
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
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return JSON.parse(new TextDecoder().decode(bytes))
}

function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(value ?? '')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback
  } catch {
    return fallback
  }
}

function normalizedEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function isMutation(method) {
  return method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE'
}

function now(env) {
  const timestamp = typeof env.now === 'function' ? env.now() : Date.now()
  return new Date(timestamp).toISOString()
}

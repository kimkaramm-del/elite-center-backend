import { readRewards } from './rewards.js'
import { readCatalog } from './catalog.js'

export async function readDashboard(db) {
  const [catalog, requests, subscriptions, staff, teachers, announcements, reports, posts, marks, imports, rewards] =
    await Promise.all([
      readCatalog(db),
      rows(db, 'SELECT * FROM registration_requests ORDER BY created_at DESC'),
      rows(db, 'SELECT * FROM subscriptions ORDER BY created_at DESC'),
      rows(db, 'SELECT * FROM staff_accounts ORDER BY created_at DESC'),
      rows(db, 'SELECT * FROM teacher_profiles ORDER BY display_name'),
      rows(db, 'SELECT * FROM announcements ORDER BY created_at DESC'),
      rows(db, 'SELECT * FROM community_reports ORDER BY created_at DESC'),
      rows(db, 'SELECT * FROM community_posts ORDER BY created_at DESC'),
      rows(db, 'SELECT * FROM marks ORDER BY date DESC, created_at DESC'),
      rows(db, 'SELECT import_json FROM mark_imports ORDER BY imported_at'),
      readRewards(db),
    ])
  return {
    catalog,
    requests: requests.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      phone: row.phone,
      gradeId: numberOrNull(row.grade_id),
      gradeTitle: row.grade_title,
      programType: row.program_type,
      subjectIds: parse(row.subject_ids_json, []),
      subjectNames: parse(row.subject_names_json, []),
      status: row.status,
      statusMessage: row.status_message,
      createdAt: row.created_at,
    })),
    subscriptions: subscriptions.map((row) => ({
      id: row.id,
      requestId: row.request_id,
      email: row.email,
      studentName: row.student_name,
      phone: row.phone,
      grade: row.grade,
      gradeId: numberOrNull(row.grade_id),
      subjectIds: parse(row.subject_ids_json, []),
      subjectNames: parse(row.subject_names_json, []),
      active: row.active === 1,
      createdAt: row.created_at,
    })),
    staff: staff.map((row) => ({
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      role: row.role,
      active: row.active === 1,
      createdAt: row.created_at,
    })),
    teachers: teachers.map((row) => {
      const profile = parse(row.profile_json, {})
      return {
        uid: row.firebase_uid,
        email: row.email,
        displayName: row.display_name ?? '',
        specialty: profile.specialty ?? '',
        title: profile.title ?? '',
        subjects: Array.isArray(profile.subjects) ? profile.subjects : [],
        active: row.active === 1,
        createdAt: row.created_at,
        approvedAt: profile.approvedAt ?? null,
        invited: row.firebase_uid.startsWith('invite:'),
      }
    }),
    announcements: announcements.map((row) => ({
      id: row.id,
      text: row.text,
      createdAt: row.created_at,
      archivedAt: row.archived_at,
      editedAt: row.edited_at,
    })),
    reports: reports.map((row) => ({
      id: row.id,
      postId: row.post_id,
      reason: row.reason,
      createdAt: row.created_at,
      resolvedAt: row.resolved_at,
    })),
    posts: posts.map((row) => ({
      id: row.id,
      text: row.text,
      studentName: parse(row.author_snapshot_json, {}).studentName,
      createdAt: row.created_at,
      hiddenAt: row.hidden_at,
    })),
    marks: marks.map((row) => ({
      id: row.id,
      subscriptionId: row.subscription_id,
      subject: row.subject,
      exam: row.exam,
      term: row.term,
      score: row.score,
      maxScore: row.max_score,
      date: row.date,
      batchId: row.batch_id,
      createdAt: row.created_at,
    })),
    imports: imports.map((row) => parse(row.import_json, {})),
    rewards,
  }
}

// D1 runs a batch as one transaction, so a failed save leaves the previous catalog in place.
export async function replaceCatalog(db, catalog) {
  const { settings, grades, news = [], digitalCourses: _ignored, ...root } = catalog
  const statements = [
    db.prepare('DELETE FROM catalog_subjects'),
    db.prepare('DELETE FROM catalog_grades'),
    db.prepare(`
      INSERT INTO catalog_settings (id, settings_json, root_json) VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET settings_json = excluded.settings_json, root_json = excluded.root_json
    `).bind(JSON.stringify(settings), JSON.stringify(root)),
  ]
  grades.forEach(({ id, name, title, stage, schedule, subjects, ...extra }, position) => {
    statements.push(db.prepare(`
      INSERT INTO catalog_grades (id, name, title, stage, position, schedule_json, extra_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(id, name, title, stage, position,
      JSON.stringify(Array.isArray(schedule) ? schedule : []), JSON.stringify(extra)))
    subjects.forEach(({ id: subjectId, name: subjectName, teachers, price, currency, ...rest }, index) => {
      statements.push(db.prepare(`
        INSERT INTO catalog_subjects (grade_id, id, name, teachers_json, price, currency, position, extra_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(id, subjectId, subjectName, JSON.stringify(teachers), Number(price), currency, index,
        JSON.stringify(rest)))
    })
  })
  // Only removed items are deleted, so reactions on the remaining news survive.
  statements.push(db.prepare('DELETE FROM news_items WHERE id NOT IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(news.map((item) => item.id))))
  news.forEach((item, position) => {
    statements.push(db.prepare(`
      INSERT INTO news_items (id, position, item_json) VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET position = excluded.position, item_json = excluded.item_json
    `).bind(item.id, position, JSON.stringify(item)))
  })
  await db.batch(statements)
}

async function rows(db, sql) {
  return (await db.prepare(sql).all()).results
}

function parse(value, fallback) {
  try {
    return JSON.parse(value) ?? fallback
  } catch {
    return fallback
  }
}

function numberOrNull(value) {
  return value === null || value === '' ? null : Number(value)
}

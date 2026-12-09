export async function readCatalog(db) {
  const [settings, grades, subjects, news] = await Promise.all([
    db.prepare('SELECT settings_json, root_json FROM catalog_settings WHERE id = 1').first(),
    db.prepare('SELECT * FROM catalog_grades ORDER BY position, id').all(),
    db.prepare('SELECT * FROM catalog_subjects ORDER BY grade_id, position, id').all(),
    db.prepare('SELECT item_json FROM news_items ORDER BY position, id').all(),
  ])
  const catalog = {
    ...JSON.parse(settings?.root_json ?? '{}'),
    settings: JSON.parse(settings?.settings_json ?? '{}'),
    grades: grades.results.map((grade) => ({
      ...JSON.parse(grade.extra_json),
      id: grade.id,
      name: grade.name,
      title: grade.title,
      stage: grade.stage,
      schedule: JSON.parse(grade.schedule_json),
      subjects: subjects.results
        .filter((subject) => subject.grade_id === grade.id)
        .map((subject) => ({
          ...JSON.parse(subject.extra_json),
          id: subject.id,
          name: subject.name,
          teachers: JSON.parse(subject.teachers_json),
          price: subject.price,
          currency: subject.currency,
        })),
    })),
    news: news.results.map((row) => JSON.parse(row.item_json)),
  }
  delete catalog.digitalCourses
  return catalog
}

export async function listNews(db, subscriptionId = null) {
  const { results } = await db.prepare(`
    SELECT n.item_json,
      COUNT(r.id) AS reaction_count,
      COALESCE(MAX(r.subscription_id = ?), 0) AS is_liked
    FROM news_items n
    LEFT JOIN news_reactions r ON r.news_id = n.id
    GROUP BY n.id
    ORDER BY n.position, n.id
  `).bind(subscriptionId).all()
  return results.map((row) => ({
    ...JSON.parse(row.item_json),
    reactionCount: Number(row.reaction_count),
    isLiked: Boolean(row.is_liked),
  }))
}

export async function toggleNewsReaction(db, { newsId, subscriptionId, now }) {
  const removed = await db.prepare(
    'DELETE FROM news_reactions WHERE news_id = ? AND subscription_id = ?',
  ).bind(newsId, subscriptionId).run()
  const isLiked = !(removed.meta?.changes > 0)
  if (isLiked) {
    await db.prepare(`
      INSERT OR IGNORE INTO news_reactions (id, news_id, subscription_id, created_at)
      VALUES (?, ?, ?, ?)
    `).bind(await reactionId(newsId, subscriptionId), newsId, subscriptionId, now).run()
  }
  const row = await db.prepare(
    'SELECT COUNT(*) AS total FROM news_reactions WHERE news_id = ?',
  ).bind(newsId).first()
  return { isLiked, reactionCount: Number(row.total) }
}

// Must match the ID produced by scripts/export-d1-source.mjs so re-imports do not collide.
async function reactionId(newsId, subscriptionId) {
  const bytes = new TextEncoder().encode(['news-reaction', newsId, subscriptionId].join('\0'))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

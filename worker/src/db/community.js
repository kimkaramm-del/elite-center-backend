export async function listVisiblePosts(db, { ownerType, ownerId, query, cursor }) {
  const search = query ? `%${escapeLike(query)}%` : ''
  const count = await db.prepare(`
    SELECT COUNT(*) AS count
    FROM community_posts p
    WHERE p.hidden_at IS NULL
      AND (? = '' OR lower(p.text || ' ' ||
        COALESCE(json_extract(p.author_snapshot_json, '$.studentName'), '') || ' ' ||
        COALESCE(json_extract(p.author_snapshot_json, '$.grade'), '')) LIKE lower(?) ESCAPE '\\')
  `).bind(search, search).first()
  const rows = await db.prepare(`
    SELECT p.*,
      (SELECT COUNT(*) FROM community_reactions r WHERE r.post_id = p.id) AS reaction_count,
      EXISTS (SELECT 1 FROM community_reactions r
        WHERE r.post_id = p.id AND r.owner_type = ? AND r.owner_id = ?) AS is_liked,
      EXISTS (SELECT 1 FROM community_bookmarks b
        WHERE b.post_id = p.id AND b.owner_type = ? AND b.owner_id = ?) AS is_saved,
      (SELECT COUNT(*) FROM community_comments c WHERE c.post_id = p.id) AS comment_count
    FROM community_posts p
    WHERE p.hidden_at IS NULL
      AND (? = '' OR lower(p.text || ' ' ||
        COALESCE(json_extract(p.author_snapshot_json, '$.studentName'), '') || ' ' ||
        COALESCE(json_extract(p.author_snapshot_json, '$.grade'), '')) LIKE lower(?) ESCAPE '\\')
    ORDER BY p.created_at DESC, p.id DESC
    LIMIT 21 OFFSET ?
  `).bind(ownerType, ownerId, ownerType, ownerId, search, search, cursor).all()
  return { rows: rows.results, count: count?.count ?? 0 }
}

export async function listOwnPosts(db, { ownerType, ownerId }) {
  const rows = await db.prepare(`
    SELECT p.*,
      (SELECT COUNT(*) FROM community_reactions r WHERE r.post_id = p.id) AS reaction_count,
      EXISTS (SELECT 1 FROM community_reactions r
        WHERE r.post_id = p.id AND r.owner_type = ? AND r.owner_id = ?) AS is_liked,
      EXISTS (SELECT 1 FROM community_bookmarks b
        WHERE b.post_id = p.id AND b.owner_type = ? AND b.owner_id = ?) AS is_saved,
      (SELECT COUNT(*) FROM community_comments c WHERE c.post_id = p.id) AS comment_count
    FROM community_posts p
    WHERE p.hidden_at IS NULL AND p.author_type = ? AND p.author_id = ?
    ORDER BY p.created_at DESC, p.id DESC
  `).bind(ownerType, ownerId, ownerType, ownerId, ownerType, ownerId).all()
  return rows.results
}

export async function listSavedPosts(db, { ownerType, ownerId }) {
  const rows = await db.prepare(`
    SELECT p.*,
      (SELECT COUNT(*) FROM community_reactions r WHERE r.post_id = p.id) AS reaction_count,
      EXISTS (SELECT 1 FROM community_reactions r
        WHERE r.post_id = p.id AND r.owner_type = ? AND r.owner_id = ?) AS is_liked,
      1 AS is_saved,
      (SELECT COUNT(*) FROM community_comments c WHERE c.post_id = p.id) AS comment_count
    FROM community_posts p
    JOIN community_bookmarks b ON b.post_id = p.id
    WHERE p.hidden_at IS NULL AND b.owner_type = ? AND b.owner_id = ?
    ORDER BY p.created_at DESC, p.id DESC
  `).bind(ownerType, ownerId, ownerType, ownerId).all()
  return rows.results
}

export async function listComments(db, postId) {
  const rows = await db.prepare(`
    SELECT * FROM community_comments WHERE post_id = ?
    ORDER BY created_at DESC, id DESC LIMIT 20
  `).bind(postId).all()
  return rows.results.reverse()
}

export async function loadTeacherProfiles(db, authorRows) {
  const ids = [...new Set(authorRows
    .filter((row) => row.author_type === 'teacher')
    .map((row) => row.author_id))]
  const profiles = new Map()
  for (let offset = 0; offset < ids.length; offset += 90) {
    const batch = ids.slice(offset, offset + 90)
    if (!batch.length) continue
    const placeholders = batch.map(() => '?').join(', ')
    const rows = await db.prepare(`
      SELECT firebase_uid, display_name, profile_json, active
      FROM teacher_profiles WHERE firebase_uid IN (${placeholders})
    `).bind(...batch).all()
    for (const profile of rows.results) profiles.set(profile.firebase_uid, profile)
  }
  return profiles
}

export async function toggleReaction(db, { postId, ownerType, ownerId, id, now }) {
  const results = await db.batch([
    db.prepare(`
      DELETE FROM community_reactions
      WHERE post_id = ? AND owner_type = ? AND owner_id = ?
    `).bind(postId, ownerType, ownerId),
    db.prepare(`
      INSERT INTO community_reactions (id, post_id, owner_type, owner_id, created_at)
      SELECT ?, ?, ?, ?, ?
      WHERE changes() = 0
        AND EXISTS (SELECT 1 FROM community_posts WHERE id = ? AND hidden_at IS NULL)
    `).bind(id, postId, ownerType, ownerId, now, postId),
  ])
  return results[1]?.meta?.changes === 1
}

export async function toggleBookmark(db, { postId, ownerType, ownerId, id, now }) {
  const results = await db.batch([
    db.prepare(`
      DELETE FROM community_bookmarks
      WHERE post_id = ? AND owner_type = ? AND owner_id = ?
    `).bind(postId, ownerType, ownerId),
    db.prepare(`
      INSERT INTO community_bookmarks (id, post_id, owner_type, owner_id, created_at)
      SELECT ?, ?, ?, ?, ?
      WHERE changes() = 0
        AND EXISTS (SELECT 1 FROM community_posts WHERE id = ? AND hidden_at IS NULL)
    `).bind(id, postId, ownerType, ownerId, now, postId),
  ])
  return results[1]?.meta?.changes === 1
}

function escapeLike(value) {
  return value.replace(/[\\%_]/g, '\\$&')
}

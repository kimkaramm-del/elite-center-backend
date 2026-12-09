const format = 'elite-center-d1-export'
const version = 3
const legacyVersion = 2
const maxPhotoBytes = 1_500_000
const batchSize = 100

const entityDefinitions = [
  {
    name: 'catalog_grades',
    table: 'catalog_grades',
    key: 'id',
    columns: ['id', 'name', 'title', 'stage', 'position', 'schedule_json', 'extra_json'],
  },
  {
    name: 'catalog_subjects',
    table: 'catalog_subjects',
    key: ['grade_id', 'id'],
    columns: ['grade_id', 'id', 'name', 'teachers_json', 'price', 'currency', 'position', 'extra_json'],
  },
  {
    name: 'catalog_settings',
    table: 'catalog_settings',
    key: 'id',
    columns: ['id', 'settings_json', 'root_json'],
  },
  {
    name: 'news_items',
    table: 'news_items',
    key: 'id',
    columns: ['id', 'position', 'item_json'],
  },
  {
    name: 'registration_requests',
    table: 'registration_requests',
    key: 'id',
    columns: [
      'id', 'name', 'email', 'phone', 'grade_id', 'grade_title', 'program_type',
      'subject_ids_json', 'subject_names_json', 'status', 'status_message',
      'firebase_uid', 'created_at', 'updated_at',
    ],
  },
  {
    name: 'subscriptions',
    table: 'subscriptions',
    key: 'id',
    columns: [
      'id', 'request_id', 'email', 'student_name', 'phone', 'grade', 'grade_id',
      'subject_ids_json', 'subject_names_json', 'code_salt', 'code_hash', 'active',
      'created_at', 'updated_at',
    ],
  },
  {
    name: 'news_reactions',
    table: 'news_reactions',
    key: 'id',
    columns: ['id', 'news_id', 'subscription_id', 'created_at'],
  },
  {
    name: 'student_profiles',
    table: 'student_profiles',
    key: 'subscription_id',
    columns: ['subscription_id', 'profile_json', 'updated_at'],
  },
  {
    name: 'firebase_student_links',
    table: 'firebase_student_links',
    key: 'firebase_uid',
    columns: ['firebase_uid', 'subscription_id', 'email', 'created_at'],
  },
  {
    name: 'teacher_profiles',
    table: 'teacher_profiles',
    key: 'firebase_uid',
    columns: [
      'firebase_uid', 'email', 'display_name', 'active', 'profile_json',
      'created_at', 'updated_at',
    ],
  },
  {
    name: 'staff_accounts',
    table: 'staff_accounts',
    key: 'id',
    columns: [
      'id', 'email', 'code_salt', 'code_hash', 'display_name', 'role', 'active',
      'created_at', 'updated_at',
    ],
  },
  {
    name: 'community_posts',
    table: 'community_posts',
    key: 'id',
    columns: [
      'id', 'author_type', 'author_id', 'author_snapshot_json', 'text',
      'hidden_at', 'created_at', 'updated_at',
    ],
  },
  {
    name: 'community_comments',
    table: 'community_comments',
    key: 'id',
    columns: [
      'id', 'post_id', 'author_type', 'author_id', 'author_snapshot_json',
      'text', 'created_at',
    ],
  },
  {
    name: 'community_reactions',
    table: 'community_reactions',
    key: 'id',
    columns: ['id', 'post_id', 'owner_type', 'owner_id', 'created_at'],
  },
  {
    name: 'community_bookmarks',
    table: 'community_bookmarks',
    key: 'id',
    columns: ['id', 'post_id', 'owner_type', 'owner_id', 'created_at'],
  },
  {
    name: 'community_reports',
    table: 'community_reports',
    key: 'id',
    columns: [
      'id', 'post_id', 'owner_type', 'owner_id', 'reason', 'status',
      'created_at', 'resolved_at', 'resolved_by',
    ],
  },
  {
    name: 'announcements',
    table: 'announcements',
    key: 'id',
    columns: ['id', 'text', 'published_by_admin_id', 'created_at', 'archived_at', 'edited_at'],
  },
  {
    name: 'notifications',
    table: 'notifications',
    key: 'id',
    columns: [
      'id', 'subscription_id', 'type', 'reference_id', 'text', 'read_at', 'created_at',
    ],
  },
  {
    name: 'reward_settings',
    table: 'reward_settings',
    key: 'id',
    columns: ['id', 'settings_json', 'settings_configured', 'updated_at'],
  },
  {
    name: 'reward_settings_history',
    table: 'reward_settings_history',
    key: 'id',
    columns: ['id', 'effective_at', 'item_json'],
  },
  {
    name: 'reward_assignments',
    table: 'reward_assignments',
    key: 'id',
    columns: ['id', 'grade_id', 'subject_id', 'due_at', 'status', 'item_json'],
  },
  {
    name: 'reward_submissions',
    table: 'reward_submissions',
    key: 'id',
    columns: [
      'id', 'assignment_id', 'subscription_id', 'text', 'submitted_at',
      'status', 'reviewed_at', 'reviewed_by', 'review_reason',
    ],
  },
  {
    name: 'reward_referral_codes',
    table: 'reward_referral_codes',
    key: 'subscription_id',
    columns: ['subscription_id', 'code', 'created_at'],
  },
  {
    name: 'reward_referrals',
    table: 'reward_referrals',
    key: 'id',
    columns: [
      'id', 'referrer_subscription_id', 'referred_subscription_id', 'referral_code',
      'status', 'first_payment_at', 'created_at', 'created_by',
    ],
  },
  {
    name: 'reward_adjustments',
    table: 'reward_adjustments',
    key: 'id',
    columns: ['id', 'subscription_id', 'month', 'currency', 'amount', 'created_at', 'item_json'],
  },
  {
    name: 'reward_statements',
    table: 'reward_statements',
    key: 'id',
    columns: [
      'id', 'subscription_id', 'month', 'amount', 'status', 'review_until',
      'approved_at', 'item_json',
    ],
  },
  {
    name: 'reward_closed_months',
    table: 'reward_closed_months',
    key: 'month',
    columns: ['month', 'closed_at', 'closed_by'],
  },
]

export class ImportValidationError extends Error {}

export async function inspectPhotoBytes(bytes, contentType) {
  const image = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  if (image.byteLength === 0 || image.byteLength > maxPhotoBytes) {
    throw new ImportValidationError('Photo size is outside the permitted range.')
  }

  const actualType = detectPhotoType(image)
  if (!actualType || actualType !== contentType) {
    throw new ImportValidationError('Photo MIME type does not match its signature.')
  }

  const digest = await crypto.subtle.digest('SHA-256', image)
  return {
    contentType: actualType,
    extension: actualType === 'image/jpeg' ? 'jpg' : actualType.slice('image/'.length),
    sizeBytes: image.byteLength,
    sha256: toHex(new Uint8Array(digest)),
  }
}

export async function importD1Bundle(database, bundle) {
  validateBundle(bundle)
  if (!database || typeof database.prepare !== 'function' || typeof database.batch !== 'function') {
    throw new TypeError('D1 database binding is unavailable.')
  }
  if (bundle.photos.length > 0) {
    throw new ImportValidationError('Profile photo imports are deferred.')
  }

  const relationshipFailures = findRelationshipFailures(bundle.entities)
  if (relationshipFailures.length > 0) {
    throw new ImportValidationError('Export bundle contains broken relationships.')
  }

  let importedRecords = 0
  for (const definition of entityDefinitions) {
    const records = bundle.entities[definition.name] ?? []
    await executeBatches(database, definition, records)
    importedRecords += records.length
  }

  return { importedRecords, importedPhotos: 0 }
}

export function findRelationshipFailures(entities, photos = []) {
  const records = (name) => entities[name] ?? []
  const requestIds = new Set(records('registration_requests').map(({ id }) => id))
  const subscriptionIds = new Set(records('subscriptions').map(({ id }) => id))
  const teacherIds = new Set(records('teacher_profiles').map(({ firebase_uid }) => firebase_uid))
  const postIds = new Set(records('community_posts').map(({ id }) => id))
  const failures = []
  const subscriptionRequestIds = new Set()

  for (const subscription of records('subscriptions')) {
    if (subscription.request_id && !requestIds.has(subscription.request_id)) {
      failures.push({ entity: 'subscriptions', id: subscription.id, relationship: 'request_id' })
    }
    if (subscription.request_id && subscriptionRequestIds.has(subscription.request_id)) {
      failures.push({ entity: 'subscriptions', id: subscription.id, relationship: 'request_id_unique' })
    }
    if (subscription.request_id) subscriptionRequestIds.add(subscription.request_id)
  }
  const newsIds = new Set(records('news_items').map(({ id }) => id))
  for (const reaction of records('news_reactions')) {
    if (!newsIds.has(reaction.news_id)) {
      failures.push({ entity: 'news_reactions', id: reaction.id, relationship: 'news_id' })
    }
    if (!subscriptionIds.has(reaction.subscription_id)) {
      failures.push({ entity: 'news_reactions', id: reaction.id, relationship: 'subscription_id' })
    }
  }
  for (const profile of records('student_profiles')) {
    if (!subscriptionIds.has(profile.subscription_id)) {
      failures.push({ entity: 'student_profiles', id: profile.source_email ?? profile.subscription_id, relationship: 'subscription_id' })
    }
  }
  for (const link of records('firebase_student_links')) {
    if (!subscriptionIds.has(link.subscription_id)) {
      failures.push({ entity: 'firebase_student_links', id: link.firebase_uid, relationship: 'subscription_id' })
    }
  }
  for (const post of records('community_posts')) {
    if (!hasPrincipal(post.author_type, post.author_id, subscriptionIds, teacherIds)) {
      failures.push({ entity: 'community_posts', id: post.id, relationship: 'author_id' })
    }
  }
  for (const comment of records('community_comments')) {
    if (comment.author_id && !hasPrincipal(comment.author_type, comment.author_id, subscriptionIds, teacherIds)) {
      failures.push({ entity: 'community_comments', id: comment.id, relationship: 'author_id' })
    }
    if (!postIds.has(comment.post_id)) {
      failures.push({ entity: 'community_comments', id: comment.id, relationship: 'post_id' })
    }
  }
  for (const name of ['community_reactions', 'community_bookmarks', 'community_reports']) {
    for (const record of records(name)) {
      if (!hasPrincipal(record.owner_type, record.owner_id, subscriptionIds, teacherIds)) {
        failures.push({ entity: name, id: record.id, relationship: 'owner_id' })
      }
      if (!postIds.has(record.post_id)) {
        failures.push({ entity: name, id: record.id, relationship: 'post_id' })
      }
    }
  }
  const assignmentIds = new Set(records('reward_assignments').map(({ id }) => id))
  for (const submission of records('reward_submissions')) {
    if (!assignmentIds.has(submission.assignment_id)) {
      failures.push({ entity: 'reward_submissions', id: submission.id, relationship: 'assignment_id' })
    }
    if (!subscriptionIds.has(submission.subscription_id)) {
      failures.push({ entity: 'reward_submissions', id: submission.id, relationship: 'subscription_id' })
    }
  }
  for (const item of records('reward_referral_codes')) {
    if (!subscriptionIds.has(item.subscription_id)) {
      failures.push({ entity: 'reward_referral_codes', id: item.subscription_id, relationship: 'subscription_id' })
    }
  }
  for (const item of records('reward_referrals')) {
    if (!subscriptionIds.has(item.referrer_subscription_id)) {
      failures.push({ entity: 'reward_referrals', id: item.id, relationship: 'referrer_subscription_id' })
    }
    if (!subscriptionIds.has(item.referred_subscription_id)) {
      failures.push({ entity: 'reward_referrals', id: item.id, relationship: 'referred_subscription_id' })
    }
  }
  for (const name of ['reward_adjustments', 'reward_statements']) {
    for (const item of records(name)) {
      if (!subscriptionIds.has(item.subscription_id)) {
        failures.push({ entity: name, id: item.id, relationship: 'subscription_id' })
      }
    }
  }
  for (const notification of records('notifications')) {
    if (!subscriptionIds.has(notification.subscription_id)) {
      failures.push({ entity: 'notifications', id: notification.id, relationship: 'subscription_id' })
    }
  }
  for (const photo of photos) {
    if (!subscriptionIds.has(photo.subscription_id)) {
      failures.push({ entity: 'student_photos', id: photo.subscription_id, relationship: 'subscription_id' })
    }
  }

  return failures
}

function validateBundle(bundle) {
  if (bundle?.manifest?.format !== format ||
      ![legacyVersion, version].includes(bundle.manifest.version)) {
    throw new ImportValidationError('Export manifest format or version is unsupported.')
  }
  if (!bundle.entities || Array.isArray(bundle.entities) || typeof bundle.entities !== 'object') {
    throw new ImportValidationError('Export entity data is missing.')
  }
  if (!Array.isArray(bundle.photos) || !Array.isArray(bundle.manifest.photos)) {
    throw new ImportValidationError('Export photo data is missing.')
  }

  if (!bundle.manifest.entities ||
      Array.isArray(bundle.manifest.entities) ||
      typeof bundle.manifest.entities !== 'object') {
    throw new ImportValidationError('Export entity manifest is missing.')
  }
  const manifestNames = Object.keys(bundle.manifest.entities).sort()
  const dataNames = Object.keys(bundle.entities).sort()
  const legacyNames = [
    'announcements', 'catalog_grades', 'catalog_settings', 'catalog_subjects',
    'community_bookmarks', 'community_comments', 'community_posts',
    'community_reactions', 'community_reports', 'firebase_student_links',
    'news_items', 'news_reactions', 'notifications', 'registration_requests',
    'staff_accounts', 'student_photos', 'student_profiles', 'subscriptions',
    'teacher_profiles',
  ]
  const expectedNames = (bundle.manifest.version === legacyVersion
    ? legacyNames
    : [...entityDefinitions.map(({ name }) => name), 'student_photos']).sort()
  if (manifestNames.length !== dataNames.length ||
      manifestNames.some((name, index) => name !== dataNames[index]) ||
      manifestNames.length !== expectedNames.length ||
      manifestNames.some((name, index) => name !== expectedNames[index])) {
    throw new ImportValidationError('Export manifest and entity data are incomplete or unsupported.')
  }

  for (const name of manifestNames) {
    const definition = entityDefinitions.find((item) => item.name === name)
    if (!definition && name !== 'student_photos') {
      throw new ImportValidationError('Export manifest contains an unsupported entity.')
    }
    if (!Array.isArray(bundle.entities[name]) ||
        bundle.entities[name].length !== bundle.manifest.entities[name].count) {
      throw new ImportValidationError('Export entity count does not match its manifest.')
    }
  }

  if (bundle.photos.length !== bundle.manifest.photos.length) {
    throw new ImportValidationError('Export photo count does not match its manifest.')
  }
  if ((bundle.entities.student_photos ?? []).length !== 0) {
    throw new ImportValidationError('Photo metadata must be supplied through the photo list.')
  }
  const photoOwners = new Set()
  for (let index = 0; index < bundle.photos.length; index += 1) {
    const expected = bundle.manifest.photos[index]
    const actual = bundle.photos[index]
    if (!expected || typeof expected !== 'object' ||
        !actual || typeof actual !== 'object' ||
        typeof actual.subscription_id !== 'string' ||
        photoOwners.has(actual.subscription_id) ||
        expected.subscription_id !== actual.subscription_id ||
        expected.sha256 !== actual.sha256 ||
        expected.size_bytes !== actual.size_bytes ||
        expected.content_type !== actual.content_type) {
      throw new ImportValidationError('Export photo metadata does not match its manifest.')
    }
    photoOwners.add(actual.subscription_id)
  }

  for (const definition of entityDefinitions) {
    const records = bundle.entities[definition.name] ?? []
    const keys = new Set()
    for (const record of records) {
      const parts = [definition.key].flat().map((column) => record?.[column])
      const key = JSON.stringify(parts)
      if (parts.some((part) => typeof part !== 'string' || part.length === 0) || keys.has(key)) {
        throw new ImportValidationError('Export entity contains a missing or duplicate key.')
      }
      keys.add(key)
    }
  }
}

async function executeBatches(database, definition, records) {
  if (records.length === 0) return
  const placeholders = definition.columns.map(() => '?').join(', ')
  const updates = definition.columns
    .filter((column) => ![definition.key].flat().includes(column))
    .map((column) => `${column} = excluded.${column}`)
    .join(', ')
  const query = `INSERT INTO ${definition.table} (${definition.columns.join(', ')}) VALUES (${placeholders}) ON CONFLICT(${[definition.key].flat().join(', ')}) DO UPDATE SET ${updates}`

  for (let offset = 0; offset < records.length; offset += batchSize) {
    const statements = records
      .slice(offset, offset + batchSize)
      .map((record) => database.prepare(query).bind(...definition.columns.map((column) => record[column] ?? null)))
    await database.batch(statements)
  }
}

function hasPrincipal(type, id, subscriptions, teachers) {
  if (typeof id !== 'string') return false
  if (type === 'student') return subscriptions.has(id)
  if (type === 'teacher') {
    const teacherId = id.startsWith('teacher:') ? id.slice('teacher:'.length) : id
    return teachers.has(teacherId)
  }
  return false
}

function detectPhotoType(bytes) {
  const isPng = bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  if (isPng) return 'image/png'

  const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (isJpeg) return 'image/jpeg'

  const isWebp = bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  if (isWebp) return 'image/webp'

  return null
}

function toHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

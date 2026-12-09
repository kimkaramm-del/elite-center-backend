import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

export const EXPORT_FORMAT = 'elite-center-d1-export'
export const EXPORT_VERSION = 3
export const LEGACY_EXPORT_VERSION = 2

export const ENTITY_NAMES = [
  'announcements',
  'catalog_grades',
  'catalog_settings',
  'catalog_subjects',
  'community_bookmarks',
  'community_comments',
  'community_posts',
  'community_reactions',
  'community_reports',
  'firebase_student_links',
  'news_items',
  'news_reactions',
  'notifications',
  'registration_requests',
  'reward_adjustments',
  'reward_assignments',
  'reward_closed_months',
  'reward_referral_codes',
  'reward_referrals',
  'reward_settings',
  'reward_settings_history',
  'reward_statements',
  'reward_submissions',
  'staff_accounts',
  'student_photos',
  'student_profiles',
  'subscriptions',
  'teacher_profiles',
]

export function stableStringify(value) {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`
}

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

export async function loadExportBundle(manifestPath) {
  const resolvedManifestPath = resolve(process.cwd(), manifestPath)
  const outputDirectory = dirname(resolvedManifestPath)
  const manifest = JSON.parse(await readFile(resolvedManifestPath, 'utf8'))

  if (manifest.format !== EXPORT_FORMAT ||
      ![LEGACY_EXPORT_VERSION, EXPORT_VERSION].includes(manifest.version)) {
    throw new Error('Unsupported export manifest format or version.')
  }
  if (!manifest.entities || Array.isArray(manifest.entities) || typeof manifest.entities !== 'object') {
    throw new Error('Export manifest has no entity map.')
  }

  const names = Object.keys(manifest.entities).sort()
  const legacyNames = [
    'announcements', 'catalog_grades', 'catalog_settings', 'catalog_subjects',
    'community_bookmarks', 'community_comments', 'community_posts',
    'community_reactions', 'community_reports', 'firebase_student_links',
    'news_items', 'news_reactions', 'notifications', 'registration_requests',
    'staff_accounts', 'student_photos', 'student_profiles', 'subscriptions',
    'teacher_profiles',
  ]
  const expectedNames = (manifest.version === LEGACY_EXPORT_VERSION
    ? legacyNames
    : ENTITY_NAMES).slice().sort()
  if (names.length !== expectedNames.length ||
      names.some((name, index) => name !== expectedNames[index])) {
    throw new Error('Export manifest has an incomplete or unsupported entity set.')
  }

  const entities = {}
  for (const name of names) {
    const entry = manifest.entities[name]
    if (entry.file !== `entities/${name}.json`) {
      throw new Error('Export manifest contains an invalid entity path.')
    }

    const contents = await readContainedFile(outputDirectory, entry.file)
    if (sha256(contents) !== entry.sha256) {
      throw new Error('Export entity checksum mismatch.')
    }
    const records = JSON.parse(contents.toString('utf8'))
    if (!Array.isArray(records) || records.length !== entry.count) {
      throw new Error('Export entity record count mismatch.')
    }
    entities[name] = records
  }

  if (!Array.isArray(manifest.photos)) {
    throw new Error('Export manifest has no photo list.')
  }
  const photos = []
  for (const photo of manifest.photos) {
    if (!/^photos\/[a-f0-9]{64}\.(png|jpg|webp)$/.test(photo.file)) {
      throw new Error('Export manifest contains an invalid photo path.')
    }
    const bytes = await readContainedFile(outputDirectory, photo.file)
    if (bytes.length !== photo.size_bytes || sha256(bytes) !== photo.sha256) {
      throw new Error('Export photo size or checksum mismatch.')
    }
    photos.push({ ...photo, bytes })
  }

  return { manifest, entities, photos }
}

async function readContainedFile(directory, file) {
  if (isAbsolute(file) || file.split(/[\\/]/).includes('..')) {
    throw new Error('Export manifest contains an invalid file path.')
  }

  const root = resolve(directory)
  const target = resolve(root, file)
  const relativePath = relative(root, target)
  if (relativePath === '..' || relativePath.startsWith(`..${sep}`)) {
    throw new Error('Export manifest contains an invalid file path.')
  }

  const rootRealPath = await realpath(root)
  const targetRealPath = await realpath(target)
  const realRelativePath = relative(rootRealPath, targetRealPath)
  if (realRelativePath === '..' || realRelativePath.startsWith(`..${sep}`)) {
    throw new Error('Export manifest contains an invalid file path.')
  }

  return readFile(targetRealPath)
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value === null || typeof value !== 'object') return value

  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortKeys(value[key])]),
  )
}

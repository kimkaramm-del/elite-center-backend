#!/usr/bin/env node

import { parseArgs } from 'node:util'
import { loadExportBundle, sha256 } from './d1-source-format.mjs'
import { findRelationshipFailures } from '../worker/src/db/import.js'

const usage = `Usage: node scripts/compare-d1-source.mjs --source <manifest.json> --target <manifest.json>

Compares exported entity IDs and relationships without printing row contents.
`

const idFields = {
  announcements: 'id',
  catalog_grades: 'id',
  catalog_settings: 'id',
  catalog_subjects: 'key',
  community_bookmarks: 'id',
  community_comments: 'id',
  community_posts: 'id',
  community_reactions: 'id',
  community_reports: 'id',
  firebase_student_links: 'firebase_uid',
  news_items: 'id',
  news_reactions: 'id',
  notifications: 'id',
  registration_requests: 'id',
  reward_adjustments: 'id',
  reward_assignments: 'id',
  reward_closed_months: 'month',
  reward_referral_codes: 'subscription_id',
  reward_referrals: 'id',
  reward_settings: 'id',
  reward_settings_history: 'id',
  reward_statements: 'id',
  reward_submissions: 'id',
  staff_accounts: 'id',
  student_photos: 'subscription_id',
  student_profiles: 'subscription_id',
  subscriptions: 'id',
  teacher_profiles: 'firebase_uid',
}

async function main() {
  const { values } = parseArgs({
    options: {
      help: { type: 'boolean', short: 'h' },
      source: { type: 'string' },
      target: { type: 'string' },
    },
    allowPositionals: false,
    strict: true,
  })

  if (values.help) {
    process.stdout.write(usage)
    return
  }
  if (!values.source || !values.target) {
    throw new Error('Pass both --source <manifest.json> and --target <manifest.json>.')
  }

  const [source, target] = await Promise.all([
    loadExportBundle(values.source),
    loadExportBundle(values.target),
  ])
  const entityNames = [...new Set([
    ...Object.keys(source.entities),
    ...Object.keys(target.entities),
  ])].sort()
  const sourceCounts = {}
  const targetCounts = {}
  const differences = []

  for (const name of entityNames) {
    const withKey = (rows) => name === 'catalog_subjects'
      ? rows.map((row) => ({ ...row, key: `${row.grade_id}:${row.id}` }))
      : rows
    const sourceRows = withKey(source.entities[name] ?? [])
    const targetRows = withKey(target.entities[name] ?? [])
    const field = idFields[name]
    sourceCounts[name] = sourceRows.length
    targetCounts[name] = targetRows.length
    if (!field) continue

    const sourceIds = new Set(sourceRows.map((row) => row[field] ?? row.source_email).filter(Boolean))
    const targetIds = new Set(targetRows.map((row) => row[field] ?? row.source_email).filter(Boolean))
    const missingIds = [...sourceIds].filter((id) => !targetIds.has(id)).map(sha256).sort()
    const extraIds = [...targetIds].filter((id) => !sourceIds.has(id)).map(sha256).sort()
    if (missingIds.length || extraIds.length) {
      differences.push({
        entity: name,
        sourceCount: sourceRows.length,
        targetCount: targetRows.length,
        missingIds,
        extraIds,
      })
    }
  }

  const sourceRelationships = findRelationshipFailures(source.entities, source.photos)
  const targetRelationships = findRelationshipFailures(target.entities, target.photos)
  const photoByOwner = (photos) => new Map(photos.map((photo) => [photo.subscription_id, photo.sha256]))
  const sourcePhotos = photoByOwner(source.photos)
  const targetPhotos = photoByOwner(target.photos)
  const photoDigestMismatches = [...new Set([...sourcePhotos.keys(), ...targetPhotos.keys()])]
    .filter((ownerId) => sourcePhotos.get(ownerId) !== targetPhotos.get(ownerId))
    .map((ownerId) => ({
      subscriptionIdHash: sha256(ownerId),
      sourceSha256: sourcePhotos.get(ownerId) ?? null,
      targetSha256: targetPhotos.get(ownerId) ?? null,
    }))
    .sort((a, b) =>
      a.subscriptionIdHash < b.subscriptionIdHash ? -1 :
        a.subscriptionIdHash > b.subscriptionIdHash ? 1 : 0,
    )

  const report = {
    sourceCounts,
    targetCounts,
    differences,
    relationshipFailures: {
      total: sourceRelationships.length + targetRelationships.length,
      source: sourceRelationships.map(redactRelationship),
      target: targetRelationships.map(redactRelationship),
    },
    photoDigestMismatches,
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
}

function redactRelationship(failure) {
  return {
    entity: failure.entity,
    idHash: sha256(String(failure.id ?? '')),
    relationship: failure.relationship,
  }
}

main().catch((error) => {
  console.error(`Error (E1003): ${error.message}`)
  process.exitCode = 1
})

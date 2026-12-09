#!/usr/bin/env node

import { parseArgs } from 'node:util'
import { loadExportBundle } from './d1-source-format.mjs'

const localImportUrl = 'http://127.0.0.1:8787/__local/import'
const maximumBundleBytes = 8_000_000
const usage = `Usage: node scripts/import-d1-source.mjs --manifest <export/manifest.json>

Imports a validated export through the local Worker at 127.0.0.1:8787.
Start it first with: npm run worker:dev
`

async function main() {
  const { values } = parseArgs({
    options: {
      help: { type: 'boolean', short: 'h' },
      manifest: { type: 'string' },
    },
    allowPositionals: false,
    strict: true,
  })

  if (values.help) {
    process.stdout.write(usage)
    return
  }
  if (!values.manifest) throw new Error('Pass --manifest <export/manifest.json>.')

  const bundle = await loadExportBundle(values.manifest)
  const payload = {
    manifest: bundle.manifest,
    entities: bundle.entities,
    photos: bundle.photos.map(({ bytes, ...photo }) => ({
      ...photo,
      bytes_base64: bytes.toString('base64'),
    })),
  }
  const body = JSON.stringify(payload)
  if (Buffer.byteLength(body) > maximumBundleBytes) {
    throw new Error('The local import bundle exceeds 8 MB; split the synthetic export before importing.')
  }

  let response
  try {
    response = await fetch(localImportUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    })
  } catch {
    throw new Error('Could not reach the local Worker. Start it with `npm run worker:dev`.')
  }
  if (!response.ok) {
    throw new Error(`The local Worker rejected the export bundle (HTTP ${response.status}).`)
  }

  const result = await response.json()
  process.stdout.write(
    `Imported ${result.importedRecords} records and ${result.importedPhotos} photos.\n`,
  )
}

main().catch((error) => {
  console.error(`Error (E1002): ${error.message}`)
  process.exitCode = 1
})

import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createRuntimeConfigScript,
  resolveAdminBuildConfig,
} from './build-config.js'

const directory = dirname(fileURLToPath(import.meta.url))
const outputDirectory = resolve(directory, 'dist')
const config = resolveAdminBuildConfig(process.env)

await rm(outputDirectory, { recursive: true, force: true })
await mkdir(outputDirectory, { recursive: true })
for (const file of ['index.html', 'styles.css', 'navigation.css', 'app.js']) {
  await cp(resolve(directory, file), resolve(outputDirectory, file))
}
const indexPath = resolve(outputDirectory, 'index.html')
const indexHtml = await readFile(indexPath, 'utf8')
await writeFile(
  indexPath,
  indexHtml.replace('__CSP_CONNECT_SRC__', config.apiBaseUrl),
  'utf8',
)
await writeFile(
  resolve(outputDirectory, 'runtime-config.js'),
  createRuntimeConfigScript(config),
  'utf8',
)

const privateNames = [
  'ADMIN_ACCESS_CODE',
  'FIREBASE_SERVICE_ACCOUNT_JSON',
  'GOOGLE_APPLICATION_CREDENTIALS',
]
for (const file of await readdir(outputDirectory)) {
  const contents = await readFile(resolve(outputDirectory, file), 'utf8')
  if (privateNames.some((name) => contents.includes(name))) {
    throw new Error(`A private server variable was embedded in ${file}.`)
  }
}
console.log(`Built admin panel for ${config.environment}: ${config.apiBaseUrl}`)

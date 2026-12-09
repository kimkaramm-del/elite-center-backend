import { readFile } from 'node:fs/promises'

const root = new URL('../', import.meta.url)

async function readJson(relativePath) {
  try {
    return JSON.parse(await readFile(new URL(relativePath, root), 'utf8'))
  } catch (error) {
    throw new Error(`تعذر قراءة ${relativePath}: ${error.message}`)
  }
}

function placeholder(value) {
  return typeof value !== 'string' ||
    value.length === 0 ||
    value.includes('replace-with')
}

let failed = false

try {
  const options = await readJson('flutter_app/firebase-options.json')
  const required = [
    'API_BASE_URL',
    'FIREBASE_API_KEY',
    'FIREBASE_APP_ID',
    'FIREBASE_MESSAGING_SENDER_ID',
    'FIREBASE_PROJECT_ID',
  ]
  for (const key of required) {
    if (placeholder(options[key])) {
      console.error(`✗ ناقص: flutter_app/firebase-options.json يحتوي على قيمة غير مجهزة لـ ${key}`)
      failed = true
    }
  }
  if (placeholder(options.GOOGLE_SERVER_CLIENT_ID) ||
      !options.GOOGLE_SERVER_CLIENT_ID.endsWith('.apps.googleusercontent.com')) {
    console.error('✗ ناقص: GOOGLE_SERVER_CLIENT_ID من نوع OAuth Web Client')
    failed = true
  }

  const googleServices = await readJson('flutter_app/android/app/google-services.json')
  const clients = googleServices.client ?? []
  const matchingClient = clients.find((client) =>
    client.client_info?.android_client_info?.package_name === 'com.elitecenter.svs')
  if (!matchingClient) {
    console.error('✗ google-services.json لا يحتوي تطبيق الحزمة com.elitecenter.elite_center')
    failed = true
  }
  if (googleServices.project_info?.project_id &&
      options.FIREBASE_PROJECT_ID &&
      !placeholder(options.FIREBASE_PROJECT_ID) &&
      googleServices.project_info.project_id !== options.FIREBASE_PROJECT_ID) {
    console.error('✗ معرف مشروع Firebase مختلف بين firebase-options.json وgoogle-services.json')
    failed = true
  }

  const envExample = await readFile(new URL('.env.example', root), 'utf8')
  for (const key of ['FIREBASE_PROJECT_ID', 'FIREBASE_SERVICE_ACCOUNT_JSON']) {
    if (!envExample.includes(`${key}=`)) {
      console.error(`✗ ناقص: ${key} غير موجود في .env.example`)
      failed = true
    }
  }

  if (!failed) {
    console.log('✓ إعدادات Firebase المحلية مترابطة ومتاحة للبناء.')
  }
} catch (error) {
  console.error(`✗ ${error.message}`)
  failed = true
}

if (failed) process.exit(1)

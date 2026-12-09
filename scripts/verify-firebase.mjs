import { readFile } from 'node:fs/promises'
import { cert, getApps, initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'

const root = new URL('../', import.meta.url)

async function loadEnv() {
  const text = await readFile(new URL('.env', root), 'utf8')
  for (const line of text.split(/\r?\n/)) {
    const index = line.indexOf('=')
    if (index > 0 && !line.startsWith('#') && !process.env[line.slice(0, index)]) {
      process.env[line.slice(0, index)] = line.slice(index + 1).replace(/^(["'])(.*)\1$/, '$2')
    }
  }
}

await loadEnv()

const serviceAccountText = process.env.FIREBASE_SERVICE_ACCOUNT_JSON
if (!serviceAccountText) {
  console.error('✗ FIREBASE_SERVICE_ACCOUNT_JSON غير موجود في .env')
  process.exit(1)
}

let serviceAccount
try {
  serviceAccount = JSON.parse(serviceAccountText)
} catch {
  console.error('✗ JSON الخاص بـ Firebase Admin غير صالح')
  process.exit(1)
}

if (!serviceAccount.project_id || !serviceAccount.client_email || !serviceAccount.private_key) {
  console.error('✗ بيانات Firebase Admin ناقصة')
  process.exit(1)
}

const options = JSON.parse(await readFile(new URL('flutter_app/firebase-options.json', root), 'utf8'))
if (serviceAccount.project_id !== options.FIREBASE_PROJECT_ID) {
  console.error('✗ مشروع Service Account لا يطابق firebase-options.json')
  process.exit(1)
}

const app = getApps().find((item) => item.name === 'elite-center-verify') ??
  initializeApp({ credential: cert(serviceAccount), projectId: serviceAccount.project_id }, 'elite-center-verify')
const auth = getAuth(app)

try {
  const users = await auth.listUsers(1)
  console.log(`✓ Firebase Admin متصل بالمشروع (${users.users.length === 1 ? 'يوجد حسابات على الأقل' : 'لا يوجد مستخدمون حالياً'})`)
} catch (error) {
  console.error(`✗ فشل Firebase Admin: ${error.code ?? error.message}`)
  process.exit(1)
}

const credential = app.options.credential
if (!credential || typeof credential.getAccessToken !== 'function') {
  console.error('✗ تعذر الحصول على صلاحية الوصول للقراءة')
  process.exit(1)
}

const access = await credential.getAccessToken()
const googleServices = JSON.parse(await readFile(new URL('flutter_app/android/app/google-services.json', root), 'utf8'))
const projectNumber = googleServices.project_info.project_number

const serviceUsage = await fetch(
  `https://serviceusage.googleapis.com/v1/projects/${projectNumber}/services/fcm.googleapis.com`,
  { headers: { authorization: `Bearer ${access.access_token}` } },
)
if (serviceUsage.ok) {
  const data = await serviceUsage.json()
  console.log(`✓ FCM API state: ${data.state ?? 'غير معروف'}`)
} else {
  console.log(`! تعذر فحص حالة FCM API (${serviceUsage.status})`)
}

const identityConfig = await fetch(
  `https://identitytoolkit.googleapis.com/v2/projects/${options.FIREBASE_PROJECT_ID}/config`,
  { headers: { authorization: `Bearer ${access.access_token}` } },
)
if (identityConfig.ok) {
  const data = await identityConfig.json()
  const signIn = data.signIn ?? data.signInConfig ?? data
  const providers = []
  if (signIn.email?.enabled === true || signIn.emailPassword?.enabled === true ||
      signIn.emailPasswordConfig?.enabled === true || signIn.emailPasswordEnabled === true) providers.push('Email/Password')
  if (signIn.phone?.enabled === true || signIn.phoneNumber?.enabled === true ||
      signIn.phoneAuthConfig?.enabled === true || signIn.phoneNumberSignIn?.enabled === true) providers.push('Phone')
  if (signIn.google?.enabled === true || signIn.googleSignIn?.enabled === true ||
      signIn.googleSignInConfig?.enabled === true) providers.push('Google')
  const providerConfigs = [
    ...(Array.isArray(signIn.providerConfigs) ? signIn.providerConfigs : []),
    ...(Array.isArray(data.providerConfigs) ? data.providerConfigs : []),
  ]
  for (const provider of providerConfigs) {
    const id = String(provider.id ?? provider.providerId ?? '').toLowerCase()
    if (id === 'google.com' && provider.enabled !== false) {
      providers.push('Google')
    }
  }
  if (JSON.stringify(data).toLowerCase().includes('"google.com"') &&
      !providers.includes('Google')) providers.push('Google')
  console.log(`✓ مزودو المصادقة المكتشفون: ${providers.length ? providers.join(', ') : 'لم تظهر الحالة في الاستجابة'}`)
} else {
  console.log(`! تعذر فحص مزودي المصادقة (${identityConfig.status})`)
}

import { cert, getApps, initializeApp } from 'firebase-admin/app'
import { getMessaging } from 'firebase-admin/messaging'

let firebaseMessaging

function getConfiguredMessaging() {
  if (firebaseMessaging) return firebaseMessaging

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON
  if (!serviceAccountJson) {
    throw new Error('Firebase Admin is not configured for push notifications.')
  }

  let serviceAccount
  try {
    serviceAccount = JSON.parse(serviceAccountJson)
  } catch {
    throw new Error('Firebase service-account JSON is invalid.')
  }
  if (!serviceAccount.project_id || !serviceAccount.client_email || !serviceAccount.private_key) {
    throw new Error('Firebase service-account JSON is incomplete.')
  }
  if (process.env.FIREBASE_PROJECT_ID &&
      process.env.FIREBASE_PROJECT_ID !== serviceAccount.project_id) {
    throw new Error('Firebase project IDs do not match.')
  }

  const app = getApps().find((item) => item.name === 'elite-center-push') ??
    initializeApp({
      credential: cert(serviceAccount),
      projectId: serviceAccount.project_id,
    }, 'elite-center-push')
  firebaseMessaging = getMessaging(app)
  return firebaseMessaging
}

export async function sendFirebasePush(fids, { title, body, data = {} }) {
  const targets = [...new Set(fids)].filter((fid) => typeof fid === 'string' && fid.length > 0)
  if (targets.length === 0) return { invalidFids: [] }

  try {
    const messaging = getConfiguredMessaging()
    const invalidFids = []
    const message = {
      notification: { title, body },
      data: Object.fromEntries(
        Object.entries(data).filter(([, value]) => typeof value === 'string'),
      ),
      android: {
        priority: 'high',
        notification: { channelId: 'elite_center' },
      },
    }
    for (let offset = 0; offset < targets.length; offset += 500) {
      const batch = targets.slice(offset, offset + 500)
      const result = await messaging.sendEachForMulticast({ ...message, fids: batch })
      result.responses.forEach((response, index) => {
        if (response.success) return
        if (response.error?.code === 'messaging/installation-id-not-registered') {
          invalidFids.push(batch[index])
          return
        }
        console.error('Firebase push delivery failed:', response.error?.code ?? 'unknown error')
      })
    }
    return { invalidFids }
  } catch (error) {
    console.error('Firebase push delivery failed:', error.message)
    return { invalidFids: [] }
  }
}

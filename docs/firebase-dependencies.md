# Firebase Dependencies

## Summary

Firebase is active in authentication and push notifications. Firebase Admin is active only for Google ID-token verification and FCM. No Firestore or Firebase Storage implementation was found.

## Flutter client

Packages:

- `firebase_core`
- `firebase_auth`
- `firebase_messaging`

Relevant files:

- `flutter_app/lib/firebase_options.dart`
- `flutter_app/lib/data/firebase_service.dart`
- `flutter_app/lib/data/google_auth_service.dart`
- `flutter_app/lib/data/firebase_messaging_service.dart`

## Google Sign-In flow

1. Flutter initializes Firebase.
2. Flutter initializes Google Sign-In with a server OAuth client ID.
3. Flutter signs the Google credential into Firebase Auth.
4. Flutter obtains a Firebase ID token.
5. The token is sent to `/api/auth/google/student` or `/api/auth/google/teacher`.
6. Firebase Admin verifies the token and Google sign-in provider.
7. The Node server creates or restores an application session.

The Google Web client ID and Firebase values are supplied with Dart defines or remote config. These values are configuration identifiers, not server secrets.

## Firebase Admin

Server modules:

- `server/firebase-auth.js`
- `server/firebase-messaging.js`

Credentials come from `FIREBASE_SERVICE_ACCOUNT_JSON` or `FIREBASE_PROJECT_ID` environment variables. The service-account JSON must remain secret.

Server usage:

- Verify Firebase ID tokens
- Require `email_verified`
- Require the `google.com` sign-in provider
- Send FCM push messages to stored installation IDs

## Firebase Cloud Messaging

The app stores an installation ID and registers it through `/api/notifications/device`. The server stores device records and sends FCM on notifications, announcement, reward, mark, and schedule events where implemented.

FCM is a required external service unless it is replaced by a different push system. D1 and Workers do not replace FCM.

## Firebase-dependent stored data

- `firebaseStudentLinks`: Firebase UID -> subscription ID
- Registration requests may contain `firebaseUid`
- Teacher profiles use Firebase UID keys
- Notification device records contain installation FIDs

These records must be migrated or mapped before removing Firebase Auth.

## Removal assessment

Do not remove Firebase packages in this phase.

Firebase Auth can be reduced only after direct Google OAuth or an alternative authentication design is implemented and tested. FCM should remain until push delivery is proven on a replacement service.


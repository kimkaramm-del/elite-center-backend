# Elite Center backend

This repository contains the Node.js API, its persistent-data directory, and the admin panel source. It is separate from the Flutter app repository.

## Deploy with Render

1. Push this directory as the root of a separate GitHub repository. Do not include `.env`, `data/`, SQLite files, or student data.
2. In Render, create a Blueprint from that repository and apply `render.yaml`. It creates the API and admin static site.
3. Configure Firebase Authentication (Google sign-in) in Firebase project `elite-center-5`. Set the API environment in Render:
   - `ADMIN_ACCESS_CODE`: a new, strong admin login code.
   - `FIREBASE_PROJECT_ID`: `elite-center-5`; it must match the service account.
   - `FIREBASE_SERVICE_ACCOUNT_JSON`: the complete service-account JSON. Keep it only in Render's secret environment variables.
4. Keep the persistent disk mounted at `/var/data`. The deployment config sets `ELITE_DATA_DIR` there.
5. To move application data from the persistent SQLite database to Realtime Database, first back up the Render disk, then set `DATA_STORE=firebase`. On first startup the backend copies SQLite entries and legacy JSON files only when the corresponding Firebase keys are missing; it does not overwrite existing Firebase data. Subsequent reads and writes use Firebase.
6. Deploy `database.rules.json` with Firebase CLI (`firebase deploy --only database`) to deny direct client access. The backend uses the Admin SDK and continues to access the database; clients should use the API.
7. Before relying on the Flutter app, fill the public Firebase fields in `remote-config/config.json` (`projectId`, `apiKey`, `appId`, `messagingSenderId`, and Google `serverClientId`). Do not put service-account credentials in that file.
8. Confirm `https://elite-center-backend.onrender.com/api/health` returns `{"ok":true}`, `/config.json` returns the app config, and the admin site can sign in.

The admin site is served separately at `https://elite-center-admin.onrender.com`. The API's CORS allowlist is configured for that origin.

## Google sign-in and persistent SQLite

The Flutter Android application uses package `com.elitecenter.svs` in Firebase project `elite-center-5`. Google sign-in is enabled; add SHA-1 and SHA-256 for each signing certificate, then download that project's `google-services.json` to `flutter_app/android/app/google-services.json`. Confirm its Android package is `com.elitecenter.svs`. The current release build uses the debug signing key; add the real release key fingerprints before distributing a release signed with it.

The app loads public Firebase settings and the Google Web OAuth client ID from `/config.json`; the service-account JSON is never an app setting. In Render, set `FIREBASE_PROJECT_ID=elite-center-5` and ensure `FIREBASE_SERVICE_ACCOUNT_JSON` is a secret from that same project. The backend rejects missing or mismatched project IDs. With `DATA_STORE=sqlite`, `FIREBASE_DATABASE_URL` and a Realtime Database are not required for authentication.

Keep the API service configured with `DATA_STORE=sqlite`, `ELITE_DATA_DIR=/var/data`, and a persistent disk mounted at `/var/data`. The database file is `/var/data/elite-center.sqlite`; restart or redeploy the service and verify existing app data remains available. Do not remove the disk or change its mount path. To verify the admin app, `/admin` should return `302` to `/admin/`; `/admin/`, `/admin/styles.css`, `/admin/runtime-config.js`, and `/admin/app.js` should then return `200` with HTML, CSS, and JavaScript MIME types respectively.

## Local run

```sh
npm ci
cp .env.example .env
# Fill the Firebase server settings and choose a new local admin code in .env.
npm start
```

The API uses `./data` locally. Build the admin panel for a production API URL with:

```sh
API_BASE_URL=https://elite-center-backend.onrender.com npm run admin:build
```

`DATA_STORE=sqlite` keeps the local SQLite store. Set `DATA_STORE=firebase` and `FIREBASE_DATABASE_URL` to use Firebase Realtime Database. Both authentication and the database use the Firebase Admin service account; never commit its JSON or place it in public app configuration.

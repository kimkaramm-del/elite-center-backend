# Elite Center project instructions

## Stack and folders
- `server/`: Node.js API, authentication, persistence, and Firebase services.
- `admin-panel/`: static HTML, CSS, and JavaScript admin interface; scripts are external for CSP.
- `flutter_app/lib/data/`: Flutter API and Firebase services.
- `flutter_app/lib/screens/`: Arabic-first Flutter app screens.
- `flutter_app/lib/widgets/`: reusable Flutter UI components.
- `tests/`: Node.js tests; `scripts/` and `remote-config/`: validation tools and runtime configuration.

## UI style source of truth
- `flutter_app/lib/theme.dart` owns `EliteColors`, Noto Sans Arabic, Material 3 themes, and shared UI treatments.
- Spacing is expressed with nearby `SizedBox` and `EdgeInsets` values; reuse the closest existing screen pattern.
- Use PascalCase for Dart types, lowerCamelCase for members, and `_` prefixes for private Dart members.
- Light and dark themes come from `buildEliteTheme` / `buildEliteDarkTheme`; `main.dart` currently selects light mode.
- Arabic is the app locale; preserve automatic RTL and prefer directional alignment/padding APIs.
- Use Material `Icons`; reuse existing `HoverDepth` and shimmer animations rather than adding animation packages.

## Rules
- No new colors, fonts, icon sets, UI libraries, or CSS frameworks; use existing tokens only.
- No inline styles or inline scripts; preserve the admin panel's CSP-compatible external assets.
- New UI must match existing screens; reuse the closest pattern, don't invent.
- Keep diffs minimal: no reformatting, renames, or refactors; add no dependencies unless unavoidable.
- No docs, tests, or sample data unless asked. One task per run.
- Preserve Arabic localization, RTL behavior, and existing error handling.

## Commands
- `npm install`
- `npm run server`
- `npm test`
- `npm run lint`
- `cd flutter_app && flutter pub get`
- `cd flutter_app && flutter run --dart-define-from-file=firebase-options.json`
- `cd flutter_app && flutter analyze && flutter test`
- `npm run android:build:debug`

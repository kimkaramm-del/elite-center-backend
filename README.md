# مركز النخبة

تطبيق الطلاب الأصلي مبني بـ Flutter في `flutter_app/`. يستخدم التطبيق واجهة Node.js API في `server/` للكتالوج وتسجيل الدخول والبيانات الخاصة بالطالب.

## تشغيل API

يتطلب Node.js 22.13 أو أحدث. انسخ `.env.example` إلى `.env` واضبط القيم المحلية، ثم شغّل:

```sh
npm ci
npm start
```

يستمع API افتراضياً على `http://127.0.0.1:3001`. يقرأ الكتالوج الأولي من `server/catalog.json` ويحفظ بيانات التشغيل في SQLite. غيّر `API_PORT` و`API_HOST` عند الحاجة. لا ترفع `.env` أو قاعدة البيانات أو بيانات الطلاب إلى Git.

للنشر على Render، يثبت `render.yaml` الاعتماديات ويشغّل API مع فحص صحة على `/api/health` وقرص بيانات دائم في `/var/data`. اضبط `ADMIN_ACCESS_CODE` وبيانات Firebase كمتغيرات سرية في خدمة الاستضافة. شغّل نسخة واحدة من الخادم لكل قاعدة SQLite.

## لوحة الإدارة الخارجية

واجهة الإدارة مستقلة في `admin-panel/` وتُنشر كـ Render Static Site باسم `elite-center-admin`، منفصلة عن Flutter وAPI. أمر البناء هو `node build.mjs` ومجلد النشر `dist/`. اضبط `API_BASE_URL` كمتغير غير سري في خدمة اللوحة؛ يُضمّن عنوان API العام فقط في `runtime-config.js`.

للبناء المحلي المعزول استخدم `npm run admin:build:local`؛ يحدد `APP_ENV=staging` وواجهة API المحلية صراحةً. يرفض البناء توجيه نسخة staging إلى API الإنتاج.

يجب أن يتضمن `CORS_ORIGINS` في خدمة API عنوان اللوحة عبر HTTPS. تسجيل الدخول يستخدم `ADMIN_ACCESS_CODE` الموجود في أسرار API فقط، ثم جلسة Cookie من نوع HttpOnly مع CSRF token header؛ لا تحفظ الواجهة رمز الدخول. لا تضع `ADMIN_ACCESS_CODE` أو `FIREBASE_SERVICE_ACCOUNT_JSON` في خدمة Static Site أو ملفاتها.

## تطبيق الهاتف (Flutter)

يتطلب Flutter stable وAndroid SDK وJDK 21. لتشغيل التطبيق من مجلد Flutter:

```sh
cd flutter_app
flutter pub get
flutter run --flavor production --dart-define-from-file=firebase-options.json
```

يقرأ التطبيق عنوان API وإعداد Firebase من `/config.json` على `https://elite-center-backend.onrender.com` افتراضياً. لاختبار API محلي، حدّث `REMOTE_CONFIG_URL` وإعداد `apiBaseUrl` المحليين بما يناسب المحاكي أو الجهاز.

لبناء نسخة Android محلية منفصلة بمعرّف `com.elitecenter.svs.staging` شغّل `npm run android:build:staging:local`. يتطلب البناء عنوان `REMOTE_CONFIG_URL` محلياً صريحاً، ولا يستخدم إعداد Firebase Android الإنتاجي. عامل `/config.json` المحلي في Worker يعيد إعداداً اصطناعياً بلا قيم Firebase؛ اختبارات تسجيل الدخول الفعلية تحتاج موارد staging معتمدة ومنفصلة.

لبناء APK إصدار Release أصغر حجماً ومقسّم حسب معمارية الجهاز من جذر المشروع:

```sh
npm run android:build
```

يتطلب الأمر إعداد `flutter_app/firebase-options.json` بالقيم الحقيقية كما في قسم Firebase أدناه. ينتج ثلاثة ملفات في `flutter_app/build/app/outputs/flutter-apk/`: اختر `app-production-arm64-v8a-release.apk` لمعظم الهواتف الحديثة، أو الملف المطابق لمعمارية جهازك. ولإنشاء APK Debug للتطوير استخدم `npm run android:build:debug`. يتطلب بناء Release ملف `flutter_app/android/key.properties` (انسخ `key.properties.example`) يشير إلى keystore حقيقي؛ وبدونه يفشل البناء برسالة واضحة.

### إعداد Firebase

يستخدم التطبيق Firebase Authentication لتسجيل الدخول عبر Google وFirebase Cloud Messaging للإشعارات. أضف تطبيق Android بمعرّف الحزمة `com.elitecenter.svs` إلى مشروع Firebase الجديد، واحفظ ملف `google-services.json` الذي نزّلته من المشروع الجديد في `flutter_app/android/app/google-services.json`. فعّل مزوّد Google من Firebase Console، ثم أضف بصمتي SHA-1 وSHA-256 لشهادات التوقيع المستخدمة. اعرض بصمات البناء المحلي بالأمر `cd flutter_app && ./android/gradlew -p android signingReport`. إعداد Release الحالي يوقّع بمفتاح Debug، لذلك أضف بصماته للاختبار، وأضف أيضًا بصمات مفتاح Release الحقيقي قبل توزيع نسخة موقّعة به. بعد تغيير بصمات التطبيق نزّل `google-services.json` مجددًا.

تُحمّل قيم Firebase العامة ومعرّف Web OAuth من `https://elite-center-backend.onrender.com/config.json`. حدّث `remote-config/config.json` و`flutter_app/firebase-options.json` بقيم المشروع الجديد، وتأكد من أن `google.serverClientId` هو OAuth Web Client ID من المشروع نفسه. جهّز `flutter_app/firebase-options.json` محلياً اعتماداً على `flutter_app/firebase-options.example.json`، ثم شغّل التطبيق باستخدام:

```sh
cd flutter_app
flutter run --dart-define-from-file=firebase-options.json
```

يحتاج الخادم إلى `FIREBASE_PROJECT_ID=elite-center-5` و`FIREBASE_SERVICE_ACCOUNT_JSON` من المشروع نفسه كمتغيرين في خدمة API على Render؛ خزّن حساب الخدمة كسرّ في Render فقط، ولا تضفه إلى التطبيق أو Git. يرفض الباك-إند بدء مصادقة Firebase عند غياب معرّف المشروع أو عدم تطابقه مع حساب الخدمة. يقوم التطبيق بتسجيل الدخول عبر Google، ثم Firebase Auth، ثم يرسل Firebase ID Token إلى `/api/auth/google/student` أو `/api/auth/google/teacher`. يصدر الخادم جلسة مستقلة بعد التحقق من الحساب والاشتراك النشط أو اعتماد الأستاذ. يستخدم التطبيق جلسة `Bearer` في `Authorization`، بينما تتطلب طلبات المتصفح المعتمدة على Cookie ترويسة `X-Elite-CSRF: 1` مع طلب same-origin.

تأكد من أن إعدادات خدمة Render تستخدم `DATA_STORE=sqlite` و`ELITE_DATA_DIR=/var/data` مع Persistent Disk مركّب عند `/var/data`. قاعدة البيانات الفعلية هي `/var/data/elite-center.sqlite`؛ أعد تشغيل الخدمة وتحقق من بقاء كتالوج أو سجل اختبار محفوظ عبر API/لوحة الإدارة. لا تحذف القرص أو تغيّر نقطة تركيبه أثناء النشر.

يمكن التحقق من جاهزية القيم قبل البناء بأمر واحد:

```sh
npm run firebase:check
```

عند تسجيل طالب جديد عبر Google، يُفتح نموذج التسجيل مع تعبئة الاسم والبريد الموثقين. يبقى الطلب بانتظار موافقة الإدارة، ثم يُربط اشتراكه بحساب Google عند تسجيل الدخول التالي. أما الطالب الذي لديه اشتراك قائم غير مربوط فيستخدم كود المعهد لربطه.

## التطوير والفحوصات

```sh
npm test
npm run lint
```

واختبارات Flutter:

```sh
cd flutter_app
flutter test
```
# elite-center-new

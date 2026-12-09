import java.net.URI
import java.util.Base64
import java.util.Properties

val keystorePropertiesFile = rootProject.file("key.properties")
val keystoreProperties = Properties()
if (keystorePropertiesFile.exists()) {
    keystoreProperties.load(keystorePropertiesFile.inputStream())
}

plugins {
    id("com.android.application")
    id("com.google.gms.google-services")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

android {
    namespace = "com.elitecenter.svs"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = "com.elitecenter.svs"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    flavorDimensions += "environment"
    productFlavors {
        create("production") {
            dimension = "environment"
            applicationId = "com.elitecenter.svs"
        }
        create("staging") {
            dimension = "environment"
            applicationId = "com.elitecenter.svs.staging"
        }
    }

    buildTypes {
        release {
            signingConfig = if (keystorePropertiesFile.exists()) {
                signingConfigs.create("release").apply {
                    val storeFilePath = keystoreProperties.getProperty("storeFile")
                    val storePasswordValue = keystoreProperties.getProperty("storePassword")
                    val keyAliasValue = keystoreProperties.getProperty("keyAlias")
                    val keyPasswordValue = keystoreProperties.getProperty("keyPassword")
                    require(!storeFilePath.isNullOrBlank() &&
                        !storePasswordValue.isNullOrBlank() &&
                        !keyAliasValue.isNullOrBlank() &&
                        !keyPasswordValue.isNullOrBlank()) {
                        "Invalid key.properties: storeFile, storePassword, keyAlias, and keyPassword are required for release builds."
                    }
                    val releaseStoreFile = rootProject.file(storeFilePath)
                    require(releaseStoreFile.isFile) {
                        "Release keystore not found: ${releaseStoreFile.absolutePath}"
                    }
                    storeFile = releaseStoreFile
                    storePassword = storePasswordValue
                    keyAlias = keyAliasValue
                    keyPassword = keyPasswordValue
                }
            } else {
                null
            }
        }
    }
}

tasks.configureEach {
    if (name.contains("Release", ignoreCase = true)) {
        doFirst {
            require(keystorePropertiesFile.exists()) {
                "Release build requires flutter_app/android/key.properties with a real signing keystore. Create it locally or provide Android release secrets in CI."
            }
        }
    }
}

val verifyStagingDartDefines = tasks.register("verifyStagingDartDefines") {
    doLast {
        val encodedDefines = providers.gradleProperty("dart-defines").orNull
        val defines = encodedDefines
            ?.split(",")
            ?.map { encoded ->
                String(Base64.getDecoder().decode(encoded), Charsets.UTF_8)
            }
            .orEmpty()
        require("APP_ENV=staging" in defines) {
            "Staging builds must pass --dart-define=APP_ENV=staging."
        }

        val remoteConfigUrl = defines
            .firstOrNull { it.startsWith("REMOTE_CONFIG_URL=") }
            ?.substringAfter("=")
            ?.takeIf { it.isNotBlank() }
            ?: error("Staging builds must pass an explicit REMOTE_CONFIG_URL.")
        val configUri = URI(remoteConfigUrl)
        require(configUri.isAbsolute && configUri.host != null &&
            configUri.rawUserInfo == null) {
            "Staging REMOTE_CONFIG_URL must be an absolute URL without credentials."
        }
        val isLoopback = configUri.host in setOf("localhost", "127.0.0.1", "::1")
        require(configUri.scheme == "https" ||
            configUri.scheme == "http" && isLoopback) {
            "Staging REMOTE_CONFIG_URL must use HTTPS except for localhost."
        }
        require(configUri.host != "elite-center-backend.onrender.com") {
            "Staging builds must not fetch production remote config."
        }
    }
}

tasks.configureEach {
    if (name.startsWith("processStaging") && name.endsWith("GoogleServices")) {
        enabled = false
    }
    if (name.startsWith("preStaging") ||
        name.startsWith("compileFlutterBuildStaging")) {
        dependsOn(verifyStagingDartDefines)
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}

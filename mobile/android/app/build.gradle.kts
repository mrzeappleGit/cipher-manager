import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.cipher.manager"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.cipher.manager"
        minSdk = 24
        targetSdk = 36
        versionCode = 10
        versionName = "0.1.9"
    }

    // `-Pplay=<file.properties>` signs with your Play upload key, kept outside the repo:
    // the file holds `password=`, the key is the .jks of the same name beside it.
    val forPlay = project.hasProperty("play")
    if (forPlay) {
        val secrets = file(project.property("play")!!)
        val key = Properties().apply { secrets.inputStream().use { load(it) } }
        signingConfigs.create("play") {
            storeFile = secrets.resolveSibling(secrets.nameWithoutExtension + ".jks")
            storePassword = key.getProperty("password")
            keyAlias = "upload"
            keyPassword = key.getProperty("password")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // Debug-signed by default, so `assembleRelease` produces an APK
            // that installs over earlier debug-signed ones.
            signingConfig = signingConfigs.getByName(if (forPlay) "play" else "debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")

    // Test-only, never shipped: the SDK's android.jar ships a stubbed org.json
    // whose methods throw in JVM unit tests, so put a real one on the test
    // classpath ahead of it.
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}

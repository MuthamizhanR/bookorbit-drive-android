plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.bookorbit.drive"
    compileSdk = 35
    buildToolsVersion = "35.0.0"

    defaultConfig {
        applicationId = "com.bookorbit.drive"
        minSdk = 26
        targetSdk = 35
        versionCode = 4
        versionName = "1.3.0-drive"
    }

    signingConfigs {
        create("release") {
            storeFile = file("../bookorbit-release.jks")
            storePassword = System.getenv("BOOKORBIT_KEYSTORE_PASS") ?: "bookorbit2026"
            keyAlias = "bookorbit"
            keyPassword = System.getenv("BOOKORBIT_KEY_PASS") ?: "bookorbit2026"
            enableV1Signing = true
            enableV2Signing = true
            enableV3Signing = true
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
        debug {
            signingConfig = signingConfigs.getByName("release")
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
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.browser:browser:1.8.0")
    implementation("androidx.documentfile:documentfile:1.0.1")
    implementation("com.google.android.gms:play-services-auth:21.3.0")
}

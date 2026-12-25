plugins {
    id("com.android.application")
}

android {
    namespace = "com.tuitiontracker.app"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.tuitiontracker.app"
        minSdk = 21
        targetSdk = 34
        versionCode = 2
        versionName = "1.1"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

// No third-party dependencies: the wrapper is a WebView and nothing else.

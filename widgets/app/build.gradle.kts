plugins {
    id("com.android.application") version "8.11.1"
    id("org.jetbrains.kotlin.android") version "2.2.0"
}

val widgetRevision = providers.gradleProperty("widgetRevision").orElse("1").get().toInt()
android {
    namespace = "com.themedo.st.widgets"
    compileSdk = 36
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    defaultConfig {
        applicationId = "com.themedo.st.widgets"
        minSdk = 31
        targetSdk = 36
        versionCode = widgetRevision
        versionName = "1.0.$widgetRevision"
    }
}

dependencies {
    implementation("androidx.work:work-runtime:2.10.3")
    testImplementation("org.json:json:20250517")
    testImplementation("junit:junit:4.13.2")
}

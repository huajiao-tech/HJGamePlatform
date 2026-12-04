plugins { id("com.android.library"); alias(libs.plugins.kotlin.android) }
val toolchain = rootProject.extra["billiardsToolchain"] as Map<*, *>
android {
    namespace = "dev.gameplatform.platform"
    compileSdk = (toolchain["androidCompileSdk"] as Number).toInt()
    defaultConfig { minSdk = 24; consumerProguardFiles("consumer-rules.pro") }
    kotlinOptions { jvmTarget = "17" }
    testOptions { unitTests.isIncludeAndroidResources = true }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
}
dependencies {
    api(project(":cocos-core"))
    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
}

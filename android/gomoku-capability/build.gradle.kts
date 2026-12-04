plugins {
    id("com.android.library")
    alias(libs.plugins.kotlin.android)
}
val toolchain = rootProject.extra["billiardsToolchain"] as Map<*, *>
android {
    namespace = "dev.gameplatform.gomoku"
    compileSdk = (toolchain["androidCompileSdk"] as Number).toInt()
    buildToolsVersion = toolchain["androidBuildTools"] as String
    ndkVersion = toolchain["androidNdk"] as String
    // Packaging floor follows the host; Native creation still requires API29+/arm64.
    defaultConfig { minSdk = 24; consumerProguardFiles("consumer-rules.pro") }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
    testOptions { unitTests.isIncludeAndroidResources = true }
    sourceSets.getByName("main").jniLibs.srcDir(providers.gradleProperty("hjGameGomokuLibs").orElse("../../build/gomoku-libs"))
}
dependencies {
    api(project(":cocos-core"))
    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
}

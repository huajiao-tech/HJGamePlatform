plugins {
    id("com.android.library")
    alias(libs.plugins.kotlin.android)
}
val toolchain = rootProject.extra["billiardsToolchain"] as Map<*, *>
android {
    namespace = "dev.gameplatform.billiards"
    compileSdk = (toolchain["androidCompileSdk"] as Number).toInt()
    buildToolsVersion = toolchain["androidBuildTools"] as String
    ndkVersion = toolchain["androidNdk"] as String
    defaultConfig {
        minSdk = 24; targetSdk = 34
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        consumerProguardFiles("consumer-rules.pro")
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
    sourceSets.getByName("main").jniLibs.srcDir(providers.gradleProperty("hjGameCapabilityLibs").orElse("../../build/dynamic-capability-libs"))
    sourceSets.getByName("androidTest").assets.srcDir(layout.buildDirectory.dir("generated/probe-assets"))
    testOptions { unitTests.isIncludeAndroidResources = true }
}
dependencies {
    androidTestImplementation(project(":gomoku-capability"))

    api(project(":cocos-core"))
    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.core)
    androidTestImplementation(libs.androidx.test.junit)
}
val stageProbe = tasks.register<Sync>("stageBilliardsProbe") {
    val exported = providers.gradleProperty("hjGameCocosProject")
    if (exported.isPresent) from(file(exported.get()).resolve("build/android/data/assets/billiards")) { into("billiards-fixture") }
    inputs.files("../../content/internal/catalogidentity/catalog-signing.json", "../../scripts/prepare-billiards-probe.py", "../../scripts/catalog_signing.py")
    val signingKey = providers.environmentVariable("CONTENT_KEY_FILE")
    if (signingKey.isPresent) inputs.file(signingKey.get())
    doLast {
        require(signingKey.isPresent) { "Configure a local USB development signing key for instrumentation" }
        require(exported.isPresent) { "Export a matching billiards bundle before instrumentation" }
        exec {
            commandLine("python3", file("../../scripts/prepare-billiards-probe.py"), "--bundle", file(exported.get()).resolve("build/android/data/assets/billiards"), "--output", layout.buildDirectory.dir("generated/probe-assets").get().asFile)
        }
    }
    into(layout.buildDirectory.dir("generated/probe-assets"))
}
tasks.matching { it.name == "preDebugAndroidTestBuild" }.configureEach { dependsOn(stageProbe) }

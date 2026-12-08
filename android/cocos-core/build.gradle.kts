import groovy.json.JsonSlurper
import java.security.KeyFactory
import java.security.interfaces.ECPublicKey
import java.security.spec.X509EncodedKeySpec
import java.util.Base64

plugins {
    id("com.android.library")
    alias(libs.plugins.kotlin.android)
}

val releaseVersion = file("../../VERSION").readText().trim()
require(releaseVersion.matches(Regex("(?:0|[1-9][0-9]{0,2})\\.(?:0|[1-9][0-9]{0,2})\\.(?:0|[1-9][0-9]{0,2})")))
val toolchain = rootProject.extra["billiardsToolchain"] as Map<*, *>
val engineRoot = file("../../work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/native")
val generatedJava = layout.buildDirectory.dir("generated/engine-java")
val catalogTrust = JsonSlurper().parse(file("../../content/internal/catalogidentity/catalog-signing.json")) as Map<*, *>
require(catalogTrust.keys == setOf("schemaVersion", "keyId", "algorithm", "curve", "publicKey"))
require(catalogTrust["schemaVersion"] == 1 && catalogTrust["algorithm"] == "ECDSA_P256_SHA256" && catalogTrust["curve"] == "P-256")
val catalogKeyId = catalogTrust["keyId"] as String
val catalogPublicKey = catalogTrust["publicKey"] as String
require(catalogKeyId.matches(Regex("[A-Za-z0-9_.-]{1,64}")))
val catalogDer = Base64.getDecoder().decode(catalogPublicKey)
require(Base64.getEncoder().encodeToString(catalogDer) == catalogPublicKey)
val catalogEc = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(catalogDer)) as ECPublicKey
require(catalogEc.params.curve.field.fieldSize == 256 && catalogDer.size == 91)
listOf("hjGameCatalogKeyCurrentId", "hjGameCatalogKeyCurrentBase64", "hjGameCatalogKeyNextId", "hjGameCatalogKeyNextBase64", "hjGameDebugCatalogKeyNextId", "hjGameDebugCatalogKeyNextBase64").forEach {
    require(!providers.gradleProperty(it).isPresent) { "Catalog trust is fixed in content/internal/catalogidentity/catalog-signing.json; build overrides are forbidden" }
}
android {
    namespace = "dev.gameplatform.sdk.core"
    compileSdk = (toolchain["androidCompileSdk"] as Number).toInt()
    buildToolsVersion = toolchain["androidBuildTools"] as String
    ndkVersion = toolchain["androidNdk"] as String
    defaultConfig {
        minSdk = 24
        targetSdk = 34
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        consumerProguardFiles("consumer-rules.pro")
        // A distributable build must supply the identity generated from its exact Native/Launcher inputs.
        buildConfigField("String", "ENGINE_BUILD_ID", "\"${providers.gradleProperty("hjGameEngineBuildId").orElse("unconfigured-runtime").get()}\"")
        buildConfigField("String", "CATALOG_KEY_ID", "\"$catalogKeyId\"")
        buildConfigField("String", "CATALOG_PUBLIC_KEY", "\"$catalogPublicKey\"")
    }
    buildTypes.all {
        buildConfigField("String", "SDK_VERSION", "\"$releaseVersion\"")
    }
    buildFeatures { buildConfig = true }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        moduleName = "hjgame_core"
        jvmTarget = "17"
        // Preserve the actual Java default methods implemented by existing hosts.
        freeCompilerArgs += "-Xjvm-default=all"
    }
    testOptions { unitTests.isIncludeAndroidResources = true }
    sourceSets.getByName("test").resources.srcDir("../../tests/fixtures")
    sourceSets.getByName("test").resources.srcDir("../../config")
    sourceSets.getByName("test").resources.srcDir("../../content/internal/catalogidentity")
    sourceSets.getByName("androidTest").assets.srcDir(layout.buildDirectory.dir("generated/probe-assets"))
    sourceSets.getByName("main") {
        java.srcDir(generatedJava)
        res.srcDir(engineRoot.resolve("cocos/platform/android/libcocos2dx/src/main/res"))
        assets.srcDir(layout.buildDirectory.dir("generated/launcher-assets"))
        jniLibs.srcDir(providers.gradleProperty("hjGameNativeLibs").orElse("../../build/dynamic-libs"))
    }
}

apply(from = "../runtime/isolate-engine-jars.gradle")
val prepareEngineJava = tasks.register<Exec>("prepareEngineJava") {
    commandLine("python3", file("../../scripts/prepare-embedded-adapter.py").absolutePath)
}
val stageEngineJava = tasks.register<Sync>("stageEngineJava") {
    dependsOn(prepareEngineJava)
    inputs.file("build.gradle.kts")
    from("../../build/embedded-adapter/java")
    into(generatedJava)
    filter { line: String ->
        line.replace("BuildConfig.DEBUG", "dev.gameplatform.sdk.core.BuildConfig.DEBUG")
            .replace(Regex("""(?<![\w.])R\."""), "dev.gameplatform.sdk.core.R.")
    }
}
val stageLauncher = tasks.register<Sync>("stageLauncher") {
    val exported = providers.gradleProperty("hjGameCocosProject")
    // Unit tests do not need a Native payload. Distributions are validated below.
    if (exported.isPresent) {
        val project = file(exported.get())
        val stagedAdapters = project.resolve("creator-engine/jsb-adapter")
        from(project.resolve("build/android/data")) {
            exclude("assets/billiards/**", "assets/core-smoke/**")
            if (stagedAdapters.isDirectory) {
                exclude("jsb-adapter/engine-adapter.js", "jsb-adapter/web-adapter.js")
            }
            into("hjgame-runtime")
        }
        from(stagedAdapters) { into("hjgame-runtime/jsb-adapter") }
    }
    into(layout.buildDirectory.dir("generated/launcher-assets"))
}
tasks.named("preBuild") { dependsOn(stageEngineJava, stageLauncher) }
val stageProbe = tasks.register<Sync>("stageRuntimeProbe") {
    val exported = providers.gradleProperty("hjGameCocosProject")
    if (exported.isPresent) from(file(exported.get()).resolve("build/android/data/assets/core-smoke")) { into("runtime-fixture") }
    into(layout.buildDirectory.dir("generated/probe-assets"))
}
tasks.matching { it.name == "preDebugAndroidTestBuild" }.configureEach { dependsOn(stageProbe) }
tasks.matching { it.name == "assembleDebug" || it.name == "assembleRelease" }.configureEach {
    doFirst {
        check(providers.gradleProperty("hjGameCocosProject").isPresent) { "Export the same-source Launcher and pass hjGameCocosProject" }
        check(file(providers.gradleProperty("hjGameNativeLibs").orElse("../../build/dynamic-libs").get()).resolve("arm64-v8a/libhjgame_core.so").isFile) {
            "Build the matching Core Native library before assembling a distribution"
        }
    }
}

dependencies {
    androidTestImplementation(project(":billiards-capability"))
    androidTestImplementation(project(":gomoku-capability"))

    implementation(libs.okhttp)
    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    testImplementation(libs.mockwebserver)
    testImplementation(libs.okhttp.tls)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.core)
    androidTestImplementation(libs.androidx.test.junit)
}

// Android's kotlinOptions moduleName is a prefix; task-level value must be
// fixed as well so internal accessors do not become variant-specific ABI.
tasks.withType<org.jetbrains.kotlin.gradle.tasks.KotlinCompile>().configureEach {
    compilerOptions.moduleName.set("hjgame_core")
}

// Generated error sources are versioned. Builds verify; only hjgame errors generate writes them.
val checkErrorCatalog = tasks.register<Exec>("checkErrorCatalog") {
    workingDir(rootProject.projectDir.parentFile)
    commandLine("python3", "-c", "from scripts.hjgame.errors import check; check()")
}
tasks.named("preBuild") { dependsOn(checkErrorCatalog) }

// Test the delivered release AAR; this is a local code artifact, not a published SDK.
tasks.matching { it.name == "testDebugUnitTest" }.configureEach { dependsOn("bundleReleaseAar") }

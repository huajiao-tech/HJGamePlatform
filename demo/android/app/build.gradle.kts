import java.net.URI

plugins { id("com.android.application"); id("org.jetbrains.kotlin.android") }
val sdk = providers.gradleProperty("demoSdkDir").orNull?.let(::file)
    ?: error("Pass -PdemoSdkDir=<verified complete Android SDK release directory>")
val configuredOrigin = providers.gradleProperty("demoServiceOrigin")
    .orElse(providers.environmentVariable("DEMO_PUBLIC_ORIGIN")).orNull
    ?: error("Pass -PdemoServiceOrigin=<HTTPS origin> or set DEMO_PUBLIC_ORIGIN")
val origin = URI(configuredOrigin)
require(origin.scheme == "https" && origin.host != null && origin.rawPath.isEmpty() &&
    origin.rawUserInfo == null && origin.rawQuery == null && origin.rawFragment == null &&
    (origin.port == -1 || origin.port in 1..65535)) { "Demo service requires an HTTPS origin without a path" }
android {
    namespace = "dev.gameplatform.demo"
    compileSdk = 35
    buildToolsVersion = "35.0.0"
    defaultConfig { applicationId = "dev.gameplatform.demo"; minSdk = 29; targetSdk = 35; versionCode = 1; versionName = "1.0.0"; ndk { abiFilters += "arm64-v8a" } }
    defaultConfig.buildConfigField("String", "DEMO_SERVICE_ORIGIN", "\"$origin\"")
    buildFeatures { buildConfig = true }
    sourceSets.getByName("main").java.srcDir("src/currentSdk/kotlin")
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
}
dependencies {
    listOf("cocos-core", "billiards-capability", "gomoku-capability", "platform-client").forEach { implementation(files(sdk.resolve("$it-release.aar"))) }
    implementation("com.squareup.okhttp3:okhttp:4.11.0")
    testImplementation("junit:junit:4.13.2")
}
val verifySdk = tasks.register("verifyDemoSdk") {
    doLast {
        exec { commandLine("python3", file("../../scripts/verify-sdk.py"), "--directory", sdk, "--origin", origin) }
    }
}
tasks.named("preBuild") { dependsOn(verifySdk) }

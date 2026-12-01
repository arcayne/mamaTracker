import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.serialization")
    id("com.google.devtools.ksp")
}
if (file("google-services.json").exists()) {
    apply(plugin = "com.google.gms.google-services")
}

// The address of your own backend's ingest function. It is not in the repository: set
// mamatracker.ingestUrl in android/local.properties (git-ignored), or pass -Pmamatracker.ingestUrl=...
val localProperties = Properties().apply {
    val f = rootProject.file("local.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
val ingestUrl: String = (
    (findProperty("mamatracker.ingestUrl") as String?)
        ?: localProperties.getProperty("mamatracker.ingestUrl")
        ?: ""
    ).trim()

// Unit tests run without it. An app built without it, or with the example value, would never
// upload, so that build fails here. The value goes into generated source as it is, so quotes,
// backslashes and spaces are refused too.
val ingestUrlProblem: String? = when {
    ingestUrl.isBlank() -> "is not set"
    !Regex("^https://[^\\s\"\\\\]+$").matches(ingestUrl) ->
        "must be one https:// address with no quotes, backslashes or spaces"
    "YOUR-PROJECT-REF" in ingestUrl -> "still holds the example value: put your own project reference in it"
    else -> null
}
gradle.taskGraph.whenReady {
    val appTask = Regex("^(assemble|bundle|package|install)(Debug|Release)$")
    val buildsAnApp = allTasks.any { t -> t.project == project && appTask.matches(t.name) }
    if (buildsAnApp && ingestUrlProblem != null) {
        throw GradleException(
            "mamatracker.ingestUrl $ingestUrlProblem. In android/local.properties it looks like this, " +
                "with your own project reference:\n" +
                "mamatracker.ingestUrl=https://YOUR-PROJECT-REF.supabase.co/functions/v1/ingest",
        )
    }
}

android {
    namespace = "dev.mamatracker.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "dev.mamatracker.app"
        minSdk = 31
        targetSdk = 35
        versionCode = 3
        versionName = "1.1.0"
        buildConfigField("String", "INGEST_URL", "\"${if (ingestUrlProblem == null) ingestUrl else ""}\"")
    }
    buildFeatures {
        buildConfig = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    testOptions {
        unitTests.isIncludeAndroidResources = true
        // Print each test, so a step's "N tests passed" can be checked in the output.
        unitTests.all { it.testLogging { events("passed", "skipped", "failed") } }
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("com.google.android.gms:play-services-location:21.3.0")
    implementation(platform("com.google.firebase:firebase-bom:33.7.0"))
    implementation("com.google.firebase:firebase-messaging")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-play-services:1.9.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
    implementation("androidx.room:room-runtime:2.6.1")
    implementation("androidx.room:room-ktx:2.6.1")
    ksp("androidx.room:room-compiler:2.6.1")
    implementation("androidx.work:work-runtime-ktx:2.10.0")
    constraints {
        // Play services ask for Fragment 1.1.0. The permission request in SetupActivity uses the
        // Activity Result API, which needs Fragment 1.3.0 or later beside it: an older
        // FragmentActivity mishandles the request codes that API uses.
        implementation("androidx.fragment:fragment:1.8.5")
    }

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.9.0")
    testImplementation("org.robolectric:robolectric:4.14.1")
    testImplementation("androidx.test:core-ktx:1.6.1")
    testImplementation("androidx.test.ext:junit:1.2.1")
    testImplementation("androidx.work:work-testing:2.10.0")
}

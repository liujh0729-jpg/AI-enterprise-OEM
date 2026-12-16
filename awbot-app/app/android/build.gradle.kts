allprojects {
    repositories {
        if (System.getenv("DSH_MAVEN_MIRRORS") != "0") {
            maven { url = uri("https://maven.aliyun.com/repository/google") }
            maven { url = uri("https://maven.aliyun.com/repository/central") }
        }
        google()
        mavenCentral()
        // libadb-android (不打扰模式 self-ADB path) is published on JitPack only.
        maven { url = uri("https://jitpack.io") }
    }
}

val newBuildDir: Directory =
    rootProject.layout.buildDirectory
        .dir("../../build")
        .get()
rootProject.layout.buildDirectory.value(newBuildDir)

subprojects {
    val newSubprojectBuildDir: Directory = newBuildDir.dir(project.name)
    project.layout.buildDirectory.value(newSubprojectBuildDir)
}
subprojects {
    project.evaluationDependsOn(":app")
}
// camera_android_camerax (AI 视频指导) compiles against CameraX's API jar, which
// annotates a field with @NonNull from this library's class: the plugin module's
// own javac step fails without it on its compile classpath.
subprojects {
    if (name == "camera_android_camerax") {
        project.plugins.withId("com.android.library") {
            project.dependencies.add("implementation", "androidx.concurrent:concurrent-futures:1.1.0")
        }
    }
}

tasks.register<Delete>("clean") {
    delete(rootProject.layout.buildDirectory)
}

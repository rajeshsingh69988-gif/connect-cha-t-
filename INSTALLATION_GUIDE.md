# Connect Chat — Android Installation & APK Build Guide

**Target Toolchain:** Node.js 18+, JDK 17, Android SDK 34 (Gradle 8.2.1 / AGP 8.2.1)

## Option 1: Install Directly on Your Android Phone (Instant PWA)
1. Open Connect Chat in **Google Chrome** on your Android phone.
2. Go to **APK Build → Install App on Phone** (or tap Chrome's menu `⋮ → Install app`).
3. Tap **Install**. Connect Chat installs onto your home screen and runs full-screen with offline caching.

## Option 2: Compile & Install Real APK via Android Studio / CLI
Prerequisites on your PC: **Node.js 18+**, **JDK 17**, and **Android SDK 34** (`compileSdk 34`, `targetSdk 34`).

1. Download the **Project ZIP** from **APK Build → Download Project ZIP**.
2. Extract the ZIP archive on your Windows, macOS, or Linux computer.
3. Open **Android Studio** → **Open** → select the `android/` folder inside the extracted project.
4. Wait for Gradle 8.2.1 sync to finish (using **JDK 17** and **Android SDK 34**).
5. Connect your Android phone via USB (with **USB Debugging** enabled) or build the APK:
   - Android Studio menu: **Build → Build Bundle(s) / APK(s) → Build APK(s)**
   - Or run in terminal inside `android/`:
     - Windows: `gradlew.bat assembleDebug`
     - macOS/Linux: `./gradlew assembleDebug`
6. The installable APK is generated at:
   `android/app/build/outputs/apk/debug/app-debug.apk`
7. Transfer `app-debug.apk` to your Android phone (or run `adb install android/app/build/outputs/apk/debug/app-debug.apk`) and tap **Install**.

## Option 3: Automated Cloud APK Build (GitHub Actions)
1. Push the extracted project to a GitHub repository.
2. Open the **Actions** tab and run **Build Connect Chat Android APK** (pre-configured for **Node.js 18**, **JDK 17**, and **Android SDK 34**).
3. Download the compiled `connect-chat-debug-apk` artifact onto your Android phone.

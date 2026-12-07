import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import dotenv from 'dotenv';
import express from 'express';
import JSZip from 'jszip';
import { createServer as createViteServer } from 'vite';

dotenv.config();

const execFileAsync = promisify(execFile);
const ROOT_DIR = process.cwd();
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const ANDROID_DIR = path.join(ROOT_DIR, 'android');
const ANDROID_ASSETS_PUBLIC = path.join(ANDROID_DIR, 'app', 'src', 'main', 'assets', 'public');
const APK_OUTPUT_PATH = path.join(ANDROID_DIR, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');

async function commandExists(cmd: string): Promise<boolean> {
  try {
    await execFileAsync('which', [cmd], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

function getAndroidEnvironment() {
  const sdkPath = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || '';
  const hasSdkDir = Boolean(sdkPath && fs.existsSync(sdkPath));
  const hasGradleWrapper = fs.existsSync(path.join(ANDROID_DIR, 'gradlew'));
  const hasApkBuilt = fs.existsSync(APK_OUTPUT_PATH);
  const hasCapacitorConfig = fs.existsSync(path.join(ROOT_DIR, 'capacitor.config.ts'));
  const hasManifest = fs.existsSync(path.join(ANDROID_DIR, 'app', 'src', 'main', 'AndroidManifest.xml'));
  return {
    sdkPath: hasSdkDir ? sdkPath : null,
    hasSdkDir,
    hasGradleWrapper,
    hasApkBuilt,
    hasCapacitorConfig,
    hasManifest,
  };
}

function syncDistToAndroidAssets(): number {
  if (!fs.existsSync(DIST_DIR)) {
    throw new Error('Production web bundle (dist/) does not exist yet.');
  }
  fs.rmSync(ANDROID_ASSETS_PUBLIC, { recursive: true, force: true });
  fs.mkdirSync(ANDROID_ASSETS_PUBLIC, { recursive: true });
  fs.cpSync(DIST_DIR, ANDROID_ASSETS_PUBLIC, { recursive: true, force: true });

  let count = 0;
  const countFiles = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) countFiles(path.join(dir, entry.name));
      else count += 1;
    }
  };
  countFiles(ANDROID_ASSETS_PUBLIC);
  return count;
}

function addDirectoryToZip(zip: JSZip, absDir: string, zipRelPrefix: string, excludeDirs: Set<string>) {
  if (!fs.existsSync(absDir)) return;
  const entries = fs.readdirSync(absDir, { withFileTypes: true });
  for (const entry of entries) {
    if (excludeDirs.has(entry.name)) continue;
    const absPath = path.join(absDir, entry.name);
    const zipPath = zipRelPrefix ? `${zipRelPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      addDirectoryToZip(zip, absPath, zipPath, excludeDirs);
    } else if (entry.isFile()) {
      const content = fs.readFileSync(absPath);
      const isExecutable = entry.name === 'gradlew';
      zip.file(zipPath, content, isExecutable ? { unixPermissions: '755' } : undefined);
    }
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // Inspect build environment for Android APK compilation
  app.get('/api/android/environment', async (_req, res) => {
    const [hasJava, hasGradle, hasAdb] = await Promise.all([
      commandExists('java'),
      commandExists('gradle'),
      commandExists('adb'),
    ]);
    const envDetails = getAndroidEnvironment();
    const canCompileApk = hasJava && envDetails.hasSdkDir && envDetails.hasGradleWrapper;
    res.json({
      nodeVersion: process.version,
      hasJava,
      hasGradle,
      hasAdb,
      ...envDetails,
      canCompileApk,
      projectReady: envDetails.hasCapacitorConfig && envDetails.hasManifest && envDetails.hasGradleWrapper,
    });
  });

  // Build web assets -> sync Capacitor Android assets -> compile APK if Android SDK is installed
  app.post('/api/android/build', async (_req, res) => {
    const steps: Array<{ label: string; status: 'done' | 'error' | 'skipped'; detail: string }> = [];
    try {
      // 1. Run Vite production build
      const viteBin = path.join(ROOT_DIR, 'node_modules', '.bin', 'vite');
      await execFileAsync(viteBin, ['build'], { cwd: ROOT_DIR, timeout: 120000 });
      steps.push({
        label: 'Build React & TypeScript production bundle (dist/)',
        status: 'done',
        detail: 'Compiled optimized web assets and PWA service worker into dist/.',
      });

      // 2. Sync dist/ into Android Capacitor assets
      const syncedFiles = syncDistToAndroidAssets();
      steps.push({
        label: 'Sync Capacitor web assets into Android project',
        status: 'done',
        detail: `Synced ${syncedFiles} bundled files into android/app/src/main/assets/public/.`,
      });

      // 3. Check if JDK + Android SDK exist for native Gradle APK compilation
      const hasJava = await commandExists('java');
      const envDetails = getAndroidEnvironment();

      if (hasJava && envDetails.hasSdkDir && envDetails.hasGradleWrapper) {
        const gradlewPath = path.join(ANDROID_DIR, 'gradlew');
        fs.chmodSync(gradlewPath, 0o755);
        await execFileAsync(gradlewPath, ['assembleDebug', '--no-daemon'], {
          cwd: ANDROID_DIR,
          timeout: 300000,
        });

        if (fs.existsSync(APK_OUTPUT_PATH)) {
          const stat = fs.statSync(APK_OUTPUT_PATH);
          steps.push({
            label: 'Compile signed debug APK via Gradle',
            status: 'done',
            detail: `Built app-debug.apk (${(stat.size / (1024 * 1024)).toFixed(2)} MB).`,
          });
          res.json({
            ok: true,
            apkCompiled: true,
            zipReady: true,
            apkSizeBytes: stat.size,
            downloadApkUrl: '/api/android/download-apk',
            downloadZipUrl: '/api/android/download-zip',
            steps,
            message: 'Connect Chat Android APK compiled successfully and is ready to download.',
          });
          return;
        }
      }

      steps.push({
        label: 'Native Gradle APK compilation (requires JDK + Android SDK)',
        status: 'skipped',
        detail:
          'This cloud runtime does not include JDK or Android SDK. Your complete Android Studio + Capacitor Gradle project ZIP has been prepared for local Gradle or GitHub Actions APK compilation.',
      });

      res.json({
        ok: true,
        apkCompiled: false,
        zipReady: true,
        downloadZipUrl: '/api/android/download-zip',
        steps,
        message:
          'Web bundle and Capacitor Android assets built cleanly. Download the Android Studio Project ZIP to compile app-debug.apk with Gradle, or install immediately on your Android phone via Install App.',
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Build process failed';
      steps.push({
        label: 'Build failed',
        status: 'error',
        detail: msg,
      });
      res.status(500).json({
        ok: false,
        apkCompiled: false,
        zipReady: fs.existsSync(ANDROID_DIR),
        steps,
        message: msg,
      });
    }
  });

  // Download real compiled APK (only when compiled by Gradle on a machine with Android SDK)
  app.get('/api/android/download-apk', (_req, res) => {
    if (!fs.existsSync(APK_OUTPUT_PATH)) {
      res.status(404).json({
        error: 'APK not compiled in this cloud environment because Android SDK / JDK is not installed.',
        downloadZipUrl: '/api/android/download-zip',
      });
      return;
    }
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', 'attachment; filename="connect-chat-debug.apk"');
    res.setHeader('Cache-Control', 'no-store');
    fs.createReadStream(APK_OUTPUT_PATH).pipe(res);
  });

  // Export complete Android Studio + Capacitor + React TypeScript Project ZIP
  app.get('/api/android/download-zip', async (_req, res) => {
    try {
      if (fs.existsSync(DIST_DIR)) {
        try {
          syncDistToAndroidAssets();
        } catch {
          // continue even if dist sync was already performed
        }
      }

      const zip = new JSZip();
      const rootFiles = [
        'package.json',
        'index.html',
        'capacitor.config.ts',
        'tsconfig.json',
        'vite.config.ts',
        'metadata.json',
        'server.ts',
        'firebase-blueprint.json',
        'firebase-applet-config.json',
        'firestore.rules',
        'INSTALLATION_GUIDE.md',
        '.env.example',
      ];

      for (const fileName of rootFiles) {
        const fullPath = path.join(ROOT_DIR, fileName);
        if (fs.existsSync(fullPath)) {
          zip.file(fileName, fs.readFileSync(fullPath));
        }
      }

      const exclude = new Set(['node_modules', '.git', '.gradle', 'build']);
      addDirectoryToZip(zip, path.join(ROOT_DIR, 'src'), 'src', exclude);
      addDirectoryToZip(zip, path.join(ROOT_DIR, 'public'), 'public', exclude);
      addDirectoryToZip(zip, path.join(ROOT_DIR, 'dist'), 'dist', exclude);
      addDirectoryToZip(zip, ANDROID_DIR, 'android', new Set(['.gradle', 'build']));
      addDirectoryToZip(zip, path.join(ROOT_DIR, '.github'), '.github', exclude);

      const buffer = await zip.generateAsync({
        type: 'nodebuffer',
        compression: 'DEFLATE',
        compressionOptions: { level: 6 },
      });

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="connect-chat-android-studio-project.zip"');
      res.setHeader('Content-Length', String(buffer.length));
      res.setHeader('Cache-Control', 'no-store');
      res.send(buffer);
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Failed to generate project ZIP archive.',
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(DIST_DIR));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(DIST_DIR, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`Connect Chat server running on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

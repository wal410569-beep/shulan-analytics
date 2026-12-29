import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const kitDir = path.resolve(__dirname, '..');

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function validateUrl(raw) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid appUrl: ${raw}`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`appUrl must use https:// or http:// (got ${parsed.protocol})`);
  }
  return parsed;
}

const args = process.argv.slice(2);
const mode = args[0] || 'sync-config';
let customUrl = '';
for (let i = 1; i < args.length; i += 1) {
  if (args[i] === '--url' && args[i + 1]) {
    customUrl = args[i + 1].trim().replace(/\/+$/, '');
    i += 1;
  }
}

const appConfigPath = path.join(kitDir, 'app-config.json');
const capConfigPath = path.join(kitDir, 'capacitor.config.json');
const appConfig = readJson(appConfigPath);

if (customUrl) {
  validateUrl(customUrl);
  appConfig.appUrl = customUrl;
  writeJson(appConfigPath, appConfig);
}

const parsedUrl = validateUrl(appConfig.appUrl);
const isHttpCleartext = parsedUrl.protocol === 'http:';

const capConfig = readJson(capConfigPath);
capConfig.appId = appConfig.appId || 'com.shulan.analytics';
capConfig.appName = appConfig.appName || '数澜分析';
capConfig.webDir = 'www';
capConfig.server = {
  ...(capConfig.server || {}),
  url: appConfig.appUrl,
  cleartext: isHttpCleartext,
  errorPath: 'offline.html',
  allowNavigation: Array.from(
    new Set([
      parsedUrl.host,
      '*.run.app',
      'accounts.google.com',
      '*.firebaseapp.com',
      '*.googleapis.com',
    ]),
  ),
};
capConfig.android = {
  ...(capConfig.android || {}),
  allowMixedContent: false,
  captureInput: true,
  webContentsDebuggingEnabled: false,
};
writeJson(capConfigPath, capConfig);
console.log(`[prepare-android] capacitor.config.json 已同步 -> ${appConfig.appUrl}`);

if (mode === 'patch-native') {
  const androidDir = path.join(kitDir, 'android');
  if (!fs.existsSync(androidDir)) {
    throw new Error('未找到 android/ 原生工程目录，请先执行 npx cap add android');
  }

  // 1. Patch app/build.gradle versionCode, versionName, and optional release signing block
  const appGradlePath = path.join(androidDir, 'app', 'build.gradle');
  if (fs.existsSync(appGradlePath)) {
    let gradleText = fs.readFileSync(appGradlePath, 'utf8');
    const verCode = Number(appConfig.versionCode || 1);
    const verName = String(appConfig.version || '1.0.0');

    gradleText = gradleText
      .replace(/versionCode\s+\d+/, `versionCode ${verCode}`)
      .replace(/versionName\s+"[^"]*"/, `versionName "${verName}"`);

    const SIGNING_MARKER = '// SHULAN_RELEASE_SIGNING_CONFIG';
    if (!gradleText.includes(SIGNING_MARKER)) {
      const signingSnippet = `
    ${SIGNING_MARKER}
    signingConfigs {
        release {
            def ksPropsFile = file("${'${projectDir}'}/../../keystore.properties")
            if (ksPropsFile.exists()) {
                def props = new Properties()
                ksPropsFile.withInputStream { props.load(it) }
                def rawStore = (props['storeFile'] ?: 'release.keystore').toString().trim()
                def resolvedStore = new File(rawStore)
                if (!resolvedStore.isAbsolute()) {
                    def inKit = new File(ksPropsFile.parentFile, rawStore)
                    def stripped = rawStore.startsWith('../') ? new File(ksPropsFile.parentFile, rawStore.substring(3)) : inKit
                    resolvedStore = inKit.exists() ? inKit : stripped
                }
                storeFile resolvedStore
                storePassword props['storePassword']
                keyAlias props['keyAlias']
                keyPassword props['keyPassword']
            }
        }
    }
`;
      gradleText = gradleText.replace(/buildTypes\s*\{/, `${signingSnippet}\n    buildTypes {`);
      gradleText = gradleText.replace(
        /buildTypes\s*\{[\s\S]*?release\s*\{/,
        (match) => {
          if (match.includes('signingConfig')) return match;
          return `${match}\n            def ksCheck = file("\${projectDir}/../../keystore.properties")\n            if (ksCheck.exists()) {\n                signingConfig signingConfigs.release\n            }`;
        },
      );
    }

    fs.writeFileSync(appGradlePath, gradleText, 'utf8');
    console.log(`[prepare-android] 已注入版本号 (${verName} / ${verCode}) 与条件 Release 签名块`);
  }

  // 2. Patch AndroidManifest.xml allowBackup & usesCleartextTraffic if http://
  const manifestPath = path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
  if (fs.existsSync(manifestPath)) {
    let manifest = fs.readFileSync(manifestPath, 'utf8');
    if (manifest.includes('android:allowBackup="true"')) {
      manifest = manifest.replace('android:allowBackup="true"', 'android:allowBackup="false"');
    }
    if (isHttpCleartext && !manifest.includes('android:usesCleartextTraffic')) {
      manifest = manifest.replace(
        '<application',
        '<application\n        android:usesCleartextTraffic="true"',
      );
    }
    fs.writeFileSync(manifestPath, manifest, 'utf8');
  }

  // 3. Copy kit icon.png to mipmap launcher icons when available
  const sourceIcon = path.join(kitDir, 'icon.png');
  if (fs.existsSync(sourceIcon)) {
    const resDir = path.join(androidDir, 'app', 'src', 'main', 'res');
    const densities = ['mipmap-mdpi', 'mipmap-hdpi', 'mipmap-xhdpi', 'mipmap-xxhdpi', 'mipmap-xxxhdpi'];
    let replacedCount = 0;
    for (const d of densities) {
      const targetDir = path.join(resDir, d);
      if (!fs.existsSync(targetDir)) continue;
      for (const fileName of ['ic_launcher.png', 'ic_launcher_round.png', 'ic_launcher_foreground.png']) {
        const dest = path.join(targetDir, fileName);
        if (fs.existsSync(dest)) {
          fs.copyFileSync(sourceIcon, dest);
          replacedCount += 1;
        }
      }
    }
    console.log(`[prepare-android] 已替换 ${replacedCount} 个安卓应用图标资源`);
  }
}

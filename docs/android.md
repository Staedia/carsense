# CarSense for Android

The Android app is the same CarSense web app inside a native Android shell ([Capacitor](https://capacitorjs.com)), plus a small native plugin that talks to the dongle. Everything else (codes, Car status, health check, trips) is the same code as the website.

**What the app adds over the website**
- **Classic Bluetooth dongles** (most cheap ELM327s), not just Bluetooth LE.
- **Wi-Fi dongles** (join the dongle's Wi-Fi, then connect).
- No Chrome or Bluefy needed, and saving files (trip CSV, module list, capability report) goes through Android's share sheet.

**Not yet:** trips still only log while the app is open on screen (background logging is planned).

## Install it on your phone

1. Open the repository's **Actions** tab, then the latest **Android app** run on `main`.
2. Under **Artifacts**, download **CarSense-android** (you need to be signed in to GitHub). Unzip it to get `CarSense-<version>.apk`.
3. Copy the APK to your phone (or download it there), tap it, and allow your browser or file manager to **install unknown apps** when Android asks.
4. Open CarSense, tap **Connect dongle** and allow **Nearby devices** (Bluetooth). Pick your dongle from the list.

Once a release is published (see below), anyone can download the APK from the repository's **Releases** page instead, without a GitHub account.

**Classic Bluetooth dongles** may need pairing first: pair it in Android's Bluetooth settings (the PIN is usually `1234` or `0000`), then search again in CarSense.
**Wi-Fi dongles:** join the dongle's Wi-Fi network in Android's Wi-Fi settings, then in CarSense open **Using a Wi-Fi dongle?** and tap **Connect over Wi-Fi** (most use `192.168.0.10`, port `35000`).

## Signing (one-time setup)

Android only installs an update if it's signed with the same key as the installed app. Without a key, GitHub builds a **debug** APK with a random key each time, so every update means uninstalling first (which deletes saved trips and settings). Set up a release key once:

1. Install a Java JDK (for example [Eclipse Temurin 21](https://adoptium.net)), which includes `keytool`.
2. In PowerShell, in a private folder (not inside the repository):

   ```powershell
   keytool -genkeypair -v -keystore carsense-release.jks -alias carsense -keyalg RSA -keysize 3072 -validity 10000
   ```

   Choose a strong password. Your name can be anything (it's visible inside the APK).
3. Copy the key file as text:

   ```powershell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("carsense-release.jks")) | Set-Clipboard
   ```

4. In GitHub: **Settings → Secrets and variables → Actions → New repository secret**, add:

   | Name | Value |
   |---|---|
   | `CARSENSE_KEYSTORE_BASE64` | paste from step 3 |
   | `CARSENSE_KEYSTORE_PASSWORD` | your password |
   | `CARSENSE_KEY_ALIAS` | `carsense` |
   | `CARSENSE_KEY_PASSWORD` | your password (the same one) |

5. **Back up `carsense-release.jks` and the password** somewhere safe (a password manager). If you lose them, you can't release updates to the same app; people would have to uninstall and reinstall. Never commit the key to the repository.

From then on, every build is a signed `CarSense-<version>.apk` that installs over the previous one.

## Publishing a release

1. Run `npm run release` (bumps the version; the Android version number follows it) and merge as usual.
2. On GitHub: **Releases → Draft a new release**, create a tag such as `v2026-12-02.2`, add notes and **Publish**.
3. The **Android app** workflow builds the signed APK and attaches it to the release. (It refuses to attach a debug build.)

## Build it yourself

Needs Node.js 22, Java 21 and the Android SDK (Android Studio installs it).

```bash
npm ci
npx cap sync android        # copies app/ into the Android project
cd android
./gradlew assembleDebug     # APK in android/app/build/outputs/apk/debug/
```

Or open the `android/` folder in Android Studio and press Run with your phone connected.

## How it fits together

```
app/ (web app, unchanged)            android/ (native shell)
  js/core/transport-native.js  ──►     ObdLinkPlugin.java   requestAccess, scan, connect, write, shareText
  (same send() as Web Bluetooth)         BleLink.java       Bluetooth LE (same services as the website)
                                         ClassicLink.java   classic Bluetooth serial (SPP)
                                         WifiLink.java      TCP over the dongle's Wi-Fi
```

- The web app talks to the plugin through the bridge the Android app injects (`window.Capacitor`), so the web app still loads no third-party code.
- The plugin only moves text; all OBD logic stays in `app/js/core/`, shared with the website and covered by the same tests (`tests/native.test.mjs` runs a full health check through a fake plugin).
- Permissions: Nearby devices (Bluetooth scan/connect, marked "never for location"), network state (Wi-Fi dongles) and internet (only for the optional AI). Android 11 and older also ask for location, because Android requires it for Bluetooth scanning there.
- Cloud backup is turned off, so your API key and trips never leave the phone that way.

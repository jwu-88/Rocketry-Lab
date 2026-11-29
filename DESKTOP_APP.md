# Rocketry Lab desktop app

The default app is now a desktop window. The React interface runs inside Electron so the OpenRocket 26.11 Java editor and existing flight tools can be packaged together. Rocketry Lab does not need a public website to launch.

## Run the desktop app

1. Install Node.js 22 or newer.
2. Copy `.env.example` to `.env` and add the Firebase settings and a Google Desktop OAuth client ID.
3. Run `npm install` once.
4. Run `npm run dev` to open Rocketry Lab as a desktop app.

## Build installable packages

- macOS: `npm run package:mac`
- Windows: `npm run package:windows`
- Linux: `npm run package:linux`

Packages are written to `release/`. They are unsigned; publishing them broadly will require platform signing and notarization. Build each platform on a matching operating system.

## Service connections

The app keeps account and file data in Firebase or its own local application profile. Google sign-in and Google Sheets use the system browser for authorization. Weather, map tiles, Firebase, Google Sheets, fonts, and the CheerpJ Java runtime still use internet access. OpenRocket 26.11 JARs ship with the app, but the Java runtime loader is still fetched from CheerpJ.

Browser-local Drive files do not automatically move into the desktop profile. Export or download those files from the existing browser profile before switching devices; the app's `.ork` and asset import controls can add them to the desktop Drive.

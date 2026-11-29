# Rocketry Lab

Rocketry Lab is a desktop app with the OpenRocket 26.11 editor, a project drive, and a weather-aware flight simulator.

## Run the app

1. Install Node.js 20 or newer.
2. Run `npm install`.
3. Copy `.env.example` to `.env` and add the Firebase web app settings.
4. Run `npm run dev` to open the desktop app.

## Build a macOS app

Run `npm run icons:build`, then `npm run package:mac`.

Firebase setup and security rules are documented in [FIREBASE_SETUP.md](FIREBASE_SETUP.md).

# Rocketry Lab

Rocketry Lab is a macOS desktop app for editing OpenRocket 26.11 designs, organizing project files, and simulating flights with launch-site weather.

## Start the app

1. Install Node.js 22 or newer.
2. Run `npm install`.
3. Copy `.env.example` to `.env` and add the Firebase app settings and Google Desktop OAuth client ID.
4. Run `npm run dev` to build and open the desktop app.

This project does not publish or launch a website. Electron displays the interface bundled with the app. The temporary localhost address used during Google sign-in only receives the sign-in response; it does not serve a site.

## Build an installable app

- macOS: `npm run package:mac`
- Windows: `npm run package:windows`
- Linux: `npm run package:linux`

Installers and archives are written to `release/`. See [desktop app setup](docs/desktop-app.md) and [Firebase setup](docs/firebase-setup.md).

## Project layout

- `src/renderer/` — app screens and styles
- `electron/` — desktop window, secure native APIs, and sign-in callback
- `src-java/` — Java flight-simulation bridge source
- `public/openrocket/` — OpenRocket 26.11 libraries and runtime files bundled with the app
- `public/` — app assets and sample rocket files
- `scripts/` — build and packaging helpers
- `build/icons/` — app icons
- `tests/` — regression checks
- `docs/` — setup and service notes
- `dist/` — generated app files; recreated by `npm run build`
- `release/` — generated installers and archives

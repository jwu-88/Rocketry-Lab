# Firebase account and imports

Firebase project `rocketry-lab` and its Rocketry Lab app are registered. The local `.env` contains public app configuration and is ignored by Git. Rocketry Lab now launches as a desktop app; it does not need Firebase Hosting or a public website.

Firebase Authentication has **Google** and **Email/Password** sign-in enabled. Passwordless email-link sign-in remains off. Firebase creates an account the first time someone signs in with Google.

1. The Google Cloud project has a **Desktop app** OAuth client named **Rocketry Lab Desktop**. Its public client ID is set in the local, Git-ignored `.env` file as `VITE_GOOGLE_DESKTOP_CLIENT_ID`. Never add a client secret to the app. Google sign-in opens the system browser and returns to a temporary loopback address.
2. Create Cloud Firestore in a region you choose, then publish `firestore.rules`. The rules limit each verified account to its own files.

On desktop, Google Sheets sign-in requests read-only spreadsheet access. Users paste a link to a sheet available to their signed-in Google account, select a tab, then import it as CSV. The access token stays in memory and is cleared when the import panel closes. Imports are capped at 500,000 cells and 10 MB. Enable the Google Sheets API in the `rocketry-lab` Cloud project.

Users can also upload `.csv` files directly into the local Drive. Use **Sync Drive** on the Account page to copy local files to that signed-in account.

Files up to 650 KB can use Firestore on the current Spark plan. Larger files need Firebase Storage, which requires the Blaze plan; Storage is intentionally left unconfigured so this app does not trigger billing changes.

Sign-in does not upload local files. Use **Save current rocket** or **Sync Drive** on the Account page when you want to save files to your account. Local browser Drive files remain in that browser profile; they are not automatically copied into the desktop app.

# Firebase account and imports

Firebase project `rocketry-lab` and its `Rocketry Lab Web` app are registered. The local `.env` contains the public web-app config and is ignored by Git.

Firebase Authentication has **Google** sign-in enabled with the project name set to **Rocketry Lab** and a project support email configured. Firebase creates the account the first time someone signs in with Google.

1. Enable **Authentication → Email/Password** if password sign-in is needed.
2. Keep the preview hostname (`127.0.0.1`) and add the eventual hosted hostname under Authentication's authorized domains.
3. Create Cloud Firestore in a region you choose, then publish `firestore.rules`. The rules limit each verified account to its own files.

The Google Sheets connection uses Google Picker and requests `drive.file`. Google defines this as full view, edit, create, and delete access only to files the user opens or shares with the app through Picker. Google still enforces the signed-in account's sharing role; editing requires that account to have editor access. The app offers an **Open in Sheets** link and can read a selected tab as CSV into the browser's local Drive. The access token stays in memory and is cleared when the import panel closes. Imports are capped at 500,000 cells and 10 MB. Google Drive API, Google Sheets API, and Google Picker API are enabled in the `rocketry-lab` Cloud project.

Users can also upload `.csv` files directly into the local Drive. Use **Sync Drive** on the Account page to copy local files to that signed-in account.

Files up to 650 KB can use Firestore on the current Spark plan. Larger files need Firebase Storage, which requires the Blaze plan; Storage is intentionally left unconfigured so this app does not trigger billing changes.

Sign-in does not upload local files. Use **Save current rocket** or **Sync Drive** on the Account page when you want to save files to your account.

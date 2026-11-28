# Rocketry Lab project instructions

- Always use Graphify for every project task: before source changes, run `graphify extract . --code-only --no-cluster` and `graphify cluster-only . --no-label`, then inspect the relevant nodes or report; refresh the graph after source changes.
- Always launch at least one focused subagent for every project task. For broad bug or security audits, use 2–4 agents on separate areas. Ask agents for evidence and scenarios; keep shared source edits with the primary agent unless an agent is explicitly assigned an isolated file.
- Validate every reported bug before changing code. Preserve OpenRocket 26.11 in-browser Java editing and the existing dark, compact dashboard.
- Keep `.env` and credentials out of Graphify inputs, logs, and responses. Treat generated `dist/` files as build output.
- Keep browser Drive data scoped to a UID-specific database, with a separate guest database. Never auto-assign records from the old unscoped `rocketry-lab-drive` database to an account.
- Bind every Google Sheets access token and in-flight import to the Firebase UID that authorized it; discard stale results after account changes.
- Reload the app when switching away from an authenticated UID so in-memory rocket designs and simulation results cannot cross account boundaries. Firebase account files must be owner-checked again after asynchronous reads.
- Firebase client rules must keep account files restricted to the verified owner. Do not claim that local browser files are encrypted; same-profile access remains trusted.
- Run `npm test` and the production build after source changes. Only report browser or runtime behavior that was actually observed.

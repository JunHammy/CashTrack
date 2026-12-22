# CashTrack

CashTrack is an offline-first, single-user personal expense and cash-flow tracker built as a Progressive Web App. Transactions are stored in the browser's IndexedDB database. Google Drive backup is optional and is for recovery, not multi-device synchronization.

## Features

- Record income, expenses, and transfers using integer minor-unit amounts.
- Customize expense categories and accounts; new profiles start with empty lists.
- Search and filter transaction history, review totals, and undo recent changes.
- Work offline after the app has loaded; install it from Safari on iPhone.
- Export and import versioned JSON snapshots, spreadsheets, and CSV.
- Optionally back up JSON snapshots to the user's Google Drive account.
- Optionally encrypt Drive snapshots with AES-GCM and a user-held recovery key.

## Data and privacy

There is no CashTrack application backend. Transactions are stored locally in IndexedDB and are sent to Google Drive only when Drive backup is configured. Google OAuth uses a small token-exchange proxy; it never receives ledger data. Refresh tokens are stored in browser localStorage and are not included in backups or exports. Local browser data and manual exports are not encrypted by the optional Drive encryption setting. The PIN is an app screen lock, not local database encryption. Passkey / Face ID screen locking is temporarily unavailable.

Drive backup is not a sync engine. If the Drive file changes elsewhere, CashTrack warns and preserves both versions rather than silently overwriting the remote copy. Avoid editing on multiple devices at the same time. Automatic backups run only while the app is open; they cannot run in the background after the PWA is closed. Browser storage can still be cleared or evicted, so verify a Drive backup and keep any encryption recovery key offline.

See [the deployment and iPhone guide](docs/DEPLOYMENT_AND_IOS_GUIDE.txt) for OAuth setup, backup/restore drills, and deployment instructions. Architecture and data format are documented in [the PRD](docs/PRD_AND_ARCHITECTURE.txt).

## Run locally

Requires Node.js 22 and npm.

```powershell
npm.cmd ci
npm.cmd run dev
```

For Google Drive OAuth and PIN-lock testing, use HTTPS or `localhost`. Configure a Google OAuth web client and authorized origins as described in the deployment guide.

## Verify before deploying

```powershell
npm.cmd run lint
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
```

The GitHub Pages deployment workflow is manual-only. It builds with the repository path by default; set the `VITE_BASE_PATH` repository variable to `/` for a custom domain. Other static hosts can use the `dist` output directory.

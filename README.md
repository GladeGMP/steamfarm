# SteamFarm Local

A Windows background app for Steam game idling, card farming, and randomized achievement unlocking across multiple accounts. No games need to be launched.

## Features

- Idle up to 32 games per account.
- Automatically farm available trading cards.
- Schedule randomized unlocks for supported achievements.
- Configure each account separately.
- Store passwords and sessions locally with Windows encryption.
- Prompt for Steam Guard when needed.
- Pause when the account is playing elsewhere.

## Setup

Requires Windows, Node.js 22.12 or newer, and pnpm.

```powershell
pnpm install --frozen-lockfile --ignore-scripts
```

Open `configure.cmd`, add your accounts and game AppIDs, then choose **L** to sign in and **Q** to finish.

Achievement unlocking is enabled by default. Disable it in the account editor if you only want idling or cards.

## Usage

- `start.vbs` — start in the background.
- `status.cmd` — check account status and achievement countdowns.
- `stop.cmd` — stop the app.
- `configure.cmd` — change settings while the app is stopped.

Restart after changing settings. Closing the status window does not stop the app.

## Achievements

Default interval: 30–120 minutes, with up to 10 attempts per account per UTC day. Unsupported achievements are skipped. See [ACHIEVEMENTS.md](ACHIEVEMENTS.md) for details.

## Local data

Settings: `accounts.json`. Encrypted credentials: `.sessions/`. Logs and scheduling data: `.runtime/`. These are excluded from Git; keep them private.

Steam controls card drops and credited playtime.

## Made with AI

This project was made with AI. Anyone is free to use, modify, improve, and share it under the [MIT License](LICENSE).

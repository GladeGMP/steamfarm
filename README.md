# SteamFarm Local

A Windows background application for Steam trading-card farming, simultaneous game idling, and configurable headless achievement scheduling across multiple accounts. It reports selected games as played through Steam's client protocol; it does not launch games or control in-game characters.

## Features

- Independent account configuration and background connections.
- Fixed game idling with a combined limit of 32 games per account.
- Automatic card-game discovery from authenticated Steam badge pages.
- Randomized achievement attempts for supported achievements in active fixed idle games.
- Separate interactive configuration and hidden background launcher.
- Local password and session storage encrypted with Windows DPAPI.
- Temporary Steam Guard prompts when required.
- Pause/resume when Steam reports another active play session.
- Status snapshots with achievement countdowns in minutes or hours.

## Requirements and setup

Windows with an interactive desktop, Node.js 22.12 or newer, and pnpm. Runtime dependencies are pinned to `steam-user` 5.3.0 and `parse5` 8.1.1. Use pnpm to apply the dependency overrides and lockfile. No native compilation or ASF installation is required.

From the project directory:

```powershell
pnpm install --frozen-lockfile --ignore-scripts
node src/configure.js
```

Alternatively, run `configure.cmd` after installing dependencies. Add accounts, enter Steam login names, configure game AppIDs, then choose **L** to sign in and save credentials. Finish with **Q**. `accounts.example.json` contains placeholders, not real accounts.

Achievement scheduling defaults to enabled. Review or disable it in the account editor before starting if you want idling or card farming only.

## Running

| File | Purpose |
| --- | --- |
| `configure.cmd` | Edit accounts and settings; sign in and save credentials |
| `start.vbs` | Start without a console window after configuration |
| `start.cmd` | Start through a command window |
| `status.cmd` | Display a snapshot of account and worker status |
| `stop.cmd` | Stop the worker and disconnect accounts |

Command-line equivalents:

```powershell
node src/launch.js start
node src/launch.js status
node src/launch.js stop
```

Stop the worker before changing configuration, then restart it. Closing configuration or status windows does not stop the worker. Reopen status to refresh countdowns. The application does not install automatic Windows startup or prevent sleep.

## Configuration

Settings are stored locally in `accounts.json`.

- `name`: a unique local account label.
- `accountName`: the Steam login name, not the public profile name.
- `enabled`: whether the account connects.
- `idleAppIds`: numeric game AppIDs to keep active; enter comma-separated numbers in the configurator.
- `farmCards`: enable automatic card farming.
- `farmBatchSize`: number of automatic card games to select simultaneously.
- `excludeAppIds`: excluded games; these cannot overlap the fixed idle list.
- `invisible`: use Invisible Steam presence.
- `achievements`: enable/disable scheduling and set its interval and daily attempt cap.

Fixed idle games remain selected after card drops are exhausted. Enabling card farming reserves capacity for automatic games within the application's 32-game limit. Use games the account can play; the worker does not automatically acquire licenses.

Achievement defaults are a random 30–120 minute interval and at most 10 automatic write attempts per account per UTC day. These are attempts, not guaranteed unlocks. Only supported client-writable, non-progress-dependent achievements are eligible. See [ACHIEVEMENTS.md](ACHIEVEMENTS.md) for failure handling.

## Local data and privacy

Passwords and refresh tokens are stored separately under `.sessions/`, encrypted with Windows DPAPI for the current Windows user. Steam Guard codes are not saved. DPAPI protects files at rest, not against other software running as that user.

Logs and scheduling journals are under `.runtime/`. Configuration, credentials, runtime data, backups, personal development notes, and machine-specific shortcuts are excluded from Git. Do not upload these files or paste their contents into issues. Account removal deletes local saved credentials but does not revoke sessions remotely.

The worker communicates with Steam and uses a local named pipe for status and control. It does not expose a web dashboard or TCP control server. Steam Guard prompts require an interactive Windows desktop.

## Checks and limitations

```powershell
pnpm test
node src/cli.js --config accounts.example.json --check
```

Tests cover configuration, badge parsing, simulated account behavior, achievement scheduling, status formatting, and Windows-specific storage/control behavior. They do not prove live compatibility with every game or account.

Steam determines card eligibility, drops, and credited playtime. Concurrent idling does not guarantee faster drops or credited time in every game. This project does not reproduce ASF's full feature set. Steam HTML and private protocol interfaces can change, and the code and dependencies are not independently audited.

Do not run competing workers for the same accounts. Some launch checks detect a sibling test installation, but they are not an atomic cross-process lock.

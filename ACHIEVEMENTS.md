# Headless achievement scheduling

Achievement scheduling operates independently for each enabled account and uses only that account's active fixed idle games. No desktop Steam client or game process is required. An empty fixed list produces no unlock attempts.

## Settings

Use the account editor in `configure.cmd` to change these defaults:

```json
"achievements": {
  "enabled": true,
  "minMinutes": 30,
  "maxMinutes": 120,
  "dailyLimit": 10
}
```

There is no unlock on startup. A random deadline is persisted and checked every ten seconds. At each due interval, up to three randomly ordered active fixed games are inspected; one supported locked achievement is selected at random. A cycle can make no changes if no suitable target is found. Status displays the remaining time in minutes or hours.

Only ordinary client-writable, non-progress-dependent achievements are eligible. Protected achievements and achievements requiring dependent stat edits are skipped. Unrelated stats and achievement bits are preserved. Scheduling does not change the AFK list or card-farming settings.

## Persistence and failures

The UTC daily cap counts automatic write attempts, not successful unlocks. `.runtime/achievements-<label>.json` stores the next deadline, attempt count, pending operation, and last verified unlock. Pending state is persisted before writing.

A timeout, rejected or unconfirmed write, damaged journal, or restart with a pending write halts automatic changes. Inspect the journal and read back the specific achievement before resolving pending state; do not delete journals to blindly retry.

Disconnect, other-session blocking, and shutdown cancel pending work. Every write fetches fresh stats first and verifies the result with another Steam read. A write already sent to Steam cannot be recalled by cancellation.

## Implementation and checks

The adapter reuses each `steam-user` connection and is pinned to version 5.3.0. It uses the installed package's message enums and protobuf schemas. Its private transport interface is version-sensitive.

The implementation uses a bounded binary-KeyValues parser. Truncated buffers, missing values inside returned stat entries, unsupported schema types, and invalid identities fail closed. Untouched achievement groups omitted from a successful full response start at zero.

```powershell
pnpm test
node src/cli.js --config accounts.example.json --check
```

Tests cover parser bounds, unsigned masks, preservation, restrictions, transport response handling, cancellation, read-back failure, scheduling, persisted uncertainty, daily limits, and configuration validation. Mocked tests do not establish live compatibility with every game. Account-specific development probes and live evidence are not distributed with this repository.

# Mountain

opensource discord economy bot with website and dashboard

## Development

1. Copy `.env.example` to `.env` and fill in the Discord and MariaDB values.
2. Run `bun install` and `bun run dev`.

The app creates the configured database, missing tables, columns, and indexes automatically on
its first database access. The configured MariaDB user therefore needs permission to create the
database. `database.sql` remains available for manual provisioning if your deployment uses a
restricted database user.

Set `REGISTER_COMMANDS=true` only when Discord slash commands need to be registered.

## Discord Activity

The same dashboard can run inside Discord as an Activity. In an Activity frame, Mountain uses the
official Embedded App SDK to request `identify` and `guilds`, exchanges the one-time code on the
server, authenticates the SDK session, and issues a secure partitioned web session. Normal browser
OAuth remains available outside Discord.

Complete the Developer Portal URL mapping and Activity toggle described in
[`docs/DISCORD_ACTIVITY_SETUP.md`](./docs/DISCORD_ACTIVITY_SETUP.md). Command synchronization
preserves Discord's Activity Entry Point command when bulk-reloading slash commands.

## Commands

- `/fluer balance|buy|info|pay` manages a server-scoped Fluer wallet.
- `/bet` manages Counter-based Betting Protocol games. The existing `/bets` dashboard shows the same
  games, and [the Fluer guide](./docs/FLUER_CBP.md) covers the commands and TOKUN escrow cutover.

- `/autopay list|create|cancel` (`/자동송금`, `/自動送金`) manages recurring transfers. A new
  transfer does not charge immediately; supported schedules are every N days, weekly, and monthly.
- `/subscription list|join|cancel` (`/구독`, `/サブスク`) manages existing-role subscriptions.
  Joining charges the full monthly price immediately and renewals run on the 1st at 12:00 KST.

- `/balance [user]` shows a balance. It is localized as `/잔액` and `/残高`.
- `/pay user:<user> amount:<amount>` transfers money. It is localized as `/송금` and `/送金`.
- `/ranking` shows the server balance ranking. It is localized as `/순위` and `/ランキング`.
- `/settings currency unit:<unit>` sets the server currency unit. It is localized as `/설정 통화`
  and `/設定 通貨`.
- `/settings voice-reward reward:<amount> daily-cap:<amount>` configures voice activity rewards.
  It is localized as `/설정 음성보상` and `/設定 ボイス報酬`.
- `/settings monthly-burn enabled:<bool> percentage:<percent> day:<day> hour:<hour> minute:<minute>`
  configures the monthly balance burn. It is localized as `/설정 월간소각` and `/設定 月次バーン`.
- `/dashboard` opens the web dashboard. It is localized as `/대시보드` and `/ダッシュボード`.
- `/bet` creates, joins, views, settles, or refunds server betting pools. It is localized as
  `/베팅` and `/ベット`.
- `/attendance` claims the server's daily reward or shows the streak ranking. It is localized as
  `/출석` and `/出席`.

Money values use two decimal places, so the minimum transferable amount is `0.01`.
Balances are isolated per Discord server.

Voice activity rewards are paid every five continuous eligible minutes. Solo channels pay 3x the
base reward, two-person channels 2x, three-person channels 1.5x, four-person channels 1.25x, and
larger channels 1x. Bots, deafened users, and message activity receive no reward. Administrators
can set the base reward and per-user daily cap from Discord or the web admin dashboard; setting
both to `0.00` disables the feature.

Monthly balance burn is enabled per server by default at 10% on the first day of each month at
12:00 KST. Administrators can change the percentage (0.01%-100%), day (1-28), and time or disable
it from `/settings monthly-burn` or the web admin dashboard. Each account is rounded down to the
nearest cent, recorded in the ledger, and processed at most once per Korean calendar month.

When voice rewards are enabled, the main web dashboard shows the exact five-minute reward for
solo, two-person, three-person, four-person, and larger channels together with the per-user daily
reward remaining after today's payments. Disabled rewards remain hidden.

## Betting dashboard

`/bets` provides a dedicated betting dashboard with one detail page per pool, fixed quick-bet
amounts, owner settlement/refund controls, and live participant updates over authenticated
WebSockets.

New pools offer A-team/B-team pari-mutuel betting. The detail page shows live team percentages,
estimated payout for every quick-bet amount, an event feed, and per-user participation, winnings,
returned amount, hit rate, and net profit. The winning team's users share the complete pot in
proportion to their stakes.

Production must be built with `bun run build` and started with `bun run start`. The custom
`server.ts` entry starts the Discord bot immediately, then serves SvelteKit and betting WebSocket
upgrades on the same port. Bot startup does not wait for the first website request.

## GitHub Actions deployment

`.github/workflows/deploy.yml` deploys after every push to `main`, and can also be run manually
from **Actions → Deploy to EC2 → Run workflow**. It uses two persistent tmux panes: a runtime pane
that runs the only Mountain/Discord-bot process, and an otherwise-idle build pane. The workflow
maintains two sibling Git worktrees, `<checkout>.slots/a` and `<checkout>.slots/b`. It updates and
builds only the inactive slot, so the running slot's files are never changed. Each slot preserves
its own `node_modules`; `bun install --frozen-lockfile` runs only when `bun.lock` changed. The
workflow then runs `bun run build` in the build pane. The runtime server remains online if any of
those steps fail.

After a successful build, the workflow sends SIGINT to the runtime pane, starts `bun run start`
from the prepared worktree, and waits for its health-check URL. A failed health check restarts the
previous release automatically. The short Discord gateway reconnection while the single bot process
is replaced is expected; do not run `bun run start` in the build pane.

Before the first deployment, create an idle second pane in the same tmux session, leave both panes
at a shell prompt, and add its exact target as `DEPLOY_BUILD_TMUX_TARGET` (for example,
`mountain:0.1`). Keep the running server pane as `DEPLOY_TMUX_TARGET` (for example,
`mountain:0.0`). The primary checkout must have the `origin` remote and its production `.env` file.
On the first deployment the workflow creates both persistent slots as needed and symlinks that
`.env` into them. Do not edit either slot manually; the inactive one is checked out at the exact pushed
commit before every build. The workflow no longer uses a `launch` shell alias. If Mountain is not
available at `http://127.0.0.1:3000/` from the EC2 host, add the correct URL as the optional
`DEPLOY_HEALTHCHECK_URL` secret.

`bun run build` uses Bun's small heap and defaults to one Rayon worker to fit the production
instance's memory. Set `RAYON_NUM_THREADS` to use more workers on a machine with more memory.

Create a GitHub `production` environment and add these environment secrets:

- `DEPLOY_HOST`: EC2 hostname or IP address.
- `DEPLOY_USER`: SSH user, such as `ubuntu`.
- `DEPLOY_PORT`: SSH port; leave unset to use `22`.
- `DEPLOY_TMUX_TARGET`: exact pane target such as `mountain:0.0`.
- `DEPLOY_BUILD_TMUX_TARGET`: idle build-pane target such as `mountain:0.1`.
- `DEPLOY_HEALTHCHECK_URL`: optional URL checked from EC2 after startup; defaults to
  `http://127.0.0.1:3000/`.
- `DEPLOY_SSH_KEY`: private key authorized by the EC2 user's `authorized_keys`.
- `DEPLOY_KNOWN_HOSTS`: pinned host-key line generated from a trusted machine with
  `ssh-keyscan -H <host>` (or `ssh-keyscan -p <port> -H <host>`) and verified against the EC2 host
  fingerprint.

The workflow deliberately fails instead of starting a second bot process if the existing Bun/Node
process remains active for 20 seconds after SIGINT. Keep `bun run start` attached to the foreground
runtime pane so tmux can report its state and subsequent deployments can stop it cleanly.

## Contributor reference

Read [`AGENTS.md`](./AGENTS.md) before making changes. Detailed economy, transaction ledger,
database migration, Discord registration, authorization, verification, and commit rules are in
[`docs/ECONOMY_DEVELOPMENT.md`](./docs/ECONOMY_DEVELOPMENT.md).

Public legal pages are available at `/terms` and `/privacy`. The shared site footer links to both
pages and the operator contact address. Keep the disclosed data categories, retention periods,
hosting location, and third-party integrations synchronized with implementation changes.

The web admin dashboard shows the selected guild's 50 most recent ledger transactions, including
the operation type, sender, recipient, amount, timestamp, and linked betting pool. This server-wide
history is available only after an authenticated manage-guild permission check.

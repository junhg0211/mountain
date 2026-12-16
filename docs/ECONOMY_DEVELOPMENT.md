# Mountain economy development guide

This document records the assumptions that must remain true as Mountain evolves.

## Architecture map

- `src/lib/server/db/accounts.ts`: balances, transfers, mint/burn, ranking, supply, and ledger reads.
- `src/lib/server/betting/`: CBP rounds, Fluer escrow, daily limits, and dashboard views.
- `src/lib/server/economy/fluer/`: Fluer wallets, purchases, transfers, and supply.
- `src/lib/server/db/attendance.ts`: Korean-date daily claims and atomic reward payments.
- `src/lib/server/db/voice-activity.ts`: bucketed voice rewards and per-user daily caps.
- `src/lib/server/db/monthly-burn.ts`: idempotent scheduled percentage burns and ledger writes.
- `src/lib/server/economy/money.ts`: canonical money parsing and integer-cent conversion.
- `src/lib/server/db/guild-settings.ts`: per-server unit, visibility, and notification settings.
- `src/lib/server/bot/commands/`: Discord slash command definitions and handlers.
- `src/lib/server/bot/notifications.ts`: best-effort Discord transaction notifications.
- `src/routes/+page.server.ts`: authenticated user dashboard data and web transfers.
- `src/routes/admin/+page.server.ts`: manage-guild settings, mint, and burn actions.
- `database.sql`: manual database provisioning reference.
- `src/lib/server/db.ts`: runtime schema bootstrap and repair statements.

## Server-scoped economy

Accounts are identified by `(guild_id, user_id)`, not by a Discord user alone. The same user may
have unrelated balances in different servers. Never query or mutate an account using only
`user_id`. The selected web dashboard guild must also be verified against the authenticated
user's stored guild memberships.

Guild settings are similarly scoped by `guild_id`. The current settings are the currency unit,
public balance lookup, public ranking, reward configuration, monthly burn schedule, and the
transaction notification channel.

## Money rules

- Database type: `DECIMAL(15, 2)`.
- Minimum positive unit: `0.01`.
- Accepted input: a non-negative decimal string with no more than two fractional digits.
- External input must go through `parseMoney`.
- Arithmetic must use `moneyToCents`, `centsToMoney`, and `bigint`.
- Do not convert monetary values to JavaScript `number` for calculations.

Formatting a database value for display is acceptable, but calculations and comparisons must
remain exact.

## Ledger rules

The `transactions` table is the source of TOKUN transaction history. Every successful TOKUN balance mutation
must insert exactly one row in the same database transaction as its balance update.

| Operation       | `sender_id`  | `recipient_id` | `transaction_type`   |
| --------------- | ------------ | -------------- | -------------------- |
| Transfer        | sender       | recipient      | `transfer`           |
| Mint            | `NULL`       | credited user  | `mint`               |
| Burn            | debited user | `NULL`         | `burn`               |
| Bet stake       | participant  | `NULL`         | `bet_stake`          |
| Bet payout      | `NULL`       | winner         | `bet_payout`         |
| Bet refund      | `NULL`       | participant    | `bet_refund`         |
| Table funding   | owner        | `NULL`         | `bet_fund`           |
| House fallback  | owner        | `NULL`         | `bet_house_cover`    |
| House return    | `NULL`       | owner          | `bet_house_refund`   |
| Weighted settle | losing user  | winning user   | `bet_weighted`       |
| Attendance      | `NULL`       | rewarded user  | `attendance`         |
| Voice activity  | `NULL`       | rewarded user  | `voice_activity`     |
| Daily memory    | `NULL`       | contributor    | `daily_memory`       |
| Monthly burn    | debited user | `NULL`         | `monthly_burn`       |
| Role renewal    | subscriber   | `NULL`         | `role_subscription`  |
| Scheduled pay   | sender       | recipient      | `scheduled_transfer` |
| Item use        | `NULL`       | rewarded user  | `item_use`           |

The TOKUN betting types above are retained for historical records and the cutover refunds.
New CBP games record their Fluer debits and credits in `fluer_transactions`.

## Item inventory

Item definitions are guild-scoped rows in `items`; `item_key` is stable code identity and is unique
inside a guild. Display fields are kept separate from behavior fields, while type-specific effect
configuration is stored as validated JSON. Existing definitions should be disabled with `active`
instead of deleted after users have acquired them. Item names and descriptions are required, and
`icon_emoji` accepts one Unicode emoji grapheme for consistent dashboard rendering.

`inventories` stores one positive, stackable quantity per `(guild_id, user_id, item_id)`. The
composite item foreign key prevents an inventory row from referencing another guild's definition.
Every quantity change locks the item and inventory rows, verifies the stack and available quantity,
and writes exactly one `item_movements` row in the same transaction. A zero result removes the
inventory row; movement history remains append-only. Money charged or rewarded by a future item
operation must additionally follow the balance ledger rules above in that same transaction.
Guild shop prices are optional fields on each guild-scoped definition. Purchases and sales lock
the active item, member account, and member inventory together. A purchase writes an
`item_purchase` debit ledger row and positive `purchase` movement; a sale writes an `item_sale`
credit ledger row and negative `sale` movement, with the movement referencing the money ledger ID.
Administrator grants must re-check manage-guild permission and live Discord membership, reject
bots and inactive items, and record the acting administrator as the movement reference.
Administrator revokes follow the same checks, may target inactive items, must never exceed the
member's locked inventory quantity, and record the acting administrator as an `admin_revoke`
reference. User-facing item history is always restricted to the authenticated user and guild.
User discards also re-check live membership, decrement exactly one owned item under the same row
locks, and record a negative `discard` movement; inactive items may still be discarded.

Currency items are consumed through a single transaction that locks the item, inventory, and
account; inserts a pending `item_uses` snapshot; decrements inventory with a `use` movement; credits
the account with an `item_use` money ledger row; and marks the use completed. Clients submit only
the item ID—effect type and reward amount must always be reloaded and validated from the server-side
item definition.
Definition edits must stay guild-scoped and preserve the stable `item_key`, current inventory rows,
and movement history. Changing an effect only affects future uses because each completed use keeps
its own effect snapshot. Deactivating an item blocks grants and uses without preventing owners from
viewing or discarding it.

## Automatic payments and role subscriptions

`scheduled_transfers` stores only same-guild transfers. Creation does not debit the sender. The
scheduler executes at the displayed KST time, locks both accounts, and writes the balance movement
and `scheduled_transfer` ledger row in one transaction. A unique `automatic_payment_runs` key makes
each scheduled occurrence idempotent. Insufficient balance records a failed run, advances to the
next occurrence, and keeps the instruction active. If the recipient leaves the guild, cancel it.

Role products refer to existing Discord roles; Mountain never creates a role. Signup charges the
full monthly price immediately, then renews on the first day of each month at 12:00 KST. There is no
proration or refund, and both web and Discord surfaces must display that warning before signup.
Insufficient renewal balance cancels the subscription and removes the role. A missing, managed, or
disabled role product cancels its active subscriptions. The bot needs the Manage Roles permission and
a role above each role offered for subscription. Signup and renewal confirm Discord membership and
apply any required role grant before committing the payment. Discord lookup or grant failures roll
back the charge, and a renewal stays due for retry. Notifications run after the payment commits.

## Fluer and CBP betting

See [Fluer and CBP](FLUER_CBP.md) for the protocol, commands, schema, and cutover procedure.
The web dashboard receives invalidations over `/ws/betting` and submits mutations as authenticated
HTTP actions. Both web and Discord use the same transactional betting service.

Transaction-channel notifications are rendered as a single horizontal line. Callers may compose
readable multiline templates, but `sendTransactionNotification` trims each line and joins them with
` · ` before sending so logs do not grow vertically in Discord.

Production starts with `bun run start` so the Bun server handles upgrades and starts the Discord bot
without waiting for an HTTP request.

## Daily attendance

Attendance rewards are configured per guild. `0.00` disables attendance; a positive reward must
be at least `0.01`. Claims use the `Asia/Seoul` calendar date and the composite primary key
`(guild_id, user_id, attendance_date)`. Inserting the claim, crediting the account, and writing the
`attendance` ledger row must happen in one database transaction. This prevents duplicate rewards
when web and Discord claims race each other.

At midnight in `Asia/Seoul`, each guild with attendance enabled and a transaction notification
channel sends a reminder mentioning the users who claimed attendance on the previous Korean date.
Split mentions into stable user-ID-ordered chunks of at most 40 users. Reserve each guild/date/chunk
in `attendance_reminder_runs` before sending, mark it sent afterward, and allow an unfinished
reservation to be retried after five minutes. Explicitly allow only those user IDs in Discord's
allowed mentions so reminders ping participants without enabling arbitrary mentions.

`attendance_streaks` stores the current streak, longest streak, and last attendance date per guild
and user. A claim on the Korean calendar day immediately following the last claim increments the
current streak; otherwise it resets to one. The longest streak never decreases. Streak updates are
part of the claim transaction. If a streak row is missing for an existing user, rebuild it from
`attendance_claims` before saving. Leaderboards rank longest streak first and current streak second.
Display the current streak as zero after a missed Korean calendar day, while preserving the stored
longest streak. Read SQL `DATE` values with `DATE_FORMAT(..., '%Y-%m-%d')` to avoid driver timezone
shifts.

Voice activity rewards are configured per guild with a base amount per five minutes and a per-user
daily cap. Both `0.00` values disable the feature. A reward requires at least one eligible human
in a voice channel; bots and deafened members are excluded, and leaving, moving, or becoming
ineligible resets continuous presence. The participant multiplier is 2x for two people, 1.5x for
three, 1.25x for four, and 1x for five or more. A solo non-deafened member receives 3x so the user
who starts a voice room is rewarded. Message activity never earns currency. Use
`(guild_id, user_id, reward_bucket)` to deduplicate five-minute intervals and the
`Asia/Seoul` date for the cap. Insert the reward record, credit the balance, and write the
`voice_activity` ledger row in one database transaction. Notifications are intentionally omitted
for these frequent automatic credits to avoid channel spam.

The ordinary web dashboard may expose configured reward amounts to guild members. Calculate every
displayed participant tier through the same integer-cent reward function used by the award service,
subtract today's `voice_activity_rewards` from the daily cap to show the authenticated user's
remaining Korean-calendar allowance, and hide the reward card when either the base reward or daily
cap is `0.00`.

Monthly balance burn settings are stored per guild as an enabled flag, integer basis points
(`1000` = `10.00%`), Korean-calendar day 1-28, hour, minute, and the next UTC epoch timestamp. New
schedules default to day 1 at 12:00 KST and 10%. Initializing an existing guild schedules only the
next future occurrence; it must not retroactively burn the current month. At execution, lock the
guild setting and every positive account, calculate `floor(balance_cents * basis_points / 10000)`,
skip results below one cent, debit each account, and write one `monthly_burn` ledger row per debit
inside the same database transaction. The unique `(guild_id, burn_period)` run record prevents a
second burn in the same Korean calendar month. After commit, send at most one best-effort summary
notification for the guild.

Use row locks for debit operations. A failed insufficient-balance check must change neither the
balance nor the ledger. Discord notifications are sent after commit and intentionally swallow
delivery failures so an external Discord error cannot invalidate completed money movement.

Personal history may include rows where the current user is sender or recipient. The web admin
dashboard may show the selected guild's latest server-wide ledger rows only after enforcing
manage-guild permission on the server. Every query must include the selected `guild_id`; never rely
on a hidden control or client-side route guard for access isolation.

Personal history displays the user's balance immediately after each listed transaction. Derive it
exactly with integer cents by starting from the current guild balance and walking ledger rows from
newest to oldest, reversing credits and debits after recording each row's displayed balance. This
keeps legacy rows usable without storing mutable balance snapshots.

## Daily server memories

At midnight in `Asia/Seoul`, every guild with a notification channel receives a lightweight
prompt to add to its shared history. The form defaults to yesterday but accepts any valid past or
current date. The prompt run is unique by `(guild_id, prompt_date)` so the
minute scheduler cannot post it twice. Members contribute through a modal, and records are shared
within the guild rather than treated as private user journals. One member can keep one entry per
Korean calendar date and may edit it later.

The `/memory` command and the prompt's history button group guild entries from one week and one,
two, three, four, six, and twelve calendar months before the base date. Month subtraction clamps to
the final valid day for short months.

`daily_memory_reward` is `0.00` by default. A positive value rewards only a member's first entry
for a given date; edits never pay again. Creating the entry, locking and crediting the guild-scoped
account, and inserting the `daily_memory` ledger row happen in the same database transaction.

## Database schema changes

For every schema change:

1. Update the canonical `CREATE TABLE` statement in `database.sql`.
2. Update `TABLES` in `src/lib/server/db.ts` for fresh installations.
3. Add an idempotent statement to `REPAIRS` for existing installations.
4. Apply or verify the migration against the configured MariaDB instance.
5. Run application checks and a production build.

The MariaDB user needs schema-change permissions when automatic repairs are expected to run.

## Discord command changes

Commands live under `src/lib/server/bot/commands` and must be added to the command map in
`src/lib/server/bot/index.ts`. User-visible command names and descriptions support English,
Korean, and Japanese.

After adding, renaming, or deleting a command, re-register the complete list with Discord. In a
configured development environment this can be done once with:

```bash
bun -e "import { reloadCommands } from './src/lib/server/bot/index.ts'; await reloadCommands();"
```

Do not leave multiple bot processes running with the same token. `Ctrl+C` and deployment shutdown
must preserve the graceful signal handler so the Discord and database connections close cleanly.
Discord REST or gateway startup can fail transiently. Await `Client.login()` so rejections are
handled, destroy the failed client, and retry with capped backoff while leaving the web server
online. Never start overlapping login attempts or bot clients.

Dashboard connection status must come from the live Discord client. Report a selected guild as
connected only when the client is ready and its guild cache contains that exact `guild_id`; never
render a hardcoded connected badge.

## Authorization checklist

- Ordinary dashboard actions require an authenticated session and membership in the selected
  guild.
- Admin actions require manage-guild permission.
- Transfer recipients and mint/burn targets must be verified as current, non-bot guild members.
- Self-transfer remains forbidden. Admin mint/burn search may include the administrator.
- Never trust guild IDs, user IDs, amounts, or permissions submitted by the browser without
  server-side validation.

## Completion checklist

Before handing off any implementation:

```bash
bun run check
bun run build
git diff --check
git status --short
```

Review the diff, stage only task-related files, and create a Git commit. Do not amend or fold in
unrelated user work. Report what changed, what was verified, and the resulting commit hash.

## Weekly TOKUN lottery

`/lottery buy|status|tickets|result|rules` uses guild-scoped lottery services in
`src/lib/server/db/lottery.ts`. A ticket costs 1.00 TOKUN, with up to five per member per round.
Numbers are 000–399; duplicates are separate tickets. The 15-second scheduler closes sales at
Saturday 09:00 Asia/Seoul, persists 17 cryptographically sampled distinct numbers, and commits that
draw before settlement. Recovery always reuses persisted numbers and catches up past rounds in
order, including empty weeks. Commands reject late purchases even while settlement is pending.

`lottery_funds` reserves part of the actual bot account; it is never extra supply or a separate
account. Every purchase, payout, and burn has a normal transfer/burn ledger row linked through
`lottery_fund_movements`, and payouts retain winning ticket IDs. Settlement locks the guild fund,
round, and affected accounts, floors only final per-user payouts and the ten-percent burn, and
carries all remaining cents forward. The next round is created in that same transaction. No
winner means no payout, but the fund still incurs the ten-percent burn.

The `accounts_lottery_fund_guard` database trigger rejects **every** account update that would
leave the bot below its reservation, including ordinary transfers, betting, subscriptions, item
purchases, redemption, and admin burns. Monthly percentage burns apply only to the bot's general
funds. Keep this trigger installed; initialization must fail if schema permissions cannot install
it. Lottery operations lock the fund before accounts and decrease the reservation before debiting
settlement amounts within the same transaction. An account balance below its reservation or a
round/fund accounting mismatch suspends lottery operations and emits an administrator notice to
the transaction notification channel (throttled to once per hour per process).

Results use the existing transaction notification channel configured by server administrators.
`lottery_announcements` is a persistent, chunked delivery queue. Failed delivery is retried with a
five-minute lease and stable Discord nonces, without invoking settlement again. Discord nonce
deduplication has a limited lifetime, so an ambiguous delivery failure may eventually repeat an
announcement; it can never repeat a monetary settlement. Missing channel configuration leaves
announcements queued until a channel is configured. Personal ticket queries always bind the
current guild and authenticated member. Historical rounds, tickets, and payments are retained.

Validation:

```bash
bun test src/lib/server/economy/lottery.test.ts
# Isolated MariaDB schema only; DB_NAME must begin with mountain_lottery_test.
RUN_LOTTERY_DB_TESTS=1 DB_NAME=mountain_lottery_test bun test src/lib/server/db/lottery.integration.test.ts
```

The runtime creates all lottery tables idempotently on fresh and existing installations and
installs the reservation trigger when missing. `database.sql` contains the same schema and trigger
for manual provisioning. Re-register all Discord commands after deployment, preserving the
Activity Entry Point through the existing `reloadCommands` implementation.

# Fluer and Counter-based Betting Protocol

The `/bets` dashboard and the Discord `/bet` command use the same CBP service. Balances, policy,
and sessions are scoped to the Discord server. Attendance awards the guild's regular currency.
Fluer is available for purchase using that currency.

| Policy | Initial value |
| --- | --- |
| Purchase lot | 10,000 ƒ |
| Fixed purchase rate | 50,000 ƒ per TOKUN |
| Default purchase price | 0.20 TOKUN |
| TOKUN burned on purchase | 100% of the price |
| TOKUN purchases | Enabled |
| Daily purchase limit | Unset, configurable in Fluer |
| Day boundary | Asia/Seoul midnight |
| Settlement burn | 15% of the round's total escrow, rounded down |
| Default Jump multiplier | ×2, with a derived Up multiplier of ×1.4 |

Guild policy lives in `fluer_policy`. Use `purchase_enabled` to suspend purchases per server
and `daily_purchase_limit` to cap the amount bought per Korean calendar day. The fixed purchase rate
lives in [rate-policy.ts](../src/lib/server/economy/fluer/rate-policy.ts). The five-minute purchase
quote shows both currencies and requires confirmation. A guild policy change to the purchase lot
invalidates an outstanding quote. Purchases with non-integral TOKUN cents round up to the next cent.
Fluer can be sent to other human members of the same server. It cannot be redeemed for TOKUN or cash.

## Rounds and settlement

The host enters a positive integer base, a Jump multiplier, and a maximum counter. The next round
uses the first queued entry. An empty queue inherits the most recent round’s base, Jump multiplier,
and maximum counter. The dashboard previews those conditions before the host starts the round.
Adding a queued entry takes priority over inherited conditions. The host can change future entries
while a round is running. Each round retains the original Jump multiplier and derives Up as
`round(sqrt(Jump), 1)`. Both interfaces
show the derived Up value. Counter targets always use the base and the counter, so the same counter
has the same target whichever sequence of raises reached it.

Players opt in to the first round. Settlement or cancellation enrolls all players from that
round in the next lobby, including folded players. Players can leave the lobby before the host
starts. The start operation collects the base from each enrolled current server member in one transaction. Play proceeds in ascending Discord user ID order. Each
new round starts with the next enrolled player after the previous round’s opener, wrapping to the
first enrolled player if needed. Fold
exits the round and forfeits any stake if the round settles. Call pays the current difference.
Up and Jump raise by one and two counters and reopen action for the other players who can still act.
Each turn lasts 60 seconds by default. Set `CBP_TURN_TIMEOUT_SECONDS` to an integer from 1 to 3600
to configure new turns. A player who runs out of time folds automatically. Deadlines survive restarts.
While waiting for a turn, players can reserve an action in the web or Discord panel.
Web reservations live in the open game page and submit a normal authenticated action when the turn
arrives. Leaving or reloading the page clears the reservation. Discord reservations run on the
server and take precedence if the player has also reserved a web action.
Call if unchanged calls at the reserved counter, and Jump/Call allows up to two steps of increase.
Up if unchanged raises one step if the counter is unchanged, or calls if it rose one step.
Above a reservation’s threshold, the turn remains open for a manual choice. Fold/Call folds if a payment is due.
Each new betting stage clears reservations from the preceding stage.

A hand advances automatically through betting stages when the remaining players match the
current bet and at least two players can still act. The next stage starts with the next eligible
player in turn order after the final action. Each stage keeps the counter, paid amounts,
and shared pot. The host can finish betting once active players have matched the current counter, then enter the winners. Once the hand is settled or
cancelled, the host or a server manager can permanently close the game with **게임 종료**.
Hosts can reserve a finish to stop at the next stage boundary, or clear that reservation before it fires.
Before settlement, **마무리 취소** resumes the suspended turn with a fresh deadline.

All-in is a short or exact Call. It commits the available wallet balance when that amount is
positive and no greater than the call due. There is no daily wager limit.
The player remains eligible for the shared pot and has no further betting turns. Only Up and Jump raise the counter. The same shared pot serves all winners, including players who went all-in.

If only one player has not folded, the round settles automatically in that player’s favor.
Otherwise, the host or a server manager selects one or more non-folded winners and settles immediately.
Settlement consumes escrow, burns the 15% fee, and splits the
remaining amount evenly. Leftover units go to winners in ascending Discord user ID order.
Cancelling an unsettled round returns all commitments, including folded commitments, and restores
each debit to the date on which it was recorded. Settlement and cancellation consume the current
queue entry. The dashboard shows the latest round and summaries of up to ten earlier rounds.

## Commands

| Command | Function |
| --- | --- |
| `/fluer balance` | View your Fluer wallet and today’s total wagered |
| `/fluer info` | View purchase policy, rewards, supply and fee information |
| `/fluer buy` | Request and confirm a purchase quote |
| `/fluer pay` | Send whole Fluer units to a server member |
| `/bet create` | Open a game session |
| `/bet dashboard` | Choose an open game by name or publish a shared dashboard as host or server manager |
| `/bet join`, `/bet leave` | Opt in or out of the next round |
| `/bet start` | Start with the first queued condition or repeat the most recent condition |
| `/bet fold`, `/bet call`, `/bet up`, `/bet jump`, `/bet all-in` | Play the current turn using the round revision shown on the dashboard |
| `/bet queue list\|add\|edit\|delete\|move` | View the full queue or manage future conditions as the host |
| `/bet result` | Select winners and settle the round |
| `/bet settle` | Settle a round with a saved result from the previous workflow |
| `/bet cancel` | Void the current unsettled round and refund every stake |

The shared Discord message has a personal panel and full queue controls. Personal controls show
the action cost and availability to the player. Game actions edit the existing shared message
after the commit. Use `/bet dashboard publish:true` to refresh it or replace a deleted message.

The Discord game picker remembers each member’s selection per server. Open the selected game to
join or leave, take betting actions, or manage a round as host. If the server has a notification
channel configured, each game keeps one notification message with a button to open its betting
panel. The bot edits it for round and turn changes, matching calls, and settlement. Only the
initial post sends mentions.

## Data and verification

- `fluer_policy`, `fluer_wallets`, `fluer_transactions`, `fluer_purchase_quotes`,
  `fluer_daily_purchases`, and `fluer_transfers` track the economy. Purchase entries link
  to the exact TOKUN burn in the existing `transactions` ledger.
- `cbp_sessions`, `cbp_lobby`, `cbp_queue`, `cbp_rounds`, `cbp_participants`,
  `cbp_daily_wagers`, `cbp_actions`, and `cbp_requests` track play. Escrow is held on
  the round. The round's fee and the `FEE` event record settlement burns.
- `database.sql` and `src/lib/server/db/cbp-schema.ts` contain the schema. The server bootstrap
  creates these tables on startup when it first initializes the database.

Use `bun test src/lib/server/betting` for arithmetic tests. To include the integration fixtures,
create an isolated local `mountain_cbp_test` schema, point the usual DB variables at it with
`DB_HOST=127.0.0.1`, and set `RUN_CBP_DB_TESTS=1`. The suite exercises both currencies,
unlimited wagering across sessions, date-boundary refunds, replay and settlement races, and legacy escrow
cutover. The fixtures write permanent sample data to that disposable schema.

## Legacy TOKUN cutover

1. Stop all legacy Mountain web and bot processes. Confirm the database name and take an external
   database backup or snapshot.
2. Load that deployment's database environment and run `bun scripts/migrate-fluer.ts` to review the
   old pool count, open stakes, and remaining house escrow per guild. The command initializes the
   application schema and leaves legacy rows in place.
3. Run `bun scripts/migrate-fluer.ts --apply --legacy-offline`. Within one data transaction, it
   backs up legacy pools, entries, members, events, weighted results, and relevant TOKUN ledger
   references. It returns each open stake and remaining house balance, records the original pool
   and refund transaction ID in `cbp_legacy_refund_audit`, and removes the old pools.
4. Run the preview again. An empty result indicates no remaining old pools. Applying again
   returns zero refunds once the migration marker exists. The general TOKUN ledger remains,
   and the archived links between those ledger entries and old pools live in
   `cbp_legacy_tokun_ledger`.
5. Start the deployed version with `REGISTER_COMMANDS=true bun run start` to synchronize the
   complete command map while preserving the Discord Activity Entry Point. Confirm the bot log
   reports successful registration, then verify the new dashboard from the target guild. Former
   pool IDs and the legacy WebSocket mutation protocol cannot place bets through the new app.

A guild with any old pools stays in betting maintenance until the cutover commits. The old pool
tables remain empty after a successful cutover to support TOKUN ledger compatibility.

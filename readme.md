# Waves IDE

## Direct Ledger signing

In **Sign and publish**, choose **Ledger (USB)**. Use desktop Chrome (or another
WebUSB browser) over trusted HTTPS, connect the device by USB, and open its Waves
app. Click **Connect Ledger** to load the first ten addresses. Choose your address
from the **Ledger address** list and confirm it on the device. Use **Load more
addresses** to browse ten subsequent accounts at a time. The selected public key appears in the
IDE. New addresses require one device confirmation. Verified addresses, loaded
pages, and your signer choice for each transaction sender are remembered in this
browser, separately for each device wallet and network. The chosen public key is
read again before reusing a confirmation. **Verify address** explicitly displays
it on the device again. No seeds or private keys are stored by this feature.

The USB connection survives closing and reopening the signing dialog. After a
page reload, connect once to restore the saved addresses and selected signer.
**Disconnect** releases the device; **Switch Ledger** selects another device.
Automatic selection uses your remembered signer for that sender, then an exact
Ledger public-key match to the sender, then your last-used Ledger account. A
batch with conflicting signer choices requires manual selection. This is a
convenience preference, not automatic validation of a contract's multisig policy.
Reconnect after changing networks. Error `0x5515` means the device is PIN-locked: unlock it on the Ledger,
open Waves, and reconnect.

Prepare the transaction with its sender public key, network, timestamp, fee and
version. Choose the proof slot and click **Add sign**. Review the transaction on
Ledger; **Publish** remains a separate action. A Ledger signer may differ from the
transaction sender for multisignature accounts. Existing sender data and other
proof slots are preserved, and each signature is verified against the exact
transaction bytes before it is accepted. Transaction arrays are signed one at a
time; rejecting or cancelling a batch leaves the editor unchanged.

Cancellation also requires dismissing the USB chooser or rejecting the pending
request on the device. Disconnect Ledger from other wallets if the device is busy.
Unsupported transaction versions are rejected by the Waves app; install an app
update if needed. Invoke signing supports at most two payments. Private keys and
seed phrases stay on Ledger.

Run `npm run test:ledger` for signature integrity, multisignature, amount precision,
network, rejection, cancellation and batch-order regression tests. A physical
Ledger check is still required for browser/device/firmware compatibility. With
Node 18+, build this legacy Webpack 4 project using
`NODE_OPTIONS=--openssl-legacy-provider` for the asset and bundle build commands.
## About
This repository contains [Waves Web IDE](https://ide.wavesplatform.com) for RIDE smart contracts
You can set default seed, default network byte and node url via settings.

Console documentation can be found [here](https://github.com/wavesplatform/waves-repl) 
## Usage
##### First steps

Make sure you have node-js > 10.0, else https://nodejs.org/en/download/package-manager/

```npm
npm install
```
##### You need to build monaco editor, mocha, ride language server and ride schemas
```npm
npm run build-monaco && npm run build-mocha && npm run build-language-server && npm run build-schemas
```
##### Run dev server on localhost:8080
```npm
npm start
```
##### Build 
```npm
npm run dist
```

## PWR DAO account explorer

Open `/dao` (also linked in the IDE footer) to inspect Waves **mainnet** PWR
positions. This page is read-only. Connect Ledger over WebUSB in desktop Chrome
or Edge on HTTPS, connect Keeper, select an existing mainnet IDE account, or paste
a public address. The IDE's network selection is unchanged. Ledger uses the same
`ledgerConnection`, address paging, device confirmation and `@waves/ledger` 4.0.3
adapter as the IDE signer. It does not request a signature or broadcast anything.
Physical-device compatibility still needs a check with the user's Ledger/Waves
app; automated tests exercise the shared adapter and error handling.

The page discovers child positions from current `skin_<dao>_<address>` keys and
withdrawals, with exact key matching that excludes historical `_period_*_exited`
records. It includes both Arkimal DAOs and CSV exports of their remaining holders:

- Arkimals Dao: `3P6x6krU9yQNbnnCQuLvSihysVQDLpWUMxz`
- Arkimals funding for development: `3PAnedq9FteKW1rxSaohM6Xk4D5zBSHkkW4`

Protocol addresses and overrides are read from the live config at
`3PGWhtvCSz1TRJhe3BJSrvQigrtKuyXsgma`; queries use `https://nodes.wx.network`.
Mother stake comes from the staker's `adviseUser`, rather than treating raw shares
as PWR. Active Mother stake is not immediately withdrawable: `exit` parks it until
the maximum of exit cooldown, legacy stake lock and KPI lock plus safety window.
Started child DAOs use their exit cooldown and KPI safety window. Before a child
starts, `undoCommit` returns the commitment immediately. Already parked PWR is
claimable at `height >= withdraw_height`, subject to protocol pauses/stoplists.
An existing withdrawal slot prevents another exit until claimed. Pending miner
commitments follow the current `acceptCommit` implementation's `wavesDAO` setting,
not obsolete `pending_commit_child` entries. Pending rewards are shown separately.

The calculation was checked against deployed contracts on 2026-11-26. Governance
can upgrade those contracts; keep `src/dao/data.ts` aligned if their semantics
change. Dates are estimates at one minute per block, and reads are a live snapshot,
not an atomic historical block snapshot. Availability does not establish signing
authority for scripted/multisig accounts or guarantee successful execution.
Requests time out after 45 seconds; failures clear the snapshot rather than show
zero balances. Use Refresh after a transaction or when the displayed block is old.

Validation: `npm run test:dao`, `npm run test:ledger`, `npx tsc --noEmit`, and
`NODE_OPTIONS=--openssl-legacy-provider npm run dist`. Browser acceptance: open
`/dao`, verify both public holder tables, look up a holder, check Mother DAO and
child withdrawals, filter holder addresses, export CSV, and return to the IDE.
A physical Ledger test requires unlocking the device, opening Waves, connecting,
choosing an address and confirming it on-device, then comparing the displayed
address with Ledger and switching to another address.

## Ledger wallet sweep

Open `/sweep` from the IDE footer. This **mainnet** tool discovers accounts in a
chosen Ledger index range, inventories tokens/NFTs and protocol positions, prepares
withdrawals, and quotes sales through Puzzle Swap or transfers to a chosen address.
It reuses the IDE's Ledger 4.0.3 connection and transaction signer. Version 4.0.3 was
also the registry's latest `@waves/ledger` release when checked on 2026-11-28.
Use desktop Chrome/Edge on HTTPS or localhost with the Waves app open. Physical
Ledger discovery/signing remains a required manual acceptance check.

1. Index Ledger addresses first (default indices 0–49), then scan without requiring the device to remain connected. Indexed public addresses remain in this session and can be rescanned or exported. Empty gaps do not stop the
   scan. Repeat for other ranges and separately for other Ledger passphrases or
   devices. There is no finite scan that proves every possible derived address
   has been found. A public watch address can be inspected without a device.
2. Review exits and coverage notices. Prepare individual actions or export all
   current unsigned withdrawal drafts with their sender and Ledger index. An
   exported batch is a snapshot, not an atomic executable plan. Refresh after
   every confirmation: accrued rewards, cooldown claims and withdrawal limits
   can make new actions available or change amounts. Mother DAO rewards should
   be claimed before its exit because they increase the stake.
3. Select a token for a Puzzle quote. Review expected proceeds, estimated rate,
   minimum output, price impact and route. Proceeds use Puzzle's `cleanOut` after
   aggregator fees. Quotes expire in 60 seconds; minimum output is enforced in
   the call. Assets without a route can still be transferred, including NFTs.
4. Enter a transfer destination. The WAVES transfer subtracts the calculated
   transaction fee and chosen reserve (default 0.05 WAVES); use zero reserve only
   for the final transfer after all other actions finish. Transfers use version 2
   from preparation through signing: the released Ledger Waves app's transfer
   parser expects that binary format, not version 3 protobuf. Re-prepare any old
   version 3 transfer draft; signing never silently changes a reviewed transaction.
5. Review the exact sender/recipient/fee/transaction, approve on Ledger, then
   separately publish. Signed transactions are validated against current node
   state before broadcast. Check confirmations and refresh the account; a node
   accepting a transaction is not evidence of successful execution.

### Withdrawal coverage

| Protocol | Implemented actions and constraints |
| --- | --- |
| WAVES | Cancel native outgoing leases; contract leases need their own adapter |
| PWR | Mother rewards, Mother/child exit, pre-start undoCommit, matured withdrawal claims |
| PUZZLE | Classic staking withdrawal/rewards, respecting global and address caps |
| Puzzle / Arkimals AMMs | Discover wallet and staked LP from the live catalog, Arkimals oracle, token issuers and historical/indexed contracts; reviewed Puzzle and Arkimals routers enable one-transaction unstake and redemption; wallet LP has a Redeem LP action; paused, closed and incident-restricted pools remain visible |
| AXLY / PETE | Token exits and reward claims; PETE NFT exits |
| UNIT0 | Exit after unlock height and configuration checks |
| SWOP | Reward claim and available stake exit; voting/launchpad locks remain visible |
| WX | Unlock only after the contract's lock end boundary |
| NSBT | Reward claim and exit with current commission displayed; governance release checked |
| SURF | Reward claim and exit subject to the Neutrino swap-period restriction |
| L2MP | Lease cancellation and matured claim; paused withdrawals remain blocked |
| PLUTO | Staked-token exit; rounding dust and disabled onboarding exits are flagged |
| VIRES | Unlocked VIRES and dividend claim through the reviewed router, without relocking |

**This is not universal protocol coverage.** Lending collateral/debt, other liquidity
pools, SWOP vote removal, L2MP→UNIT0 conversion and protocols without an adapter
still need separate handling. Indexer balances are hints, never transaction
amounts. All unresolved notices remain visible; the tool never labels an account
fully emptied automatically. Scripted/multisig accounts need the IDE's appropriate
proof workflow. The sweep signer supports ordinary signature accounts and the
known empty v6 dApp script only.

Discovery queries `nodes.wx.network`, the public Wscan portfolio API, and Puzzle's
public quote API. These services see queried public addresses/assets. History and
NFT pagination are bounded and report truncation. Request failures report missing
coverage instead of zero balances. Monetary transaction values use exact signed
64-bit strings, and unsafe JSON numbers are rejected. Quotes are bound to their
input/output assets, amount and route parameters. Reviewed third-party contract
fingerprints in `src/sweep/protocols.ts` and `src/sweep/amm-registry.json` block preparation/signing after a script
upgrade; the PWR adapter follows the live DAO config described above.

Contract semantics were reviewed from deployed scriptInfo/decompile and read-only
evaluations on 2026-11-28. Puzzle's quote/call integration was cross-checked against
[puzzlenetwork/puzzle-swap](https://github.com/puzzlenetwork/puzzle-swap/tree/9a87c020b03abe79c0a4eed06f0354ebcb9a9e58).
No private key or seed is requested, and no funds move during scanning, quoting or
exporting drafts. Inventory and receipts are in memory; export before closing.

Validation: `npm run test:sweep`, `npm run test:dao`, `npm run test:ledger`,
`npx tsc --noEmit`, and `NODE_OPTIONS=--openssl-legacy-provider npm run dist`.
Manual acceptance still required: connect a current Ledger/Waves app, confirm two
account indices, sign a chosen small withdrawal/transfer, publish it, verify its
confirmation, and refresh. Do not use test fixtures as funded wallets.

### Scan reliability and discovery sources

Public addresses are read before network inspection so Ledger auto-lock cannot
interrupt the network phase. Individual account failures retain earlier results
and allow later accounts to be inspected. Balances appear before expensive history
and protocol scans; **Refresh token balances** skips those scans. Confirmation
checks refresh token balances after an on-chain transaction; full account refresh
updates NFT inventory and dependent withdrawal actions. Inventory stays in memory;
export before reloading. No signed transaction is retried automatically.

An InvalidSequence/InvalidChannel/InvalidTag USB framing error closes the broken
Ledger transport. Unplug/reconnect the device, unlock it, open Waves, and use
**Reconnect Ledger**. Errors are shown beside signing controls as well as at the
top. This recovery is unit-tested; physical-device confirmation is still required.

**Hide assets without a swap quote** checks all fungible balances, prioritizing indexed value, and sorts
successful quotes by proceeds. Only an explicit no-route result (and NFTs) is
hidden. Network failures, unchecked assets and the selected output token stay
visible. Swap preparation obtains a fresh quote; indexer valuations are not quotes.

Wscan's public `main.js?v=350` obtains its portfolio from
`https://wscan.io/api.php?endpoint=transactions&address=ADDRESS`. Its frontend uses
`balances[].amount`, `balances[].leased`, synthetic lending-share metadata and
`claimable[].claimable_amounts`; calculations occur server-side. We have not
reviewed its unpublished backend implementation or established universal coverage.
The sweep keeps these discovery records alongside independently read contract
positions, including indexed holdings that have no withdrawal adapter. No
indexer amount is used to construct a transaction. Indexer-only token candidates
are checked against node balances before entering the transferable list.

The live 2026-11-29 read-only check of the screenshot's sender found five staked
Puzzle pools and a wallet LP balance; Wscan omitted those staked LPs. Therefore
both sources are retained, without discrepancy flags or a claim of completeness.
The catalog snapshot is a fallback, not a static allowlist of discoverable pools.
During a range scan, each pool's LP data is fetched for up to 50 accounts together;
preparation and signing always re-read current state and contract fingerprints.
Pool and router semantics were reviewed from deployed decompilations on 2026-11-30.
Staked LP uses **Unstake & redeem**: one invocation unstakes, claims rewards and
redeems into underlying assets returned to the original sender. Puzzle's router
`3PR1Qvi9mHT35SwWEkLSqqE2L8thiPLdVWU` takes `(amount, pool)`; Arkimals' router
`3P4me2DmXjXs15zkcUGKrG4KdyFxQbLxNZu` takes `(pool, amount)`. These routes have
no attached payments. `amm-registry.json` records reviewed hashes and whether
a pool recognizes the original caller directly or requires a Layer 2 allowlist.
Puzzle exits verify that allowlist, router hash, router pause and pool approval.
Unknown or changed contracts cannot generate atomic exits. An unavailable router
does not disable independently verified direct redemption of wallet-held LP.

**Redeem LP** appears on the pool and wallet-token rows when direct redemption is
supported. **Refresh pool**, action preparation and post-confirmation refresh
read balances and only the selected pool, without scanning transaction history.
Pools that explicitly close redemption can only return LP; this is labelled
**Unstake LP only**. The mandatory Arkimals router does not expose a separate
wallet-LP redemption route. Its native pool's 10% incident safeguard compares
the whole stake and cannot be bypassed by preparing smaller withdrawals.

The Official TurtleNetwork Pool `3PGrVrSf8TCqCp5JTqzybSAT8XRE6y4DX1o` was
specifically paused on-chain on 2026-11-30: controller
`3PEpv9hRFWEEBU22WRnLsw1bH4YGtcU728o` had `is_shutdown=false` and
`poolShutdown_3PGrVrSf8TCqCp5JTqzybSAT8XRE6y4DX1o=true`. Its contract checks
this for unstaking, redemption and reward claims, including routed calls.
Sweep shows the specific cause and controller link; Refresh pool rechecks it.


The Puzzle output selector offers WAVES, USDT-ETH-PPT (on-chain name
USDT-ERC20-PPT, asset `9wc3LXNA4TEBsXyKtoLE9mrbDD7WMHXvXrCjZvabLAsi`)
and custom asset IDs. Output decimals are read from the node; Ethereum USDT
uses 6 decimals. Changing output clears the individual swap quote and unsigned review.
The hide-unquoted preference survives trades and balance refreshes. Filter results
are cached per account, output, slippage and exact input amount (spendable WAVES
and fee reserve for WAVES). Unchanged balances keep their estimates and no-route
results; changed/new balances are checked incrementally after refresh. Sold-out
assets and output-token holdings need no new quote. Stop retains completed checks
without restarting the queue. Recheck quotes refreshes all estimates; editing
quote settings does not launch requests while typing. Cached estimates are only
for discovery/sorting; the separate Puzzle quote and review flow remains required.

Puzzle split-route rounding is bounded to at most one base unit per extra route.
The transaction pays only the exact encoded route total; leftover input stays in
the wallet and is displayed as rounding dust, never sent as an unexplained excess.

Sweep node reads prefer the [official Waves mainnet pool](https://docs.waves.tech/en/waves-node/node-api/)
with WX as a secondary source. At most four node requests run concurrently, with
paced starts. Transient network errors, timeouts, 429 and selected server errors
receive up to three attempts with backoff and node fallback. Cancellation stops
queued reads and retries. Broadcast and validation POSTs are never retried.
**Retry failed accounts** uses the indexed addresses already in memory, without
Ledger access or rescanning successful accounts. Failed AMM batch reads are evicted
so a temporary outage cannot poison the rest of a range scan.

Preparing an unlock refreshes balances and the selected protocol's current state.
It does not rescan transaction history, NFT inventory, Wscan or unrelated pools.
Full discovery remains available through **Full rescan (includes history)**. Changed scripts,
removed positions and newly blocked withdrawals still prevent preparation.

PUZZLE quotes can route through limit orders. Their wire pool field contains up to
ten `orderId>amount` entries separated by colons; the display field is a token pair.
Both representations are validated, order amounts must equal the hop input, and
active order token directions are checked on chain. Regression coverage includes
a live 349 PUZZLE quote. Bulk withdrawal draft export also uses targeted protocol
checks rather than history discovery.

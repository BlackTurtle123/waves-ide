# EVM fund finder

`/evm-sweep` imports public addresses from MetaMask, pasted addresses, or Ledger's Ethereum app. MetaMask can expose only the accounts selected in its permission prompt; repeat the import to grant additional accounts. Import reads the full account permission grant as well as `eth_accounts`, which can return only the selected account. The default watch address is the Ethereum recipient already used by Waves Sweep.

Ledger discovery defaults to indices 0–49 over Ledger Live (`44'/60'/i'/0/0`), BIP44/MetaMask (`44'/60'/0'/0/i`) and legacy MEW (`44'/60'/0'/i`). Addresses are verified against the device public key and saved immediately. After indexing, network scanning needs no device. A device failure preserves and scans addresses obtained so far. Empty accounts do not terminate discovery. Other derivation paths, indices, passphrase wallets, and smart accounts are not automatically enumerated.

Rabby's public portfolio API supplies chain totals, DeFi positions and token lists through a fixed same-origin GET proxy. The page shows the exact chain coverage returned by the service (66 at implementation), not a promise of every EVM chain/protocol. Fast scans read wallet tokens on funded/position chains. Deep scans check token lists for every indexed chain, including zero-valued chains. Requests are paced to one per second, timeout after 25 seconds, and retry rate limits/server failures. Failed reads leave visible partial coverage. Stop preserves completed reads. Public addresses and estimates are cached in this browser; export inventory is also available.

The repayment inventory separates collateral, debt and net position value. It matches wallet repayment tokens by chain and contract, never by symbol. The same wallet balance may match several loans; those matches are not additive budgets. Indexer values are estimates, not executable prices. Default wallet filtering excludes unverified tokens and values below $1; include unverified and set the minimum to zero to inspect unpriced assets. NFTs, inaccessible/illiquid assets, unsupported protocols and off-chain balances can be missing or overvalued.

This release does not sign, transfer, repay or withdraw assets. Real repayment requires fresh protocol and gas checks, a transaction review, and wallet approval. No private keys or seed phrases are requested.

Validation: `npm run test:evm`, `npm run test:sweep`, `npx tsc --noEmit`, and `NODE_OPTIONS=--openssl-legacy-provider npm run dist`. Device response fixtures validate derivation and public-key consistency; physical Ledger and live MetaMask permissions require the user's device/browser.

Protocol references: RabbyHub/rabby-api `src/index.ts`; LedgerHQ/ledger-live `libs/ledgerjs/packages/hw-app-eth/src/Eth.ts` getAddress; RabbyHub/Rabby ledger keyring derivation paths; EIP-6963 for injected wallet discovery.


## Provider availability

Live verification on 2026-12-05 found public Rabby requests rate-limited with HTTP 429 on both the deployment server and browser. Failed reads are displayed as incomplete; unscanned wallet/debt totals say “Not checked.” MetaMask address import and saved-account discovery remain usable, but complete live portfolio scanning is not accepted while the provider is unavailable.

The server adapter supports DeBank Pro using the server-only `DEBANK_ACCESS_KEY` environment variable and maps the aggregate protocol read to `/v1/user/all_complex_protocol_list`. No key is bundled in client code or configured in the current deployment. Before enabling a paid key on the public deployment, configure access/budget controls appropriate to that account; current read-only endpoint restrictions do not authenticate callers or impose an account-wide spending cap. A valid provider credential and successful live scan are still required for acceptance. Reference: https://docs.cloud.debank.com/en/readme/api-pro-reference/user

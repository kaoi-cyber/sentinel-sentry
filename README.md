# Sentinel Sentry

**One laptop can't move the money alone.**

A security agent for crypto teams on BNB Chain. It watches a work laptop for signs of compromise, plants an **on-chain tripwire**, and **freezes a treasury guard contract** the moment something looks wrong. A second device (the owner's phone wallet) is the only thing that can approve big payments or unfreeze.

Built at BNB Bangkok 2026 (Developer Track, on-chain AI agents) as the follow-up to Sentinel Voice.

## Why

In October 2026, Binance lost about $6.3B in a hot-wallet breach. Public reporting traces it to malware on a single engineer's laptop that stayed hidden for months and submitted withdrawals through internal systems. Binance said no private key leaked. The weak point was software that was *allowed to ask*.

Sentry targets that gap:

- **A laptop alone can't move money.** Withdrawals go through `SentryGuard`, which needs a fresh *healthy* report about the laptop. Big amounts wait for a second device.
- **Stolen secrets announce themselves.** A bait "hot wallet backup" sits on the laptop. No honest person or program touches it, so the moment it's used on-chain, Sentry knows the laptop's files were read and freezes the guard.
- **Proof on-chain.** Every health report hash, freeze, payment and refusal is an event on BNB Chain.

## How it works

```
 Work laptop                                   BNB Chain (testnet)
┌──────────────────────────────┐              ┌───────────────────────────────┐
│ Sentry agent (npm run agent) │ reportHealth │ SentryGuard contract          │
│  • tripwire wallet ──────────┼──────────────▶  • frozen?  last report fresh?│
│  • new startup items         │   freeze     │  • ≤ per-payment & daily limit│
│  • clipboard address swaps   │              │      → send                   │
│  • unsigned programs online  │              │  • above limit → held         │
│  • new browser extensions    │              │  • otherwise   → blocked      │
│ Ops wallet (operator) ───────┼── withdraw ──▶                               │
└──────────────────────────────┘              └──────────────▲────────────────┘
                                                             │ approve / unfreeze
                                               Owner's second device (phone wallet)
```

Detection is **fixed rules** (`src/lib/sentry/rules.ts`). The wording only explains a finding; it never decides one.

| Check | Rule | Severity |
| --- | --- | --- |
| Tripwire wallet used on-chain | `TRIPWIRE_USED` | critical: freezes |
| Copied address swapped for a look-alike | `CLIPBOARD_SWAP` | critical: freezes |
| Copied address replaced within 3 s | `CLIPBOARD_FAST_REPLACE` | high: freezes |
| New startup item (LaunchAgent/Daemon) | `NEW_STARTUP_ITEM` | high: freezes |
| Unsigned program connects to the internet | `UNSIGNED_NETWORK` | high: freezes |
| New browser extension | `NEW_BROWSER_EXTENSION` | medium: warns |

### Privacy

Sentry **never** collects keystrokes, screenshots, browsing, messages or file contents. From the clipboard it only looks at wallet addresses. The employee sees everything the agent sees on the dashboard. Only a SHA-256 hash of each health report goes on-chain.

## Run it

Needs macOS, Node 20+, and a browser wallet (MetaMask etc.) on BSC testnet as the owner's "second device".

```bash
npm install
npm run setup -- --owner 0xYOUR_WALLET_ADDRESS   # creates 3 throwaway testnet wallets + the bait file
```

1. Send ~0.1 test BNB from the [BNB Chain testnet faucet](https://www.bnbchain.org/en/testnet-faucet) to the **reporter** address that setup prints.
2. Deploy: `npm run deploy`. It deploys `SentryGuard` with 0.05 tBNB and hands gas money to the laptop and bait wallets.
3. Start the agent and keep it running: `npm run agent`
4. Start the dashboard in another terminal (`npm run dev`) and open http://localhost:3000.

Optional: put an `ELEVENLABS_API_KEY` in `.env.local` for ElevenLabs voice alerts. The browser voice is used otherwise.

### Demo (3 minutes)

1. Turn **Voice alerts on**. The laptop is *Healthy* and the guard is *Open*. Click **Pay 0.005 tBNB**: it's sent. Click **Pay 0.02 tBNB**: it's held for the second device.
2. Run the harmless attack: `npm run demo:attack`. It writes a disabled startup item, swaps a copied address for a look-alike, then uses the bait key to move 0.0005 test BNB.
3. Sentry speaks each alert. The guard **freezes** on-chain.
4. Click **Pay 0.005 tBNB** again: **blocked on-chain**, visible on BscScan.
5. Clean up with `npm run demo:cleanup`, click **Mark reviewed**, then **Unfreeze guard** from the owner wallet.

### Tests

```bash
npm run check:rules                                                # detection rules
npx ganache@7.9.2 --port 8547 --chain.chainId 1337 --wallet.deterministic   # other terminal
npm run check:contract                                             # 22 contract checks
```

To rehearse the whole flow on the local chain, prefix the commands with `SENTRY_CHAIN=local` (and use `npm run owner -- unfreeze | approve <id>` instead of the browser wallet).

## Honest limits (and the roadmap)

- **The agent runs on the laptop it protects.** Malware with full control could try to fake healthy reports. A production version signs reports with a hardware-protected key (Secure Enclave / TPM) and pairs them with a server-side check. The tripwire still works even then, because it's observed on-chain, not on the laptop.
- **It's a hackathon prototype.** It's macOS-only and has five checks. It complements endpoint security; it doesn't replace it.
- Next steps: Windows/Linux agents, signed reports, Telegram/Slack alerts, guard support for BEP-20 tokens and multiple laptops, and EIP-7702 delegation monitoring.
- Not affiliated with Binance. Built on BNB Chain for exchanges, wallets, teams and AI agents.

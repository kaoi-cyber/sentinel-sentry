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

### Generate → Verify → Learn: Sentry learns from reviews

Real teams install real software, so a security agent that only ever freezes gets switched off. Sentry learns, with a human gate:

1. **Review.** On an alert you expected, click **That was me: teach Sentry**. This creates a *candidate* allow rule for that exact item (one startup item path, program or extension). Candidates allow nothing.
2. **Owner approves.** The owner signs the rule from the second device. This is a wallet signature, with no gas and no transaction.
3. **Durable rule.** The agent checks the signature itself before using a rule, because the rules file lives on the laptop and malware could edit it. A forged "approved" rule is ignored and flagged in red.
4. **On the record.** Every health report carries a hash of the approved rules, so the on-chain report shows which exceptions were active.

Making Sentry **stricter** (reject, revoke, "Suspicious") never needs a signature. Making it **looser** always does. The tripwire and clipboard checks **can never be allowed**.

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

### Phone alerts (Telegram)

The laptop may be the compromised device, so alerts also go to your phone:

1. In Telegram, message **@BotFather**, send `/newbot`, and copy the token it gives you.
2. Add `TELEGRAM_BOT_TOKEN=...` to `.env.local`. Never paste the token into a chat.
3. Open your new bot in Telegram and send it "hi".
4. Run `npm run telegram:setup`. It saves your chat id and sends a test alert. Then restart `npm run agent`.

Each alert arrives on your phone, followed by "Treasury guard FROZEN N s after detection" with the BscScan link, and "Laptop healthy again" after a review.

### Demo (3 minutes)

1. Turn **Voice alerts on**. The laptop is *Healthy* and the guard is *Open*. Click **Pay 0.005 tBNB**: it's sent. Click **Pay 0.02 tBNB**: it's held for the second device.
2. Run the harmless attack: `npm run demo:attack`. It writes a disabled startup item, swaps a copied address for a look-alike, then uses the bait key to move 0.0005 test BNB.
3. Sentry speaks each alert, sends it to your phone, and **freezes** the guard on-chain. Each alert shows how fast it happened ("Spotted 2.0 s after the change · Guard frozen on-chain 1.8 s after detection").
4. Click **Pay 0.005 tBNB** again: **blocked on-chain**, visible on BscScan.
5. Clean up with `npm run demo:cleanup`, click **Mark reviewed**, then **Unfreeze guard** from the owner wallet.
6. *(Learning loop, optional)* Run `npm run demo:attack -- --step persistence`, click **That was me: teach Sentry**, then **Owner approves** and sign. The alert clears and a healthy report goes on-chain. The same item no longer freezes the guard.

### Tests

```bash
npm run check:rules            # 37 checks: detection rules + learning loop
# start the local chain in another terminal:
npx ganache@7.9.2 --port 8547 --chain.chainId 1337 --wallet.deterministic
npm run check:contract         # 22 example-based contract checks
npm run check:properties       # property-based: hundreds of random actions, 9 rules that must always hold
npm run check:mutants          # plants 4 deliberate bugs; the property tests must catch every one
```

**Property-based tests** fire random sequences of payments, reports, freezes, approvals and time jumps, from random callers. After every step they check that:
- no money leaves while frozen;
- every outflow is a recorded payment;
- direct payments stay within limits and need a fresh healthy report;
- held requests are paid at most once, and only by the owner;
- only the owner can unfreeze.

A failing run prints its seed so it can be replayed exactly (`npm run check:properties -- 500 <seed>`).

**Mutation testing** checks the tests themselves. It deploys versions of the contract with a planted bug (the freeze ignored, a limit ignored, anyone can unfreeze) and confirms the property tests catch each one. Current score: 4/4.

To rehearse the whole flow on the local chain, prefix the commands with `SENTRY_CHAIN=local`. Use `npm run owner -- unfreeze | approve <id> | approve-rule <rule-id>` instead of the browser wallet.

## Honest limits (and the roadmap)

- **The agent runs on the laptop it protects.** Malware with full control could try to fake healthy reports. A production version signs reports with a hardware-protected key (Secure Enclave / TPM) and pairs them with a server-side check. The tripwire still works even then, because it's observed on-chain, not on the laptop.
- **It's a hackathon prototype.** It's macOS-only and has five checks. It complements endpoint security; it doesn't replace it.
- Next steps: Windows/Linux agents, signed reports, Telegram/Slack alerts, guard support for BEP-20 tokens and multiple laptops, and EIP-7702 delegation monitoring.
- Not affiliated with Binance. Built on BNB Chain for exchanges, wallets, teams and AI agents.

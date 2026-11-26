# Sentry

**The AI co-signer for your multisig. Three hacked laptops can't move the money.**

Sentry joins your Safe multisig as a participant with a **veto that is enforced on-chain**. When the human signers approve a transaction, Sentry:
- decodes the **raw transaction** itself instead of trusting their screens;
- checks it against your rules, the health of the signers' laptops, and a database of real hacks;
- leaves the final call to the Safe's guard contract, which **refuses anything Sentry hasn't approved**.

Built on BNB Chain at BNB Bangkok 2026 (Developer Track, on-chain AI agents), as the follow-up to Sentinel Voice.

## For judges: test Sentry in 1 minute

No wallet, test BNB or install needed. Open the public demo link (see the submission), then:

1. **Click a transaction.** Start with *Normal payment to a contact*, then any attack replay (Bybit-style, WazirX-style, Radiant-style, drainer, address poisoning, compromised laptop). Two of three signers approve what their screen shows.
2. **Read Sentry's decision.** Each card shows what the signers saw vs. what the raw transaction really does, the rule that fired, the real incident it matches, and similar incidents from the live hack feed.
3. **Click "Execute on the Safe".** The normal payment executes on BNB testnet; attacks are refused **on-chain** by the guard. Every step links to BscScan.
4. **Test your own transaction.** Paste any target, amount, calldata and operation, or pick an example (*Send to a stranger*, *Unlimited approval*, *Hidden delegatecall*, *Ownership transfer*, *Screen ≠ signature*). This is **check-only**: nothing is signed or sent.

On-chain proof (BNB Smart Chain testnet): the [Safe](https://testnet.bscscan.com/address/0xcbd202DDD1aBF0A4C2066B277232b4e9bF193d11) and its [Sentry guard](https://testnet.bscscan.com/address/0x8a13a97e89663b694568fa99151884fc35bfac6d).

## Why

The biggest crypto losses of recent years didn't come from broken cryptography. They came from **trusted people approving what their compromised devices showed them**:

| Incident | What happened | Sentry rule that catches the pattern |
| --- | --- | --- |
| **Bybit** (Feb 2025, ≈$1.5B) | Signers saw a routine transfer but signed a hidden delegatecall that replaced the wallet's logic | `MS_DELEGATECALL`, also refused by the guard contract itself |
| **WazirX** (Jul 2024, ≈$230M) | The payload signed was not the one shown | `MS_HASH_MISMATCH` + `MS_SAFE_ADMIN` |
| **Radiant** (Oct 2024, ≈$50M) | Malware on several signers' devices turned the signatures into an ownership transfer | `MS_HASH_MISMATCH` + `MS_OWNERSHIP_TRANSFER` |
| **Exchange hot wallet** (Oct 2026, ≈$6.3B reported) | Public reporting traces it to malware on one engineer's laptop that submitted routine-looking withdrawals | `MS_DEVICE_UNHEALTHY` (signer laptop health) |

In every case more humans approving didn't help, because each human trusted their own screen. Sentry is the participant whose screen can't be faked: it reads the transaction from its raw bytes.

## How it works

```
 Signer laptops (2 of 3 sign)            Sentry agent                     BNB Chain
┌───────────────────────────┐   proposal  ┌──────────────────────────┐   ┌────────────────────────────┐
│ "Send 0.002 tBNB" on screen├────────────▶ decode raw tx + own hash │   │ Safe v1.4.1 (2-of-3)       │
│ (screen may be lying)     │             │ rules + hack database    │   │   └ guard: SentrySafeGuard │
└─────────────┬─────────────┘             │ signer-laptop health     │   │      • no delegatecall to  │
              │ device health             │ learned hack patterns    │   │        unknown code, ever  │
┌─────────────▼─────────────┐             └────────────┬─────────────┘   │      • needs Sentry's      │
│ Sentry agent on each      │  approveTx / flagTx      └──────────────────▶        approval of the     │
│ laptop: tripwire wallet,  │                                             │        exact tx hash       │
│ startup items, clipboard… │      owners: override only after a public delay ─▶ (humans keep final say)│
└───────────────────────────┘                                             └────────────────────────────┘
```

- **`SentrySafeGuard`** is attached to a real Safe (official **Safe v1.4.1** contracts, unmodified) with `setGuard`. Before any Safe transaction executes:
  1. **delegatecall to unknown code is refused**, with no exceptions. This is the Bybit pattern.
  2. the exact Safe transaction hash must be **approved by the Sentry agent**. Sentry recomputes that hash from the raw fields, so a swapped payload (WazirX, Radiant) is caught.
- **Humans keep the final say, never silently.** If Sentry is wrong or offline, any Safe owner can request an override. It only works after a **public delay**, and the delegatecall rule can never be overridden.
- **The co-signer check** (`src/lib/multisig/check.ts`) covers:
  - hash mismatch, delegatecall, Safe owner/threshold/module/guard changes;
  - `transferOwnership`/upgrades, unlimited approvals, `setApprovalForAll`;
  - look-alike recipients (address poisoning);
  - **signer-laptop health**.

  Every finding cites the incident it comes from.
- **Security, not spending control.** Sentry asks "is this transaction safe?", not "who may we pay?". A **new recipient** or an **unusually large amount** only adds a *warning*: Sentry still co-signs and tells the signers to double-check. Teams that want allowlist-only payments and hard limits can turn on strict treasury policy (`SENTRY_STRICT_POLICY=1`).
- **The hack database** (`src/lib/multisig/incidents.ts`) has 6 real incidents mapped to rules, plus a simplified replay of each pattern against the test Safe.
- **Learning new hacks, with a human gate:**
  1. A reported hack becomes a draft pattern (its function selector or target).
  2. The pattern is **tested automatically**: it must catch the hack, with 0 false alarms on a set of normal transactions.
  3. It needs the **owner's signature** before it's used. A forged approval is refused and flagged.

  Sentry never rewrites its own rules alone, so fake hack reports can't switch protection off. The demo shows a copycat attack passing *before* learning and refused *after*.
- **Why rules decide and not an AI model:** an AI that can be fooled by a crafted transaction shouldn't hold a veto over a treasury. Sentry's decisions are deterministic and explainable. Its intelligence is in decoding, cross-checking device health, and learning new attack patterns under human control.

The three Safe signers in the demo are throwaway testnet keys standing in for three team members' laptops.

## Always up to date: live hack feed + retrieval

- **Live hack feed.** Sentry pulls the public [DeFiLlama hacks dataset](https://defillama.com/hacks) (1,300+ incidents, free, no key) every 6 hours, with a committed snapshot (`data/hack-feed-snapshot.json`, refresh with `npm run hacks:sync`) as an offline fallback.
- **Retrieval on every decision.** Each Sentry finding maps to real attack techniques (`src/lib/hacks/feed.ts`). For example:
  - a delegatecall maps to "Delegatecall Hijack" and "Signer Phishing";
  - an unhealthy laptop maps to "Malware" and "Hot Wallet Key Compromised".

  Every decision card then shows the most similar real incidents, such as Bybit, or the Binance CEX breach for the compromised-laptop case.
- **Retrieval informs, rules decide.** The feed adds context and evidence but can never approve a transaction, so a wrong or poisoned feed entry is harmless. New *blocking* patterns still go through draft → automatic test → owner signature.

## Sentry as an MCP server (for AI agents)

AI agents increasingly hold wallets and propose transactions, and they can be tricked just like a human by a fake screen. `npm run mcp` starts Sentry as an [MCP](https://modelcontextprotocol.io) server, so any agent or assistant can ask Sentry before signing:

| Tool | What it does |
| --- | --- |
| `check_safe_transaction` | Verdict, reasons, matching incidents and similar real hacks for a proposed Safe transaction (also detects a swapped payload via `shown_*`) |
| `search_hacks` | Search the live hack feed by protocol, technique or chain |
| `latest_hacks` | Newest incidents, optionally for one chain (e.g. BSC) |
| `sentry_status` | The protected Safe, its guard, signer-laptop health, feed freshness |

All tools are **read-only**. They advise; on-chain, only the Sentry agent holding the guard key approves. Add Sentry to Claude Code:

```bash
claude mcp add sentry -- npx tsx /path/to/sentinel-sentry/scripts/mcp-server.ts
```

## Signer laptops: device health (`/laptop`)

A routine-looking transaction from a compromised laptop is how the exchange hot-wallet breach worked. So a Sentry agent also runs **on each signer's laptop**, and its health report feeds every co-signing decision. The same agent also protects a simple hot-wallet treasury (`SentryGuard`) that freezes when the laptop looks compromised:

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

- **Stolen secrets announce themselves.** A bait "hot wallet backup" sits on the laptop. No honest person or program touches it, so the moment it's used on-chain, Sentry knows the laptop's files were read.
- **Proof on-chain.** Every health report hash, freeze, payment and refusal is an event on BNB Chain.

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

Needs macOS, Node 20+, and a browser wallet extension (MetaMask, Binance Web3 Wallet, Trust Wallet, Rabby…) on BSC testnet. This wallet is the owner's "second device": it is the only thing that can unfreeze, approve held payments, or approve new rules and hack patterns.

```bash
npm install
npm run setup -- --owner 0xYOUR_WALLET_ADDRESS   # creates throwaway testnet wallets + the bait file
```

1. Send ~0.1 test BNB from the [BNB Chain testnet faucet](https://www.bnbchain.org/en/testnet-faucet) to the **reporter** address that setup prints.
2. `npm run deploy` deploys the laptop treasury guard (`SentryGuard`).
3. `npm run deploy:multisig` deploys the official Safe v1.4.1 contracts, a 2-of-3 Safe and `SentrySafeGuard`, and attaches the guard.
4. Start the agent and keep it running: `npm run agent`. It watches the laptop **and** co-signs Safe transactions.
5. Start the dashboard in another terminal (`npm run dev`) and open http://localhost:3000.

Optional: put an `ELEVENLABS_API_KEY` in `.env.local` for ElevenLabs voice alerts. The browser voice is used otherwise.

### Public demo (hosted, e.g. Vercel)

With `PUBLIC_DEMO=1`, the website itself plays the co-signer:
- It uses the same rules, the same Safe and the same `SentrySafeGuard` on BNB testnet, and records each decision on-chain inside the request.
- Nothing is stored on the server: each visitor's decisions live in their own browser.
- Learned hack patterns only count with the owner's signature, which the server verifies.
- Laptop features (the agent, withdrawals, "Mark reviewed") are switched off, because they run on the signer's own machine.
- Actions that spend test BNB are rate-limited per visitor.

Environment variables on the host:
- `PUBLIC_DEMO=1`
- `REPORTER_KEY` (Sentry's testnet key)
- `SAFE_OWNER_KEYS` (the three testnet signer keys)

The deployed addresses come from `deployments/bscTestnet*.json`.

### Phone alerts (Telegram)

The laptop may be the compromised device, so alerts also go to your phone:

1. In Telegram, message **@BotFather**, send `/newbot`, and copy the token it gives you.
2. Add `TELEGRAM_BOT_TOKEN=...` to `.env.local`. Never paste the token into a chat.
3. Open your new bot in Telegram and send it "hi".
4. Run `npm run telegram:setup`. It saves your chat id and sends a test alert. Then restart `npm run agent`.

Each alert arrives on your phone, followed by "Treasury guard FROZEN N s after detection" with the BscScan link, and "Laptop healthy again" after a review.

### Demo (3 minutes)

1. **Co-signer (home page).** Click **Normal payment to a known contact**: Sentry co-signs, then **Execute on the Safe** succeeds.
2. Click **Bybit-style: hidden delegatecall**. The signers' screen said "routine transfer", but Sentry decodes a DELEGATECALL, refuses, and cites Bybit. **Execute** is refused on-chain by the guard, and no override is possible.
3. Click **WazirX-style** and **Radiant-style**: Sentry's own hash doesn't match what the signers saw, so both are refused.
4. **Learning a new hack.** **Copycat** passes at first. Fill **Report hack** (prefilled with a fictional example): the draft pattern passes its automatic test, and the owner signs it in the wallet. Send **Copycat** again: refused, citing the new incident.
5. **Device health.** Run `npm run demo:attack -- --step persistence`. On **Signer laptops** the agent raises an alert and freezes the hot-wallet guard. Back on the co-signer page, **Normal-looking payment from a compromised laptop** is refused. Clean up with `npm run demo:cleanup`, **Mark reviewed**, and **Unfreeze guard** from the owner wallet.

Extra demos on the **Signer laptops** page:
- the full harmless attack (`npm run demo:attack`: startup item, clipboard swap, tripwire);
- voice and phone alerts;
- the time-to-freeze badges;
- the "That was me: teach Sentry" learning loop.

### Tests

```bash
npm run check:rules            # 37 checks: detection rules + learning loop
# start the local chain in another terminal:
npx ganache@7.9.2 --port 8547 --chain.chainId 1337 --wallet.deterministic
npm run check:contract         # 22 example-based contract checks
npm run check:properties       # property-based: hundreds of random actions, 9 rules that must always hold
npm run check:mutants          # plants 4 deliberate bugs; the property tests must catch every one
npm run check:multisig         # every hack replay blocked + cited, normal payment co-signed, learning loop, hack-feed retrieval
npm run check:mcp              # starts the MCP server like an AI client and calls every tool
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
- **The laptop agent is a hackathon prototype.** It's macOS-only and has five checks. It complements endpoint security; it doesn't replace it.
- Next steps: Windows/Linux agents, signed reports, Telegram/Slack alerts, guard support for BEP-20 tokens and multiple laptops, and EIP-7702 delegation monitoring.
- **Multisig:** tested end to end on a local chain against the real Safe contracts. Not yet connected to the Safe{Wallet} web app or Safe's transaction service. The signers in the demo are server-held testnet keys; real signers would use their own wallets.
- Safe contracts: `@safe-global/safe-contracts@1.4.1` (LGPL-3.0), used as unmodified bytecode in `src/lib/multisig/safe-artifacts.json`.
- Not affiliated with Binance or Safe. Built on BNB Chain for exchanges, wallets, teams and AI agents.

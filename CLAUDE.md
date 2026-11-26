# Sentry

BNB Bangkok 2026 hackathon project (Developer Track, on-chain AI agents). Follow-up to Sentinel Voice. The owner is a coding beginner — explain decisions simply. Submission deadline: 09:00 Nov 27 2026, Bangkok time (HackQuest).

## Idea
Main product: **Sentry, the AI co-signer for your multisig** (home page `/`). Sentry joins a Safe as a participant with an on-chain veto (SentrySafeGuard): decodes the raw tx, recomputes its hash, checks rules + hack database + signer-laptop health + owner-approved learned patterns. Humans keep the final say via override after a public delay (never for delegatecall to unknown code).
Supporting feature: **Signer laptops** (`/laptop`): the agent on each signer laptop (tripwire wallet, startup items, clipboard, unsigned programs, extensions) feeds device health into co-signing and also freezes a simple hot-wallet treasury (SentryGuard).

## Layout
- `contracts/SentryGuard.sol` → `npm run compile:contract` → `src/lib/chain/guard-artifact.json`. Roles: owner (2nd device), operator (laptop ops wallet), reporter (agent), tripwire. Refusals emit events instead of reverting.
- `src/lib/sentry/rules.ts`: deterministic rules + explanations + health report (`sentry-health-1.0`, SHA-256 on-chain).
- `scripts/agent.ts`: the agent (tripwire, LaunchAgents, clipboard addresses only, unsigned programs online, browser extensions). Writes `.sentry/state.json`; "Mark reviewed" = `.sentry/resolve.json`.
- `scripts/setup.ts` (generates testnet keys into `.env.local`, bait file `~/.sentry-demo/hot-wallet-backup.env`), `deploy.ts`, `demo-attack.ts` (harmless), `owner.ts` (local chain only).
- Learning loop (Generate → Verify → Learn): `src/lib/sentry/learning.ts`. "That was me" → candidate rule → owner signs `approvalMessage()` → approved. Agent AND server re-verify the signature against the guard owner; forged rules are ignored/flagged. Tripwire + clipboard rules are never learnable. Store: `.sentry/learning.json`; rules hash goes in every health report (`sentry-health-1.1`).
- Phone alerts: `src/lib/sentry/telegram.ts` (team's own bot; TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID in .env.local; `npm run telegram:setup`; TELEGRAM_API_BASE overrides the API for tests). Findings carry occurredAt / frozenAt / freezeTx / phone for the "time to freeze" badges.
- Multisig co-signer (`/multisig`): `contracts/SentrySafeGuard.sol` (Safe v1.4.1 Guard; hash via safe.getTransactionHash(nonce-1); delegatecall only to allowlisted MultiSendCallOnly; agent approveTx/flagTx; owner requestOverride + public delay; compiled with viaIR). Official Safe bytecode in `src/lib/multisig/safe-artifacts.json` (LGPL). `src/lib/multisig/`: safe.ts (EIP-712 hash), check.ts (rules MS_*), incidents.ts (hack DB + scenarios, replays are simplified re-enactments), learnedPatterns.ts (draft → auto-test vs benign corpus → owner signature), server.ts. Agent `coSign()` in scripts/agent.ts. API `src/app/api/multisig`. Deploy: `npm run deploy:multisig` (SAFE_OWNER_KEYS = 3 testnet signer keys). Local owner: `npm run owner -- approve-hack <id>`.
- Public demo (`PUBLIC_DEMO=1`, for Vercel): `src/lib/multisig/publicDemo.ts` + `src/app/api/public` — stateless co-signer (check + approveTx/flagTx inside the request), visitor state in localStorage (`sentry-public-demo-v1`), learned patterns verified by owner signature server-side, laptop routes return 403, per-IP rate limit. Env: PUBLIC_DEMO, REPORTER_KEY, SAFE_OWNER_KEYS.
- Co-signer severity: security signals block (critical/high); MS_UNKNOWN_RECIPIENT and MS_OVER_LIMIT are medium warnings (co-signed) unless SENTRY_STRICT_POLICY=1 / strictPolicy. Look-alike recipients always block.
- Live hack feed: `src/lib/hacks/feed.ts` (DeFiLlama api.llama.fi/hacks, 6 h cache in memory + .sentry/hack-feed.json, fallback `data/hack-feed-snapshot.json` via `npm run hacks:sync`). `similarHacks()` maps MS_* rules → techniques; retrieval only informs, never decides. Attached as `similar` on decisions and `feed` in status.
- MCP server: `scripts/mcp-server.ts` (`npm run mcp`, stdio; tools check_safe_transaction, search_hacks, latest_hacks, sentry_status — all read-only). Test: `npm run check:mcp`.
- Product name is "Sentry" (renamed from Sentinel Sentry; the deployed .sol files keep the old name in comments so bytecode matches). Note: Sentry.io is an unrelated existing product.
- UI theme: strictly BNB palette (black/grey/white/yellow #F0B90B), no red/green: danger = yellow + caution-tape stripes (`.caution-edge`), safe = white + icon. Backdrops: Sentinel Voice photos in grayscale with a yellow tint (`Shell.tsx`). Own shield mark — no Binance logo or wordmark.
- Dashboard: `src/components/Dashboard.tsx` (how-it-works strip, status, alerts, learned rules, checks, laptop/owner panels); API `src/app/api/{status,withdraw,resolve,speak,learn}`.
- Property tests: `scripts/check-properties.ts` (seeded random actions, 9 invariants), `scripts/check-mutants.ts` (4 planted bugs must all be caught).
- Chain: `SENTRY_CHAIN=bscTestnet` (default) or `local` (ganache port 8547, chainId 1337). `SENTRY_ENV_FILE` / `SENTRY_STATE_DIR` / `SENTRY_BAIT_FILE` override paths for rehearsals.

## Rules
- Testnet keys only, generated locally, never printed or pasted in chat. The owner's real wallet signs in the browser; never handle its key.
- Never collect keystrokes, screens, browsing, file contents, or non-address clipboard text.
- Don't claim to protect Binance accounts or imply affiliation. Never show crypto price falls.
- Checks: `npm run check:rules`, `npm run check:contract`, `npm run check:properties`, `npm run check:mutants` (last three need ganache), `npm run typecheck`, `npm run lint`.
- Ideas borrowed from AWS's AI-DLC v2 deck (learning loop, property-based testing). The deck is marked confidential: never copy it or quote it in the repo.

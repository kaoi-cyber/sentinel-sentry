# Sentinel Sentry

BNB Bangkok 2026 hackathon project (Developer Track, on-chain AI agents). Follow-up to Sentinel Voice. The owner is a coding beginner — explain decisions simply. Submission deadline: 09:00 Nov 27 2026, Bangkok time (HackQuest).

## Idea
A work laptop alone can't move the money. Agent on the laptop watches security signals, a bait "tripwire" wallet catches stolen secrets on-chain, and the SentryGuard contract freezes withdrawals when the laptop is unhealthy. Owner's second device approves big payments and unfreezes.

## Layout
- `contracts/SentryGuard.sol` → `npm run compile:contract` → `src/lib/chain/guard-artifact.json`. Roles: owner (2nd device), operator (laptop ops wallet), reporter (agent), tripwire. Refusals emit events instead of reverting.
- `src/lib/sentry/rules.ts`: deterministic rules + explanations + health report (`sentry-health-1.0`, SHA-256 on-chain).
- `scripts/agent.ts`: the agent (tripwire, LaunchAgents, clipboard addresses only, unsigned programs online, browser extensions). Writes `.sentry/state.json`; "Mark reviewed" = `.sentry/resolve.json`.
- `scripts/setup.ts` (generates testnet keys into `.env.local`, bait file `~/.sentry-demo/hot-wallet-backup.env`), `deploy.ts`, `demo-attack.ts` (harmless), `owner.ts` (local chain only).
- Learning loop (Generate → Verify → Learn): `src/lib/sentry/learning.ts`. "That was me" → candidate rule → owner signs `approvalMessage()` → approved. Agent AND server re-verify the signature against the guard owner; forged rules are ignored/flagged. Tripwire + clipboard rules are never learnable. Store: `.sentry/learning.json`; rules hash goes in every health report (`sentry-health-1.1`).
- Phone alerts: `src/lib/sentry/telegram.ts` (team's own bot; TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID in .env.local; `npm run telegram:setup`; TELEGRAM_API_BASE overrides the API for tests). Findings carry occurredAt / frozenAt / freezeTx / phone for the "time to freeze" badges.
- UI theme: BNB Chain black + yellow (`--color-bnb` #F0B90B) in `globals.css`; orange for warnings. Colours only — no Binance logo or wordmark.
- Dashboard: `src/components/Dashboard.tsx` (how-it-works strip, status, alerts, learned rules, checks, laptop/owner panels); API `src/app/api/{status,withdraw,resolve,speak,learn}`.
- Property tests: `scripts/check-properties.ts` (seeded random actions, 9 invariants), `scripts/check-mutants.ts` (4 planted bugs must all be caught).
- Chain: `SENTRY_CHAIN=bscTestnet` (default) or `local` (ganache port 8547, chainId 1337). `SENTRY_ENV_FILE` / `SENTRY_STATE_DIR` / `SENTRY_BAIT_FILE` override paths for rehearsals.

## Rules
- Testnet keys only, generated locally, never printed or pasted in chat. The owner's real wallet signs in the browser; never handle its key.
- Never collect keystrokes, screens, browsing, file contents, or non-address clipboard text.
- Don't claim to protect Binance accounts or imply affiliation. Never show crypto price falls.
- Checks: `npm run check:rules`, `npm run check:contract`, `npm run check:properties`, `npm run check:mutants` (last three need ganache), `npm run typecheck`, `npm run lint`.
- Ideas borrowed from AWS's AI-DLC v2 deck (learning loop, property-based testing). The deck is marked confidential: never copy it or quote it in the repo.

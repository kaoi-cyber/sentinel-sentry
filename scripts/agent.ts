// Sentinel Sentry — the agent that runs on the work laptop.  npm run agent
//
// It watches a few precise security signals (never keystrokes, screens, files' contents or
// browsing), decides with fixed rules (src/lib/sentry/rules.ts) and acts on-chain:
//   healthy    → posts a signed health report hash to SentryGuard every few minutes
//   high/crit. → freezes SentryGuard and posts an unhealthy report, straight away
// The dashboard reads .sentry/state.json, which this agent keeps up to date.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { recoverMessageAddress, type Address, type Hex } from "viem";
import { chainName, explorerTx, GUARD_ABI, loadDeployment, publicClient, walletFor } from "../src/lib/chain/config";
import { checkSafeTx } from "../src/lib/multisig/check";
import { INCIDENTS } from "../src/lib/multisig/incidents";
import { fromJson } from "../src/lib/multisig/safe";
import { activePatterns, loadMultisig, readProposals, readVerdicts, SAFE_GUARD_ABI, writeVerdicts } from "../src/lib/multisig/server";
import { alertMessage, frozenMessage, healthyMessage, sendTelegram, telegramConfigured } from "../src/lib/sentry/telegram";
import { allowedBy, approvalMessage, type LearnedRule, type LearningStore } from "../src/lib/sentry/learning";
import {
  buildReport,
  learnedRulesHash,
  checkClipboard,
  FREEZES,
  isHealthy,
  isSealedSystemPath,
  signatureTarget,
  makeFinding,
  newItems,
  reportHash,
  RULES,
  tripwireFired,
  type CheckId,
  type ClipboardMemory,
  type Finding,
  type RuleId,
  type TripwireState,
} from "../src/lib/sentry/rules";
import { LEARN_FILE, loadEnv, RESOLVE_FILE, ROOT, STATE_DIR, STATE_FILE } from "./env";

loadEnv();
const run = promisify(execFile);
const HOME = os.homedir();
const REPORT_EVERY_MS = Number(process.env.SENTRY_REPORT_EVERY_MS || 4 * 60_000);

const deployment = loadDeployment(ROOT);
if (!deployment) {
  console.error("No deployment found. Run `npm run setup` and `npm run deploy` first.");
  process.exit(1);
}
const GUARD = deployment.guard;
const TRIPWIRE = deployment.tripwire;
const pub = publicClient();
const reporter = walletFor("REPORTER_KEY");

// ------------------------------------------------------------------ state

type CheckState = { label: string; status: "ok" | "alert" | "off"; detail: string; lastRun: string | null };
type ChainAction = { kind: "report" | "freeze"; healthy?: boolean; hash?: Hex; reason?: string; txHash: Hex | null; explorer: string | null; at: string; error?: string };

const state = {
  schema: "sentry-agent-state-1.0",
  agent: { pid: process.pid, startedAt: new Date().toISOString(), lastTick: new Date().toISOString(), chain: chainName(), hostname: os.hostname(), guard: GUARD, tripwire: TRIPWIRE },
  checks: {
    tripwire: { label: "Tripwire wallet", status: "off", detail: "Starting…", lastRun: null },
    persistence: { label: "Startup items", status: "off", detail: "Starting…", lastRun: null },
    clipboard: { label: "Clipboard address swap", status: "off", detail: "Starting…", lastRun: null },
    network: { label: "Unsigned programs online", status: "off", detail: "Starting…", lastRun: null },
    extensions: { label: "Browser extensions", status: "off", detail: "Starting…", lastRun: null },
  } as Record<CheckId, CheckState>,
  findings: [] as Finding[],
  healthy: true,
  actions: [] as ChainAction[],
  phone: { enabled: telegramConfigured(), sent: 0, lastError: null as string | null },
  learning: { approved: 0, rulesHash: learnedRulesHash([]), invalidSignatures: 0, allowedEvents: 0 },
  lastError: null as string | null,
};

function save() {
  state.agent.lastTick = new Date().toISOString();
  state.healthy = isHealthy(state.findings);
  mkdirSync(STATE_DIR, { recursive: true });
  const tmp = STATE_FILE + ".tmp";
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, STATE_FILE);
}

function setCheck(id: CheckId, status: CheckState["status"], detail: string) {
  const c = state.checks[id];
  // A check that raised an unresolved finding stays in "alert".
  const open = state.findings.some((f) => f.check === id && !f.resolved && FREEZES[f.severity]);
  c.status = open ? "alert" : status;
  c.detail = detail;
  c.lastRun = new Date().toISOString();
}

const log = (...a: unknown[]) => console.log(new Date().toLocaleTimeString(), ...a);

// ------------------------------------------------------------------ chain actions (one at a time)

let queue: Promise<unknown> = Promise.resolve();
function enqueue(task: () => Promise<void>) {
  queue = queue.then(task).catch((e) => {
    state.lastError = e instanceof Error ? e.message.split("\n")[0] : String(e);
    log("Chain error:", state.lastError);
    save();
  });
  return queue;
}

function checkStatuses() {
  return Object.fromEntries(Object.entries(state.checks).map(([k, v]) => [k, v.status])) as Record<CheckId, "ok" | "alert" | "off">;
}

function sendReport() {
  return enqueue(async () => {
    const report = buildReport({
      hostname: os.hostname(),
      platform: process.platform,
      checks: checkStatuses(),
      findings: state.findings,
      learnedRulesHash: learnedRulesHash(approvedRules),
      learnedRulesCount: approvedRules.length,
    });
    const hash = reportHash(report);
    mkdirSync(path.join(STATE_DIR, "reports"), { recursive: true });
    writeFileSync(path.join(STATE_DIR, "reports", `${hash}.json`), JSON.stringify(report, null, 2));
    const txHash = await reporter.writeContract({ address: GUARD, abi: GUARD_ABI, functionName: "reportHealth", args: [hash, report.healthy] });
    await pub.waitForTransactionReceipt({ hash: txHash });
    state.actions.unshift({ kind: "report", healthy: report.healthy, hash, txHash, explorer: explorerTx(txHash), at: new Date().toISOString() });
    state.actions = state.actions.slice(0, 30);
    state.lastError = null;
    lastReportAt = Date.now();
    log(`Health report on-chain: ${report.healthy ? "HEALTHY" : "UNHEALTHY"} ${hash.slice(0, 12)}…`);
    save();
  });
}

function freezeGuard(f: Finding) {
  const reason = RULES[f.rule].title;
  return enqueue(async () => {
    const frozen = (await pub.readContract({ address: GUARD, abi: GUARD_ABI, functionName: "frozen" })) as boolean;
    if (frozen) {
      f.alreadyFrozen = true;
      save();
      return;
    }
    const txHash = await reporter.writeContract({ address: GUARD, abi: GUARD_ABI, functionName: "freeze", args: [reason] });
    await pub.waitForTransactionReceipt({ hash: txHash });
    const now = new Date();
    f.frozenAt = now.toISOString();
    f.freezeTx = txHash;
    f.freezeExplorer = explorerTx(txHash);
    state.actions.unshift({ kind: "freeze", reason, txHash, explorer: f.freezeExplorer, at: f.frozenAt });
    const secs = (now.getTime() - new Date(f.at).getTime()) / 1000;
    log(`FROZE the guard ${secs.toFixed(1)}s after detection: ${reason}`);
    save();
    phone(frozenMessage(f, secs, f.freezeExplorer));
  });
}

// Phone alerts go out in order, without slowing down detection or freezing.
let phoneQueue: Promise<unknown> = Promise.resolve();
function phone(html: string, f?: Finding) {
  if (!state.phone.enabled) {
    if (f) f.phone = "off";
    return;
  }
  phoneQueue = phoneQueue.then(async () => {
    const r = await sendTelegram(html);
    if (r.ok) state.phone.sent++;
    else state.phone.lastError = r.error ?? "unknown error";
    if (f) f.phone = r.ok ? "sent" : "failed";
    save();
  });
}

let lastReportAt = 0;

// ------------------------------------------------------------------ learned rules (owner-signed)

// The learning file sits on this laptop, so malware could edit it. A rule only counts if it
// carries a valid signature from the guard's OWNER (the second device) over approvalMessage().
let approvedRules: LearnedRule[] = [];
const signatureOk = new Map<string, boolean>();

async function refreshLearnedRules(): Promise<boolean> {
  let store: LearningStore | null = null;
  try {
    store = existsSync(LEARN_FILE) ? (JSON.parse(readFileSync(LEARN_FILE, "utf8")) as LearningStore) : null;
  } catch {
    store = null;
  }
  const valid: LearnedRule[] = [];
  let invalid = 0;
  for (const r of store?.rules ?? []) {
    if (r.status !== "approved") continue;
    const key = `${r.id}|${r.rule}|${r.key}|${r.value}|${r.signature}`;
    if (!signatureOk.has(key)) {
      const ok = await recoverMessageAddress({ message: approvalMessage(r, GUARD), signature: (r.signature ?? "0x") as Hex })
        .then((a) => a.toLowerCase() === deployment!.owner.toLowerCase())
        .catch(() => false);
      signatureOk.set(key, ok);
    }
    if (signatureOk.get(key)) valid.push(r);
    else invalid++;
  }
  const changed = learnedRulesHash(valid) !== learnedRulesHash(approvedRules);
  approvedRules = valid;
  state.learning.approved = valid.length;
  state.learning.rulesHash = learnedRulesHash(valid);
  state.learning.invalidSignatures = invalid;
  return changed;
}

/** After a new rule is approved: clear open findings it covers, and report healthy if that was all. */
function applyLearnedRules() {
  const wasHealthy = isHealthy(state.findings);
  let cleared = 0;
  for (const f of state.findings) {
    if (f.resolved) continue;
    const r = allowedBy(approvedRules, f.rule, f.evidence);
    if (r) {
      f.resolved = true;
      f.allowedBy = r.id;
      cleared++;
    }
  }
  if (cleared) {
    log(`Owner-approved rule cleared ${cleared} alert(s).`);
    for (const id of Object.keys(state.checks) as CheckId[]) if (state.checks[id].status === "alert") setCheck(id, "ok", "Cleared by an owner-approved rule");
  }
  save();
  if (cleared && !wasHealthy && isHealthy(state.findings)) sendReport();
  else if (!cleared) sendReport(); // new rules hash → new report on-chain
}

function raise(rule: RuleId, evidence: Record<string, string>, occurredAt?: string) {
  const allow = allowedBy(approvedRules, rule, evidence);
  if (allow) {
    state.learning.allowedEvents++;
    log(`Allowed by owner-approved rule ${allow.id}: ${rule}`, evidence);
    return;
  }
  const f = makeFinding(rule, evidence);
  if (occurredAt) f.occurredAt = occurredAt;
  state.findings.unshift(f);
  state.findings = state.findings.slice(0, 50);
  log(`[${f.severity.toUpperCase()}] ${f.title}`, evidence);
  phone(alertMessage(f, os.hostname()), f);
  if (FREEZES[f.severity]) {
    state.checks[f.check].status = "alert";
    freezeGuard(f);
    sendReport();
  }
  save();
}

/** File creation time, so the dashboard can show how fast a change was spotted. */
function createdAt(p: string): string | undefined {
  try {
    return statSync(p).birthtime.toISOString();
  } catch {
    return undefined;
  }
}

// ------------------------------------------------------------------ collectors

const listDir = (dir: string): string[] => {
  try {
    return readdirSync(dir).map((n) => path.join(dir, n));
  } catch {
    return [];
  }
};

// 1. Startup items (macOS LaunchAgents / LaunchDaemons)
const STARTUP_DIRS = [path.join(HOME, "Library/LaunchAgents"), "/Library/LaunchAgents", "/Library/LaunchDaemons"];
const startupNow = () => STARTUP_DIRS.flatMap(listDir).filter((p) => p.endsWith(".plist"));
let startupBase = new Set<string>();

function checkPersistence() {
  const now = startupNow();
  for (const p of newItems(startupBase, now)) raise("NEW_STARTUP_ITEM", { path: p }, createdAt(p));
  // Track the current set, so an item that is removed and added back is checked again.
  startupBase = new Set(now);
  setCheck("persistence", "ok", `${now.length} startup items, none new`);
}

// 2. Browser extensions (Chrome, Brave, Edge, Arc profiles)
const BROWSER_ROOTS = [
  "Library/Application Support/Google/Chrome",
  "Library/Application Support/BraveSoftware/Brave-Browser",
  "Library/Application Support/Microsoft Edge",
  "Library/Application Support/Arc/User Data",
].map((p) => path.join(HOME, p));
const extensionsNow = () =>
  BROWSER_ROOTS.flatMap((root) => listDir(root).filter((p) => /\/(Default|Profile \d+)$/.test(p)).flatMap((profile) => listDir(path.join(profile, "Extensions")))).filter(
    (p) => /\/[a-p]{32}$/.test(p),
  );
let extensionBase = new Set<string>();

function checkExtensions() {
  const now = extensionsNow();
  for (const p of newItems(extensionBase, now)) {
    raise("NEW_BROWSER_EXTENSION", { id: path.basename(p), browser: p.split("/Application Support/")[1]?.split("/")[0] ?? "browser" }, createdAt(p));
  }
  extensionBase = new Set(now);
  setCheck("extensions", "ok", `${now.length} extensions known, none new`);
}

// 3. Clipboard — only wallet addresses are looked at; nothing else is stored.
let clip: ClipboardMemory = null;
let lastClipText = "";

async function checkClipboardOnce() {
  try {
    const { stdout } = await run("pbpaste", [], { timeout: 2000, maxBuffer: 1024 * 1024 });
    if (stdout === lastClipText) return setCheck("clipboard", "ok", clip ? `Watching last copied address ${clip.address.slice(0, 6)}…${clip.address.slice(-4)}` : "No wallet address copied yet");
    const before = clip;
    lastClipText = stdout;
    const r = checkClipboard(clip, stdout, Date.now());
    clip = r.memory;
    if (r.finding && before) raise(r.finding, { copied: before.address, now_in_clipboard: clip!.address });
    setCheck("clipboard", "ok", clip ? `Watching last copied address ${clip.address.slice(0, 6)}…${clip.address.slice(-4)}` : "No wallet address copied yet");
  } catch {
    setCheck("clipboard", "off", "Clipboard not available");
  }
}

// 4. Programs with internet connections that have no code signature
let networkBase = new Set<string>();
const signedCache = new Map<string, boolean>();

async function networkPrograms(): Promise<string[]> {
  const [{ stdout: lsof }, { stdout: ps }] = await Promise.all([
    run("lsof", ["-nP", "-iTCP", "-sTCP:ESTABLISHED", "-Fp"], { timeout: 8000, maxBuffer: 8 * 1024 * 1024 }).catch((e) => ({ stdout: e.stdout ?? "" })),
    run("ps", ["-axo", "pid=,comm="], { timeout: 5000, maxBuffer: 8 * 1024 * 1024 }),
  ]);
  const pids = new Set(lsof.split("\n").filter((l: string) => l.startsWith("p")).map((l: string) => l.slice(1)));
  const paths = new Set<string>();
  for (const line of ps.split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(.+)$/);
    if (m && pids.has(m[1]) && m[2].startsWith("/")) paths.add(m[2]);
  }
  return [...paths];
}

async function isSigned(p: string): Promise<boolean> {
  if (isSealedSystemPath(p)) return true;
  const target = signatureTarget(p);
  if (signedCache.has(target)) return signedCache.get(target)!;
  const ok = await run("codesign", ["-v", target], { timeout: 8000 }).then(() => true, () => false);
  signedCache.set(target, ok);
  return ok;
}

async function checkNetwork() {
  try {
    const now = await networkPrograms();
    for (const p of newItems(networkBase, now)) {
      networkBase.add(p);
      if (!(await isSigned(p))) raise("UNSIGNED_NETWORK", { program: p });
    }
    setCheck("network", "ok", `${now.length} programs online, all known or signed`);
  } catch {
    setCheck("network", "off", "Could not list network connections");
  }
}

// 5. Tripwire wallet on-chain
let tripBase: TripwireState | null = null;

async function tripwireState(): Promise<TripwireState> {
  const [nonce, balance] = await Promise.all([pub.getTransactionCount({ address: TRIPWIRE as Address }), pub.getBalance({ address: TRIPWIRE as Address })]);
  return { nonce, balance };
}

async function checkTripwire() {
  try {
    const now = await tripwireState();
    if (!tripBase) tripBase = now;
    if (tripwireFired(tripBase, now)) {
      const evidence = { wallet: TRIPWIRE, transactions_sent: String(now.nonce - tripBase.nonce), balance_wei_before: String(tripBase.balance), balance_wei_now: String(now.balance) };
      tripBase = now;
      raise("TRIPWIRE_USED", evidence);
    } else if (now.balance > tripBase.balance) tripBase = now;
    setCheck("tripwire", "ok", `Bait wallet ${TRIPWIRE.slice(0, 6)}…${TRIPWIRE.slice(-4)} untouched (${now.nonce} txs)`);
  } catch {
    setCheck("tripwire", "off", "Chain not reachable");
  }
}

// ------------------------------------------------------------------ baseline + resolve

async function baseline() {
  startupBase = new Set(startupNow());
  extensionBase = new Set(extensionsNow());
  networkBase = new Set(await networkPrograms().catch(() => []));
  tripBase = await tripwireState().catch(() => null);
  clip = null;
}

async function checkResolve() {
  if (!existsSync(RESOLVE_FILE)) return;
  rmSync(RESOLVE_FILE, { force: true });
  for (const f of state.findings) f.resolved = true;
  await baseline();
  for (const id of Object.keys(state.checks) as CheckId[]) setCheck(id, "ok", "Re-checked after review");
  log("Findings marked as reviewed. New baseline taken. Sending a healthy report.");
  save();
  sendReport();
  phone(healthyMessage(os.hostname()));
}

// ------------------------------------------------------------------ multisig co-signer

// Sentry is a participant in the Safe: the guard only lets a transaction through after Sentry
// approved its exact hash on-chain. Sentry decides with fixed rules + the hack database.
const multisig = loadMultisig(ROOT);
let coSigning = false;

async function coSign() {
  if (!multisig || coSigning) return;
  coSigning = true;
  try {
    const verdicts = readVerdicts(STATE_DIR);
    const todo = readProposals(STATE_DIR).filter((p) => !verdicts[p.id]);
    if (!todo.length) return;
    const { patterns } = await activePatterns(STATE_DIR, multisig.guard, deployment!.owner);
    for (const p of todo) {
      const result = checkSafeTx({
        chainId: pub.chain!.id,
        safe: multisig.safe,
        tx: fromJson(p.tx),
        shownHash: p.shownHash,
        contacts: multisig.contacts,
        perTxLimit: BigInt(multisig.perTxLimit),
        delegateAllowed: [multisig.multiSend],
        // The proposing laptop's health: this agent's own state (the demo can simulate a sick laptop).
        deviceHealthy: p.deviceHealthy && isHealthy(state.findings),
        patterns,
      });
      const approve = result.verdict === "approve";
      let onchain: { kind: "approveTx" | "flagTx"; txHash: Hex | null; explorer: string | null; error?: string };
      try {
        const reason = result.findings.map((f) => f.title).join("; ").slice(0, 180);
        const txHash = approve
          ? await reporter.writeContract({ address: multisig.guard, abi: SAFE_GUARD_ABI, functionName: "approveTx", args: [multisig.safe, result.safeTxHash] } as never)
          : await reporter.writeContract({ address: multisig.guard, abi: SAFE_GUARD_ABI, functionName: "flagTx", args: [multisig.safe, result.safeTxHash, reason] } as never);
        await pub.waitForTransactionReceipt({ hash: txHash });
        onchain = { kind: approve ? "approveTx" : "flagTx", txHash, explorer: explorerTx(txHash) };
      } catch (e) {
        onchain = { kind: approve ? "approveTx" : "flagTx", txHash: null, explorer: null, error: e instanceof Error ? e.message.split("\n")[0] : String(e) };
      }
      verdicts[p.id] = { ...result, proposalId: p.id, decidedAt: new Date().toISOString(), onchain };
      writeVerdicts(STATE_DIR, verdicts);
      log(`Multisig ${approve ? "CO-SIGNED" : "BLOCKED"}: ${p.title}${approve ? "" : ` — ${result.findings.map((f) => f.rule).join(", ")}`}`);
      if (!approve) {
        const cited = [...new Set(result.findings.flatMap((f) => f.incidents))]
          .map((id) => INCIDENTS.find((i) => i.id === id)?.name ?? patterns.find((x) => x.id === id)?.incidentName)
          .filter(Boolean);
        phone(
          [
            `🛑 <b>Sentry refused to co-sign a Safe transaction</b>`,
            `${p.signers.length} signers approved: "${p.shown}"`,
            `It actually does: <code>${result.summary.replace(/</g, "&lt;")}</code>`,
            "",
            ...result.findings.map((f) => `• ${f.title}`),
            cited.length ? `\nMatches: ${cited.join(", ")}` : "",
          ].join("\n"),
        );
      }
    }
  } finally {
    coSigning = false;
  }
}

// ------------------------------------------------------------------ main loop

async function main() {
  log(`Sentinel Sentry agent · chain ${chainName()} · guard ${GUARD}`);
  log("Watching: tripwire wallet, startup items, clipboard addresses, unsigned programs online, browser extensions.");
  log("Not watching: keystrokes, screen, file contents, browsing. Only addresses are read from the clipboard.");
  log(state.phone.enabled ? "Phone alerts: ON (Telegram)." : "Phone alerts: off — see `npm run telegram:setup`.");
  await refreshLearnedRules();
  await baseline();
  await Promise.all([checkTripwire(), checkNetwork()]);
  checkPersistence();
  checkExtensions();
  await checkClipboardOnce();
  save();
  sendReport();

  setInterval(checkClipboardOnce, 700);
  setInterval(() => {
    checkPersistence();
    checkExtensions();
    save();
  }, 2000);
  setInterval(() => checkTripwire().then(save), 3000);
  setInterval(() => checkNetwork().then(save), 6000);
  setInterval(() => checkResolve(), 1000);
  if (multisig) {
    log(`Multisig co-signer: ON for Safe ${multisig.safe} (guard ${multisig.guard}).`);
    setInterval(() => coSign().catch((e) => log("Co-sign error:", e instanceof Error ? e.message : e)), 1500);
  }
  setInterval(async () => {
    if (await refreshLearnedRules()) applyLearnedRules();
  }, 2000);
  setInterval(() => {
    if (isHealthy(state.findings) && Date.now() - lastReportAt > REPORT_EVERY_MS) sendReport();
  }, 10_000);
  setInterval(save, 2000);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

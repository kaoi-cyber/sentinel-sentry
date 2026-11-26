"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ChevronDown, ExternalLink, KeyRound, ShieldAlert, ShieldCheck } from "lucide-react";
import { encodeFunctionData, maxUint256, parseAbi } from "viem";
import type { CheckResult } from "@/lib/multisig/check";
import type { Incident } from "@/lib/multisig/incidents";
import type { LearnedIncident } from "@/lib/multisig/learnedPatterns";
import { patternApprovalMessage } from "@/lib/multisig/learnedPatterns";
import { connectOwner, friendlyError, signApproval } from "@/lib/client/ownerWallet";
import { Shell } from "./Shell";
import type { Hack, Similar } from "@/lib/hacks/feed";

type FeedSummary = { source: string; page: string; count: number; live: boolean; fetchedAt: string; latest: Hack[] };
const usd = (n: number | null) => (n == null ? "" : n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${Math.round(n / 1e3)}K`);
const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : "from snapshot";
};

type Verdict = CheckResult & { decidedAt: string; onchain: { kind: string; txHash: string | null; explorer: string | null; error?: string } | null };
type Execution = { ok: boolean; txHash: string | null; explorer: string | null; reason: string | null; at: string };
type Proposal = {
  id: string;
  tx?: { nonce: string };
  signatures?: string;
  safeTxHash?: string;
  scenario: string;
  title: string;
  shown: string;
  incident?: string;
  signers: string[];
  verdict: Verdict | null;
  similar?: Similar[];
  execution: Execution | null;
  stale: boolean;
  overrideAt: number | null;
};
type Status =
  | { ready: false }
  | {
      ready: true;
      mode?: "public";
      chain: string;
      safe: { address: string; explorer: string | null; owners: string[]; threshold: number; nonce: number; balance: string };
      guard: { address: string; explorer: string | null; sentinel: string; overrideDelay: number };
      devices: { online: boolean; healthy: boolean | null; hostname: string | null; openAlerts: number; phone: boolean; demo?: boolean };
      scenarios: { id: string; title: string; shown: string; incident?: string }[];
      incidents: Incident[];
      exampleHack: { name: string; date: string; summary: string; to: string; data: string; operation: string };
      feed?: FeedSummary;
      contacts?: string[];
      learned: LearnedIncident[];
      chainNow: number;
      proposals: Proposal[];
    };
type Ready = Extract<Status, { ready: true }>;

async function post(body: Record<string, unknown>, url = "/api/multisig") {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((x) => x.json());
  if (r.error) throw new Error(r.error);
  return r;
}

/** Runs an action. Locally the server keeps the state; in the public demo this browser does. */
type Run = (action: string, args?: Record<string, unknown>) => Promise<Record<string, unknown>>;

const STORE = "sentry-public-demo-v1";

export function MultisigView() {
  const [raw, setRaw] = useState<Status | null>(null);
  const [mine, setMine] = useState<{ proposals: Proposal[]; learned: LearnedIncident[] }>({ proposals: [], learned: [] });
  const refresh = useCallback(async () => {
    const r = (await fetch("/api/multisig", { cache: "no-store" }).then((x) => x.json()).catch(() => null)) as Status | null;
    if (r) setRaw(r);
  }, []);
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 1500);
    return () => clearInterval(t);
  }, [refresh]);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE) ?? "null");
      if (saved) setMine(saved);
    } catch {
      // ignore a broken saved state
    }
  }, []);
  const save = (next: typeof mine) => {
    setMine(next);
    localStorage.setItem(STORE, JSON.stringify(next));
  };

  const isPublic = raw?.ready && raw.mode === "public";
  const s: Status | null =
    raw && raw.ready && isPublic
      ? { ...raw, proposals: mine.proposals.map((p) => ({ ...p, stale: !p.execution?.ok && Number(p.tx?.nonce ?? 0) < raw.safe.nonce })), learned: mine.learned }
      : raw;

  const run: Run = async (action, args = {}) => {
    if (!isPublic) {
      const r = await post({ action, ...args });
      refresh();
      return r;
    }
    const api = (body: Record<string, unknown>) => post(body, "/api/public");
    switch (action) {
      case "propose": {
        const r = await api({ action, ...args, learned: mine.learned.filter((i) => i.status === "approved") });
        save({ ...mine, proposals: [r.proposal as Proposal, ...mine.proposals].slice(0, 12) });
        return r;
      }
      case "execute":
      case "override": {
        const p = mine.proposals.find((x) => x.id === args.id);
        const r = await api({ action, proposal: p });
        save({
          ...mine,
          proposals: mine.proposals.map((x) => (x.id !== args.id ? x : action === "execute" ? { ...x, execution: r.execution as Execution } : { ...x, overrideAt: r.overrideAt as number })),
        });
        return r;
      }
      case "report-hack": {
        const r = await api({ action, ...args });
        save({ ...mine, learned: [r.incident as LearnedIncident, ...mine.learned] });
        return r;
      }
      case "approve-hack": {
        const i = mine.learned.find((x) => x.id === args.id);
        const r = await api({ action, incident: i, signature: args.signature });
        save({ ...mine, learned: mine.learned.map((x) => (x.id === args.id ? (r.incident as LearnedIncident) : x)) });
        return r;
      }
      case "reject-hack": {
        save({ ...mine, learned: mine.learned.map((x) => (x.id === args.id ? { ...x, status: "rejected" as const } : x)) });
        return { ok: true };
      }
      default:
        throw new Error("Unknown action");
    }
  };

  if (!s) return <Shell><p className="text-muted">Loading…</p></Shell>;
  if (!s.ready)
    return (
      <Shell>
        <div className="card p-6">
          <h2 className="text-lg font-semibold">No multisig yet</h2>
          <p className="mt-2 text-muted">
            Run <code className="font-mono">npm run deploy:multisig</code>, then restart <code className="font-mono">npm run agent</code>.
          </p>
        </div>
      </Shell>
    );

  return (
    <Shell>
      <Hero s={s} />
      <JudgeGuide />
      <div className="mt-8 grid gap-6 lg:grid-cols-[340px_1fr]">
        <TryIt s={s} run={run} />
        <Decisions s={s} run={run} />
      </div>
      <TestYourOwn s={s} learned={s.learned} />
      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <HackDatabase s={s} />
        <LearnHack s={s} run={run} />
      </div>
    </Shell>
  );
}

// ------------------------------------------------------------------ hero

function Hero({ s }: { s: Ready }) {
  const d = s.devices;
  const refused = s.proposals.filter((p) => p.verdict?.verdict === "block").length;
  const laptop = d.demo ? "runs on the signer's own Mac" : !d.online ? "agent offline" : d.healthy ? "healthy" : `${d.openAlerts} alert${d.openAlerts === 1 ? "" : "s"}`;
  return (
    <section className="max-w-2xl pt-6">
      <a
        href={s.safe.explorer ?? undefined}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-2 rounded-full border border-bnb/40 bg-ink/60 px-3 py-1 text-xs text-bnb"
      >
        <span className="pulse-dot h-1.5 w-1.5 rounded-full bg-bnb" />
        {s.chain === "bscTestnet" ? "Live on BNB Chain testnet" : "Local test chain"} · Safe {s.safe.threshold}-of-{s.safe.owners.length}
        {s.safe.explorer && <ExternalLink size={11} />}
      </a>
      <h1 className="mt-4 text-4xl font-semibold leading-tight tracking-tight md:text-5xl">
        Three hacked laptops <span className="text-bnb">can&apos;t move the money.</span>
      </h1>
      <p className="mt-3 text-base text-muted md:text-lg">
        Sentry is a participant in your Safe multisig. It reads the raw transaction instead of trusting the signers&apos; screens, and the Safe refuses anything Sentry hasn&apos;t approved.
      </p>
      <div className="mt-5 flex flex-wrap gap-2 text-sm">
        <Link href="/laptop" className={`rounded-lg border px-3 py-1.5 ${d.online && !d.healthy ? "caution-edge border-bnb text-bnb" : "border-line bg-ink/50 text-muted hover:text-text"}`}>
          Signer laptops: <b className={d.demo || (d.online && d.healthy) ? "text-text" : "text-bnb"}>{laptop}</b>
        </Link>
        <span className="rounded-lg border border-line bg-ink/50 px-3 py-1.5 text-muted">
          Attacks refused: <b className="text-text">{refused}</b>
        </span>
        {s.feed && s.feed.count > 0 && (
          <a href={s.feed.page} target="_blank" rel="noreferrer" className="rounded-lg border border-line bg-ink/50 px-3 py-1.5 text-muted hover:text-text">
            Live hack feed: <b className="text-text">{s.feed.count.toLocaleString()}</b> incidents · latest <b className="text-text">{s.feed.latest[0]?.name}</b> ({s.feed.latest[0]?.date}) ·{" "}
            {s.feed.live ? `updated ${ago(s.feed.fetchedAt)}` : "offline snapshot"}
          </a>
        )}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ try it

function TryIt({ s, run }: { s: Ready; run: Run }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const incident = (id?: string) => s.incidents.find((i) => i.id === id);
  const propose = async (id: string) => {
    setBusy(id);
    setErr(null);
    try {
      await run("propose", { scenario: id });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
    setBusy(null);
  };
  const normal = s.scenarios.find((x) => x.id === "normal");
  const attacks = s.scenarios.filter((x) => x.id !== "normal");

  return (
    <section className="card h-fit p-5">
      <h2 className="font-semibold">Try it</h2>
      <p className="mt-1 text-xs text-muted">Two of three signers approve what their screen shows. Sentry decides.</p>
      {normal && (
        <button
          disabled={!!busy}
          onClick={() => propose(normal.id)}
          className="mt-4 w-full rounded-lg bg-bnb px-3 py-2.5 text-left text-sm font-semibold text-ink hover:bg-bnb-2 disabled:opacity-50"
        >
          {busy === normal.id ? "Signing…" : "Normal payment to a contact"}
        </button>
      )}
      <div className="mt-4 text-xs font-medium uppercase tracking-wide text-muted">Attack replays</div>
      <ul className="mt-2 divide-y divide-line/70 overflow-hidden rounded-lg border border-line">
        {attacks.map((a) => {
          const inc = incident(a.incident);
          return (
            <li key={a.id}>
              <button disabled={!!busy} onClick={() => propose(a.id)} className="w-full bg-ink/40 px-3 py-2.5 text-left text-sm hover:bg-bnb/10 disabled:opacity-50">
                <span className="block font-medium">{busy === a.id ? "Signing…" : a.title.split(":")[0]}</span>
                <span className="block text-xs text-muted">{inc ? `${inc.name} · ${inc.date}` : a.title.split(":")[1]?.trim() ?? a.shown}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="mt-3 text-[11px] text-muted">Replays are simplified re-enactments of each hack&apos;s pattern on this test Safe.</p>
      {err && <p className="mt-2 text-xs text-bnb">{err}</p>}
    </section>
  );
}

// ------------------------------------------------------------------ decisions

function Decisions({ s, run }: { s: Ready; run: Run }) {
  return (
    <section>
      <h2 className="mb-3 font-semibold">Sentry&apos;s decisions</h2>
      {s.proposals.length === 0 ? (
        <div className="card p-6 text-sm text-muted">Nothing yet. Pick a transaction on the left.</div>
      ) : (
        <ul className="space-y-3">
          {s.proposals.map((p) => (
            <DecisionCard key={p.id} p={p} s={s} run={run} />
          ))}
        </ul>
      )}
    </section>
  );
}

function DecisionCard({ p, s, run }: { p: Proposal; s: Ready; run: Run }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const v = p.verdict;
  const ex = p.execution;
  const blocked = v?.verdict === "block";
  const hardBlock = !!v?.findings.some((f) => f.rule === "MS_DELEGATECALL");
  const warnings = v?.findings.filter((f) => f.severity === "medium").length ?? 0;
  const waitLeft = p.overrideAt ? p.overrideAt - s.chainNow : null;
  const incidents = [...new Set(v?.findings.flatMap((f) => f.incidents) ?? [])].map((id) => s.incidents.find((i) => i.id === id)?.name ?? s.learned.find((i) => i.id === id)?.name ?? id);

  const act = async (action: "execute" | "override") => {
    setBusy(action);
    setMsg(null);
    try {
      await run(action, { id: p.id });
      if (action === "override") setMsg("Override requested on-chain. It only works after the public delay.");
    } catch (e) {
      setMsg(friendlyError(e));
    }
    setBusy(null);
  };

  return (
    <li className={`card slide-in overflow-hidden ${blocked ? "frozen-glow caution-edge" : ""}`}>
      <div className="p-4 pt-5">
        <div className="flex flex-wrap items-center gap-2">
          {!v ? (
            <span className="badge bg-surface-2 text-muted">Checking…</span>
          ) : blocked ? (
            <span className="badge bg-bnb text-ink">
              <ShieldAlert size={12} /> Refused
            </span>
          ) : (
            <span className="badge bg-text text-ink">
              <ShieldCheck size={12} /> Co-signed{warnings ? ` · ${warnings} warning${warnings > 1 ? "s" : ""}` : ""}
            </span>
          )}
          <span className="font-medium">{p.title.split(":")[0]}</span>
          <span className="ml-auto text-xs text-muted">{p.signers.length}/3 signed</span>
        </div>

        <div className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
          <div className="rounded-lg bg-ink/50 p-2.5">
            <div className="text-muted">Signers saw</div>
            <div className="mt-0.5 text-sm">“{p.shown}”</div>
          </div>
          <div className={`rounded-lg p-2.5 ${blocked ? "bg-bnb/10" : "bg-ink/50"}`}>
            <div className="text-muted">Sentry found</div>
            {!v ? (
              <div className="mt-0.5 text-sm text-muted">Decoding…</div>
            ) : v.findings.length === 0 ? (
              <div className="mt-0.5 text-sm">Matches what they saw. No security problem.</div>
            ) : (
              <ul className="mt-0.5 space-y-0.5 text-sm">
                {v.findings.map((f) => (
                  <li key={f.rule} title={f.explanation} className={f.severity === "critical" ? "font-semibold text-bnb" : f.severity === "medium" ? "text-muted" : ""}>
                    {f.severity === "medium" ? `Warning: ${f.title}` : f.title}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {incidents.length > 0 && <p className="mt-2 text-xs text-bnb">Same pattern as: {incidents.join(", ")}</p>}
        {!!p.similar?.length && (
          <div className="mt-2 rounded-lg border border-line/70 bg-ink/40 px-3 py-2 text-xs">
            <div className="text-muted">Similar real incidents (live feed)</div>
            <ul className="mt-1 space-y-0.5">
              {p.similar.map((h) => (
                <li key={h.id} title={h.description}>
                  <b>{h.name}</b> <span className="text-muted">· {h.date} · {usd(h.amountUsd)} · {h.technique}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {v && (
          <details className="mt-2 text-xs text-muted">
            <summary className="cursor-pointer select-none hover:text-text">Raw transaction</summary>
            <code className="mt-1 block break-all font-mono text-[11px] text-text">{v.summary}</code>
          </details>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          {ex?.ok ? (
            <span className="text-sm font-semibold">✓ Executed by the Safe</span>
          ) : p.stale ? (
            <span className="text-xs text-muted">Expired: the Safe has moved on.</span>
          ) : (
            <button
              disabled={!v || !!busy}
              onClick={() => act("execute")}
              className="rounded-lg bg-bnb px-3 py-1.5 text-xs font-semibold text-ink hover:bg-bnb-2 disabled:opacity-40"
            >
              {busy === "execute" ? "Executing…" : "Execute on the Safe"}
            </button>
          )}
          {blocked && !ex?.ok && !p.stale && !hardBlock && !p.overrideAt && (
            <button disabled={!!busy} onClick={() => act("override")} className="rounded-lg border border-line px-3 py-1.5 text-xs text-muted hover:text-text">
              Owners override
            </button>
          )}
          {blocked && hardBlock && <span className="text-xs text-muted">No override: the contract never allows this.</span>}
          {p.overrideAt && !hardBlock && !ex?.ok && (
            <span className="text-xs text-bnb">{waitLeft && waitLeft > 0 ? `Override possible in ${Math.ceil(waitLeft / 60)} min` : "Override delay passed"}</span>
          )}
          <span className="ml-auto flex gap-3 text-xs">
            {v?.onchain?.explorer && (
              <a href={v.onchain.explorer} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-muted hover:text-bnb">
                Sentry on-chain <ExternalLink size={11} />
              </a>
            )}
            {ex?.explorer && (
              <a href={ex.explorer} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-muted hover:text-bnb">
                Execution <ExternalLink size={11} />
              </a>
            )}
          </span>
        </div>
        {ex && !ex.ok && <p className="mt-2 rounded-lg border border-bnb/50 bg-bnb/10 px-3 py-2 text-xs text-bnb">Refused on-chain by the guard: {ex.reason}</p>}
        {msg && <p className="mt-2 text-xs text-muted">{msg}</p>}
      </div>
    </li>
  );
}

// ------------------------------------------------------------------ judge guide

function JudgeGuide() {
  const steps = [
    ["Click a transaction", "Start with “Normal payment”, then any attack replay. Two of three signers approve what their screen shows."],
    ["Read Sentry's decision", "What the signers saw vs. what the raw transaction really does, the rule that fired, and similar real hacks."],
    ["Execute on the Safe", "The normal payment executes on BNB testnet; attacks are refused on-chain by the guard. Every step has a BscScan link."],
    ["Test your own", "Paste any transaction below, or pick an example. Check-only: nothing is signed or sent."],
  ];
  return (
    <section className="card mt-6 p-4">
      <div className="text-xs font-semibold uppercase tracking-wide text-bnb">For judges · test Sentry in 1 minute · no wallet needed</div>
      <ol className="mt-3 grid gap-3 text-sm md:grid-cols-4">
        {steps.map(([t, d], i) => (
          <li key={t} className="flex gap-2.5">
            <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-bnb text-xs font-bold text-ink">{i + 1}</span>
            <span>
              <b>{t}</b>
              <span className="block text-xs text-muted">{d}</span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

// ------------------------------------------------------------------ test your own transaction (check-only)

type CustomResult = CheckResult & { similar: Similar[] };
const DEMO_ABI = parseAbi(["function approve(address spender, uint256 amount)", "function transferOwnership(address newOwner)"]);
const STRANGER = "0x1234567890123456789012345678901234567890";
const ATTACKER = "0x00000000000000000000000000000000000bad01";
const TOKEN = "0x0000000000000000000000000000000000070ce1";

function TestYourOwn({ s, learned }: { s: Ready; learned: LearnedIncident[] }) {
  const contact = s.contacts?.[0] ?? STRANGER;
  const blank = { to: "", amount: "", data: "", operation: "call", shownTo: "", shownAmount: "", shownData: "" };
  const [f, setF] = useState(blank);
  const [showScreen, setShowScreen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [r, setR] = useState<CustomResult | null>(null);

  const examples: { label: string; set: Partial<typeof blank>; screen?: boolean }[] = [
    { label: "Pay a known contact", set: { to: contact, amount: "0.002" } },
    { label: "Send to a stranger", set: { to: STRANGER, amount: "0.002" } },
    { label: "Unlimited approval", set: { to: TOKEN, data: encodeFunctionData({ abi: DEMO_ABI, functionName: "approve", args: [ATTACKER, maxUint256] }) } },
    { label: "Hidden delegatecall", set: { to: ATTACKER, operation: "delegatecall" } },
    { label: "Ownership transfer", set: { to: "0x00000000000000000000000000000000000c0de5", data: encodeFunctionData({ abi: DEMO_ABI, functionName: "transferOwnership", args: [ATTACKER] }) } },
    { label: "Screen ≠ signature", set: { to: contact, amount: "0.009", shownTo: contact, shownAmount: "0.0009" }, screen: true },
  ];

  const check = async () => {
    setBusy(true);
    setErr(null);
    setR(null);
    try {
      const body = { action: "check-custom", ...f, ...(showScreen ? {} : { shownTo: "", shownAmount: "", shownData: "" }) };
      const res = s.mode === "public" ? await post({ ...body, learned: learned.filter((i) => i.status === "approved") }, "/api/public") : await post(body);
      setR(res.result as CustomResult);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  };
  const input = "mt-0.5 w-full rounded-lg border border-line bg-ink px-2.5 py-1.5 font-mono text-xs text-text outline-none focus:border-bnb";
  const blocked = r?.verdict === "block";
  const names = [...new Set(r?.findings.flatMap((x) => x.incidents) ?? [])].map((id) => s.incidents.find((i) => i.id === id)?.name ?? s.learned.find((i) => i.id === id)?.name ?? id);

  return (
    <section className="card mt-6 p-5">
      <div className="flex flex-wrap items-baseline gap-2">
        <h2 className="font-semibold">Test your own transaction</h2>
        <span className="text-xs text-muted">Same rules as the co-signer · check-only, nothing is signed or sent</span>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {examples.map((e) => (
          <button
            key={e.label}
            onClick={() => {
              setF({ ...blank, ...e.set });
              setShowScreen(!!e.screen);
              setR(null);
              setErr(null);
            }}
            className="rounded-full border border-line px-3 py-1 text-xs text-muted hover:border-bnb hover:text-text"
          >
            {e.label}
          </button>
        ))}
      </div>
      <div className="mt-4 grid gap-6 lg:grid-cols-2">
        <div className="space-y-2 text-xs">
          <label className="block">
            <span className="text-muted">Target address</span>
            <input value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} placeholder="0x…" className={input} />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="text-muted">Amount (tBNB)</span>
              <input value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder="0" className={input} />
            </label>
            <label className="block">
              <span className="text-muted">Operation</span>
              <select value={f.operation} onChange={(e) => setF({ ...f, operation: e.target.value })} className={input}>
                <option value="call">call</option>
                <option value="delegatecall">delegatecall</option>
              </select>
            </label>
          </div>
          <label className="block">
            <span className="text-muted">Calldata (optional hex)</span>
            <input value={f.data} onChange={(e) => setF({ ...f, data: e.target.value })} placeholder="0x" className={input} />
          </label>
          <label className="flex items-center gap-2 pt-1 text-muted">
            <input type="checkbox" checked={showScreen} onChange={(e) => setShowScreen(e.target.checked)} className="accent-[#f0b90b]" />
            The signer&apos;s screen showed something different
          </label>
          {showScreen && (
            <div className="grid grid-cols-2 gap-2 rounded-lg border border-line/70 p-2">
              <label className="col-span-2 block">
                <span className="text-muted">Shown target</span>
                <input value={f.shownTo} onChange={(e) => setF({ ...f, shownTo: e.target.value })} placeholder="0x…" className={input} />
              </label>
              <label className="block">
                <span className="text-muted">Shown amount</span>
                <input value={f.shownAmount} onChange={(e) => setF({ ...f, shownAmount: e.target.value })} placeholder="0" className={input} />
              </label>
              <label className="block">
                <span className="text-muted">Shown calldata</span>
                <input value={f.shownData} onChange={(e) => setF({ ...f, shownData: e.target.value })} placeholder="0x" className={input} />
              </label>
            </div>
          )}
          <button disabled={busy || !f.to} onClick={check} className="mt-1 w-full rounded-lg bg-bnb px-3 py-2 text-sm font-semibold text-ink hover:bg-bnb-2 disabled:opacity-40">
            {busy ? "Sentry is checking…" : "Ask Sentry"}
          </button>
          {err && <p className="text-bnb">{err}</p>}
        </div>

        <div className={`rounded-xl border p-4 text-sm ${!r ? "border-dashed border-line text-muted" : blocked ? "caution-edge frozen-glow border-bnb pt-5" : "border-line"}`}>
          {!r ? (
            <p className="text-xs">Pick an example or type a transaction, then ask Sentry. The verdict appears here.</p>
          ) : (
            <>
              {blocked ? (
                <span className="badge bg-bnb text-ink">
                  <ShieldAlert size={12} /> Sentry would refuse
                </span>
              ) : (
                <span className="badge bg-text text-ink">
                  <ShieldCheck size={12} /> Sentry would co-sign{r.findings.length ? ` · ${r.findings.length} warning${r.findings.length > 1 ? "s" : ""}` : ""}
                </span>
              )}
              <code className="mt-2 block break-all font-mono text-[11px] text-text">{r.summary}</code>
              {r.findings.length === 0 ? (
                <p className="mt-2 text-xs text-muted">No security problem found: no risky operation, nothing hidden, no look-alike address.</p>
              ) : (
                <ul className="mt-2 space-y-1.5 text-xs">
                  {r.findings.map((x) => (
                    <li key={x.rule}>
                      <b className={x.severity === "critical" ? "text-bnb" : x.severity === "medium" ? "font-medium text-muted" : ""}>
                        {x.severity === "medium" ? `Warning: ${x.title}` : x.title}
                      </b>
                      <span className="block text-muted">{x.explanation}</span>
                    </li>
                  ))}
                </ul>
              )}
              {names.length > 0 && <p className="mt-2 text-xs text-bnb">Same pattern as: {names.join(", ")}</p>}
              {r.similar.length > 0 && (
                <p className="mt-1 text-xs text-muted">
                  Similar real incidents: {r.similar.map((h) => `${h.name} (${h.date})`).join(" · ")}
                </p>
              )}
              <p className="mt-3 text-[11px] text-muted">Check-only. In the real flow, the Safe&apos;s guard enforces this decision on-chain.</p>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ hack database (collapsed)

function Collapsible({ title, sub, children }: { title: string; sub: string; children: React.ReactNode }) {
  return (
    <details className="card group h-fit p-5">
      <summary className="flex cursor-pointer select-none list-none items-center gap-2">
        <span className="font-semibold">{title}</span>
        <span className="text-xs text-muted">{sub}</span>
        <ChevronDown size={16} className="ml-auto text-muted transition group-open:rotate-180" />
      </summary>
      <div className="mt-4">{children}</div>
    </details>
  );
}

function HackDatabase({ s }: { s: Ready }) {
  const learned = s.learned.filter((i) => i.status === "approved");
  return (
    <Collapsible title="Hack database" sub={`${s.incidents.length + learned.length} rules-mapped incidents${s.feed?.count ? ` + ${s.feed.count.toLocaleString()} in the live feed` : ""}`}>
      {s.feed && s.feed.count > 0 && (
        <div className="mb-4">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>Latest from the live feed ({s.feed.source})</span>
            <a href={s.feed.page} target="_blank" rel="noreferrer" className="hover:text-bnb">
              source ↗
            </a>
          </div>
          <ul className="mt-2 divide-y divide-line/60 rounded-lg bg-ink/50 text-xs">
            {s.feed.latest.map((h) => (
              <li key={h.id} className="flex justify-between gap-3 px-3 py-1.5" title={h.description}>
                <span>
                  <b>{h.name}</b> <span className="text-muted">· {h.technique}</span>
                </span>
                <span className="shrink-0 text-muted">
                  {h.date} · {h.chains.slice(0, 2).join(", ")} · {usd(h.amountUsd)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="mb-2 text-xs text-muted">Incidents mapped to Sentry&apos;s blocking rules</div>
      <ul className="space-y-2 text-xs">
        {s.incidents.map((i) => (
          <li key={i.id} className="rounded-lg bg-ink/50 px-3 py-2">
            <div className="flex justify-between gap-2">
              <b className="text-sm">{i.name}</b>
              <span className="text-muted">
                {i.date} · {i.loss}
              </span>
            </div>
            <p className="mt-1 text-muted">{i.summary}</p>
          </li>
        ))}
        {learned.map((i) => (
          <li key={i.id} className={`rounded-lg px-3 py-2 ${i.verified ? "bg-ink/50" : "caution-edge bg-bnb/10 pt-3"}`}>
            <div className="flex justify-between gap-2">
              <b className="text-sm">{i.name}</b>
              <span className={i.verified ? "text-muted" : "font-semibold text-bnb"}>{i.verified ? "learned · owner-signed" : "FORGED · ignored"}</span>
            </div>
            <p className="mt-1 text-muted">{i.summary}</p>
          </li>
        ))}
      </ul>
    </Collapsible>
  );
}

// ------------------------------------------------------------------ learn a new hack (collapsed)

function LearnHack({ s, run }: { s: Ready; run: Run }) {
  const [form, setForm] = useState(s.exampleHack);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [owner, setOwner] = useState<`0x${string}` | null>(null);
  const candidates = s.learned.filter((i) => i.status === "candidate");
  const local = s.chain !== "bscTestnet";

  const report = async () => {
    setBusy("report");
    setMsg(null);
    try {
      const r = await run("report-hack", { ...form });
      setMsg(r.approvable ? "Draft passed its automatic test. The owner can approve it below." : "Draft failed its automatic test, so it can't be approved.");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
    setBusy(null);
  };
  const approve = async (i: LearnedIncident) => {
    setBusy(i.id);
    setMsg(null);
    try {
      const account = owner ?? (await connectOwner());
      setOwner(account);
      const signature = await signApproval(account, patternApprovalMessage(i, s.guard.address));
      await run("approve-hack", { id: i.id, signature });
      setMsg("Approved with your signature. Sentry uses it from the next transaction.");
    } catch (e) {
      setMsg(friendlyError(e));
    }
    setBusy(null);
  };

  return (
    <Collapsible title="Learn a new hack" sub="draft → auto-test → owner signs">
      <p className="text-xs text-muted">Sentry never changes its own rules alone, so fake hack reports can&apos;t switch protection off.</p>
      <div className="mt-3 space-y-2 text-xs">
        {(["name", "to", "data"] as const).map((k) => (
          <label key={k} className="block">
            <span className="text-muted">{k === "to" ? "Target contract" : k === "data" ? "Transaction data" : "Name"}</span>
            <input
              value={form[k]}
              onChange={(e) => setForm({ ...form, [k]: e.target.value })}
              className="mt-0.5 w-full rounded-lg border border-line bg-ink px-2.5 py-1.5 font-mono text-[11px] text-text outline-none focus:border-bnb"
            />
          </label>
        ))}
        <button disabled={!!busy} onClick={report} className="w-full rounded-lg border border-bnb px-3 py-2 text-sm font-semibold text-bnb hover:bg-bnb/10 disabled:opacity-50">
          {busy === "report" ? "Testing…" : "Report hack"}
        </button>
      </div>
      {candidates.map((i) => {
        const ok = i.test.caughtIncident && i.test.falseAlarms === 0;
        return (
          <div key={i.id} className="mt-3 rounded-lg bg-ink/50 px-3 py-2 text-xs">
            <b>{i.name}</b>
            <p className="mt-1 text-muted">
              Pattern <code className="font-mono text-text">{i.pattern.value}</code> · {i.test.caughtIncident ? "catches the hack" : "misses the hack"} · {i.test.falseAlarms} false alarms
            </p>
            <div className="mt-2 flex gap-2">
              <button
                disabled={!ok || !!busy || local}
                onClick={() => approve(i)}
                className="flex items-center gap-1 rounded bg-bnb px-2 py-1 font-semibold text-ink disabled:opacity-40"
              >
                <KeyRound size={12} /> {busy === i.id ? "Sign in wallet…" : "Approve (owner)"}
              </button>
              <button
                disabled={!!busy}
                onClick={async () => {
                  await run("reject-hack", { id: i.id });
                }}
                className="rounded border border-line px-2 py-1 text-muted"
              >
                Reject
              </button>
            </div>
            {local && <p className="mt-1 text-[11px] text-muted">Local chain: npm run owner -- approve-hack {i.id}</p>}
          </div>
        );
      })}
      {msg && <p className="mt-2 text-xs text-muted">{msg}</p>}
    </Collapsible>
  );
}

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BookCheck,
  Timer,
  GraduationCap,
  CheckCircle2,
  ClipboardCheck,
  ExternalLink,
  Laptop,
  Lock,
  LockOpen,
  Power,
  Puzzle,
  Radio,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Unplug,
  Volume2,
  VolumeX,
  Wallet,
  Wifi,
} from "lucide-react";
import type { getStatus } from "@/lib/server/status";
import type { Finding } from "@/lib/sentry/rules";
import { connectOwner, friendlyError, ownerAction, signApproval } from "@/lib/client/ownerWallet";
import { approvalMessage, candidateFor, describeRule, NEVER_LEARNABLE_REASON, type LearningStore } from "@/lib/sentry/learning";
import { speak } from "@/lib/client/voice";

type Status = Awaited<ReturnType<typeof getStatus>>;
type Ready = Extract<Status, { ready: true }>;

const CHECK_ICONS: Record<string, typeof Radio> = {
  tripwire: Wallet,
  persistence: Power,
  clipboard: ClipboardCheck,
  network: Wifi,
  extensions: Puzzle,
};

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const timeAgo = (iso: string) => {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : new Date(iso).toLocaleTimeString();
};

export function Dashboard() {
  const [status, setStatus] = useState<Status | null>(null);
  const [voiceOn, setVoiceOn] = useState(false);
  const [owner, setOwner] = useState<`0x${string}` | null>(null);
  const seen = useRef<Set<string> | null>(null);
  const lastFrozen = useRef<boolean | null>(null);

  const refresh = useCallback(async () => {
    const s = (await fetch("/api/status", { cache: "no-store" }).then((r) => r.json()).catch(() => null)) as Status | null;
    if (s) setStatus(s);
  }, []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 1500);
    return () => clearInterval(t);
  }, [refresh]);

  // Speak alerts that are new since the page opened.
  useEffect(() => {
    const findings = status?.agent?.findings ?? [];
    if (seen.current === null) {
      seen.current = new Set(findings.map((f) => f.id));
    } else {
      for (const f of [...findings].reverse()) {
        if (seen.current.has(f.id)) continue;
        seen.current.add(f.id);
        if (voiceOn) speak(f.spoken);
      }
    }
    if (status?.ready) {
      const fz = status.guard.frozen;
      if (lastFrozen.current === true && fz === false && voiceOn) speak("The treasury guard was unfrozen from the second device.");
      lastFrozen.current = fz;
    }
  }, [status, voiceOn]);

  if (!status) return <Shell><p className="text-muted">Loading…</p></Shell>;
  if (!status.ready)
    return (
      <Shell>
        <div className="card p-6">
          <h2 className="text-lg font-semibold">Not connected to a guard yet</h2>
          <p className="mt-2 text-muted">
            {"error" in status && status.error ? `Chain error: ${status.error}` : "Run `npm run setup`, fund the reporter wallet, then `npm run deploy` and `npm run agent`."}
          </p>
        </div>
      </Shell>
    );

  return (
    <Shell
      right={
        <div className="flex items-center gap-2">
          <AgentBadge online={status.agentOnline} />
          <button
            onClick={() => {
              const next = !voiceOn;
              setVoiceOn(next);
              if (next) speak("Voice alerts are on. Sentinel Sentry is watching this laptop.");
              else if ("speechSynthesis" in window) speechSynthesis.cancel();
            }}
            className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm transition ${voiceOn ? "border-bnb bg-bnb/15 text-text" : "border-line text-muted hover:text-text"}`}
          >
            {voiceOn ? <Volume2 size={15} /> : <VolumeX size={15} />} Voice alerts {voiceOn ? "on" : "off"}
          </button>
        </div>
      }
    >
      <HowItWorks s={status} />
      <StatusBand s={status} />
      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_380px]">
        <div className="space-y-6">
          <Alerts findings={status.agent?.findings ?? []} learning={status.learning} onChange={refresh} />
          <LearnedRules s={status} owner={owner} setOwner={setOwner} onChange={refresh} />
          <Checks s={status} />
        </div>
        <div className="space-y-6">
          <LaptopPanel s={status} onDone={refresh} />
          <OwnerPanel s={status} onDone={refresh} account={owner} setAccount={setOwner} />
          <Activity s={status} />
        </div>
      </div>
      <Privacy />
    </Shell>
  );
}

function Shell({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-7xl px-5 py-6">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-xl bg-bnb text-ink">
            <ShieldCheck size={22} />
          </div>
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Sentinel Sentry</h1>
            <p className="text-sm text-muted">One laptop can&apos;t move the money alone · BNB Chain testnet</p>
          </div>
        </div>
        {right}
      </header>
      {children}
    </div>
  );
}

function AgentBadge({ online }: { online: boolean }) {
  return (
    <span className={`flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm ${online ? "border-safe/40 text-safe" : "border-danger/50 text-danger"}`}>
      <span className={`h-2 w-2 rounded-full ${online ? "pulse-dot bg-safe" : "bg-danger"}`} />
      {online ? "Agent watching" : "Agent offline"}
    </span>
  );
}

/** Three steps, each with its live state, so the whole idea reads in five seconds. */
function HowItWorks({ s }: { s: Ready }) {
  const healthy = s.agent?.healthy ?? false;
  const phoneOn = s.agent?.phone?.enabled ?? false;
  const steps = [
    {
      icon: Laptop,
      title: "1 · Agent watches the laptop",
      text: "Tripwire wallet, startup items, clipboard, unsigned programs",
      state: !s.agentOnline ? "Agent offline" : healthy ? "Healthy" : "Warning signs",
      tone: !s.agentOnline || !healthy ? "text-danger" : "text-safe",
    },
    {
      icon: Lock,
      title: "2 · Guard contract decides",
      text: "On BNB Chain: no fresh healthy report → no money moves",
      state: s.guard.frozen ? "Frozen" : "Open",
      tone: s.guard.frozen ? "text-danger" : "text-safe",
    },
    {
      icon: Smartphone,
      title: "3 · Your phone has the last word",
      text: "Gets the alerts, approves big payments, unfreezes",
      state: phoneOn ? `Phone alerts on${s.agent?.phone?.sent ? ` · ${s.agent.phone.sent} sent` : ""}` : "Phone alerts off",
      tone: phoneOn ? "text-safe" : "text-muted",
    },
  ];
  return (
    <section className="mb-4 grid items-stretch gap-2 md:grid-cols-[1fr_auto_1fr_auto_1fr]">
      {steps.map((st, i) => (
        <div key={st.title} className="contents">
          <div className="flex items-start gap-3 rounded-xl border border-line bg-surface/70 px-4 py-3">
            <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-bnb/15 text-bnb">
              <st.icon size={16} />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold">{st.title}</div>
              <div className="text-xs text-muted">{st.text}</div>
              <div className={`mt-1 text-xs font-semibold ${st.tone}`}>{st.state}</div>
            </div>
          </div>
          {i < steps.length - 1 && (
            <div className="hidden items-center justify-center text-bnb md:flex">
              <ArrowRight size={18} />
            </div>
          )}
        </div>
      ))}
    </section>
  );
}

/** "Spotted 1.2 s after the change · frozen on-chain 2.4 s after detection · sent to phone" */
function Timing({ f }: { f: Finding }) {
  const sec = (a: string, b: string) => ((new Date(b).getTime() - new Date(a).getTime()) / 1000).toFixed(1);
  const items: React.ReactNode[] = [];
  if (f.occurredAt) items.push(<span key="o">Spotted <b className="text-text">{sec(f.occurredAt, f.at)} s</b> after the change</span>);
  if (f.frozenAt)
    items.push(
      <span key="f">
        Guard frozen on-chain <b className="text-text">{sec(f.at, f.frozenAt)} s</b> after detection
        {f.freezeExplorer && (
          <a href={f.freezeExplorer} target="_blank" rel="noreferrer" className="ml-1 inline-flex items-center text-bnb hover:underline">
            <ExternalLink size={11} />
          </a>
        )}
      </span>,
    );
  else if (f.alreadyFrozen) items.push(<span key="a">Guard was already frozen</span>);
  else if (f.severity !== "medium" && !f.resolved) items.push(<span key="p">Freezing the guard…</span>);
  if (f.phone === "sent") items.push(<span key="ph" className="text-safe">Sent to phone</span>);
  if (f.phone === "failed") items.push(<span key="ph" className="text-danger">Phone alert failed</span>);
  if (!items.length) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-bnb/10 px-2.5 py-1.5 text-xs text-muted">
      <Timer size={13} className="text-bnb" />
      {items.map((it, i) => (
        <span key={i} className="flex items-center gap-3">
          {i > 0 && <span className="text-line">|</span>}
          {it}
        </span>
      ))}
    </div>
  );
}

function StatusBand({ s }: { s: Ready }) {
  const healthy = s.agent?.healthy ?? false;
  const g = s.guard;
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div className={`card p-5 ${healthy ? "healthy-glow" : "frozen-glow"}`}>
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-2 text-sm text-muted">
            <Laptop size={16} /> This laptop {s.agent ? `· ${s.agent.agent.hostname}` : ""}
          </div>
          {healthy ? <ShieldCheck className="text-safe" /> : <ShieldAlert className="text-danger" />}
        </div>
        <div className={`mt-2 text-3xl font-semibold ${healthy ? "text-safe" : "text-danger"}`}>{healthy ? "Healthy" : "Compromised"}</div>
        <p className="mt-1 text-sm text-muted">
          {healthy ? "No warning signs. Health reports keep the guard open." : "Warning signs found. Treated as unsafe until a person reviews it."}
        </p>
        <p className="mt-3 text-xs text-muted">
          Last on-chain report:{" "}
          {g.lastReportAgeSec === null ? "none yet" : `${g.lastReportAgeSec}s ago · ${g.lastHealthy ? "healthy" : "unhealthy"} · ${g.lastReportHash.slice(0, 12)}…`}
          {!g.reportFresh && g.lastHealthy && g.lastReportAgeSec !== null ? " · too old" : ""}
        </p>
      </div>
      <div className={`card p-5 ${g.frozen ? "frozen-glow" : ""}`}>
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-2 text-sm text-muted">
            <Wallet size={16} /> Treasury guard ·{" "}
            {g.explorer ? (
              <a href={g.explorer} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-bnb hover:underline">
                {short(g.address)} <ExternalLink size={12} />
              </a>
            ) : (
              <span className="font-mono">{short(g.address)}</span>
            )}
          </div>
          {g.frozen ? <Lock className="text-danger" /> : <LockOpen className="text-safe" />}
        </div>
        <div className={`mt-2 text-3xl font-semibold ${g.frozen ? "text-danger" : "text-safe"}`}>{g.frozen ? "Frozen" : "Open"}</div>
        <p className="mt-1 text-sm text-muted">{g.frozen ? g.freezeReason : "Small payments go out when the laptop is healthy. Bigger ones need the second device."}</p>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
          <span>Balance <b className="text-text">{Number(g.balance).toFixed(4)} tBNB</b></span>
          <span>Per payment ≤ <b className="text-text">{g.perTxLimit}</b></span>
          <span>Daily ≤ <b className="text-text">{g.dailyLimit}</b> (spent {Number(g.spentToday).toFixed(3)})</span>
        </div>
      </div>
    </div>
  );
}

async function learn(body: Record<string, string>) {
  const r = await fetch("/api/learn", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((x) => x.json());
  if (r.error) throw new Error(r.error);
  return r;
}

function Alerts({ findings, learning, onChange }: { findings: Finding[]; learning: LearningStore; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const open = findings.filter((f) => !f.resolved);
  return (
    <section className="card p-5">
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 font-semibold">
          <AlertTriangle size={18} className="text-bnb" /> Alerts
          {open.length > 0 && <span className="rounded-full bg-danger/20 px-2 py-0.5 text-xs text-danger">{open.length} open</span>}
        </h2>
        {open.length > 0 && (
          <button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await fetch("/api/resolve", { method: "POST" });
              setTimeout(() => setBusy(false), 2500);
            }}
            className="rounded-lg border border-line px-3 py-1.5 text-sm text-muted hover:border-bnb hover:text-text disabled:opacity-50"
            title="A person has checked the laptop. The agent takes a fresh baseline and reports healthy. The guard stays frozen until the second device unfreezes it."
          >
            {busy ? "Re-checking…" : "Mark reviewed"}
          </button>
        )}
      </div>
      {findings.length === 0 ? (
        <p className="mt-4 flex items-center gap-2 text-sm text-muted">
          <CheckCircle2 size={16} className="text-safe" /> Nothing suspicious so far.
        </p>
      ) : (
        <ul className="mt-4 space-y-3">
          {findings.slice(0, 8).map((f) => (
            <li key={f.id} className={`slide-in rounded-xl border p-4 ${f.resolved ? "border-line opacity-55" : f.severity === "medium" ? "border-warn/40 bg-warn/5" : "border-danger/40 bg-danger/5"}`}>
              <div className="flex flex-wrap items-center gap-2">
                <Severity s={f.severity} />
                <span className="font-medium">{f.title}</span>
                <span className="ml-auto text-xs text-muted">{f.allowedBy ? "cleared by approved rule · " : f.resolved ? "reviewed · " : ""}{timeAgo(f.at)}</span>
              </div>
              <p className="mt-2 text-sm text-muted">{f.explanation}</p>
              <Timing f={f} />
              <div className="mt-2 flex flex-wrap gap-2">
                <span className="rounded bg-surface-2 px-2 py-0.5 font-mono text-[11px] text-muted">{f.rule}</span>
                {Object.entries(f.evidence).map(([k, v]) => (
                  <span key={k} className="rounded bg-surface-2 px-2 py-0.5 font-mono text-[11px] text-muted">
                    {k}: {v.length > 46 ? `${v.slice(0, 20)}…${v.slice(-20)}` : v}
                  </span>
                ))}
              </div>
              {!f.resolved && <Teach f={f} learning={learning} onChange={onChange} />}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Review buttons: the start of the Generate → Verify → Learn loop. */
function Teach({ f, learning, onChange }: { f: Finding; learning: LearningStore; onChange: () => void }) {
  const [msg, setMsg] = useState<string | null>(null);
  const suspicious = learning.confirmedSuspicious.includes(f.id);
  const c = candidateFor(f);
  const pending = c && learning.rules.find((r) => r.rule === c.rule && r.value === c.value && r.status === "candidate");
  const act = async (action: "teach" | "suspicious") => {
    try {
      await learn({ action, findingId: f.id });
      setMsg(action === "teach" ? "Candidate rule created. It does nothing until the owner signs it." : "Confirmed as suspicious. Nothing will be allowed.");
      onChange();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
  };
  if (suspicious) return <p className="mt-3 text-xs font-medium text-danger">Confirmed suspicious by a reviewer.</p>;
  return (
    <div className="mt-3 border-t border-line/70 pt-3">
      {c ? (
        <div className="flex flex-wrap gap-2">
          <button disabled={!!pending} onClick={() => act("teach")} className="rounded-lg border border-bnb-2/60 px-2.5 py-1 text-xs hover:bg-bnb-2/10 disabled:opacity-50">
            {pending ? "Waiting for owner's signature" : "That was me: teach Sentry"}
          </button>
          <button onClick={() => act("suspicious")} className="rounded-lg border border-danger/50 px-2.5 py-1 text-xs text-danger hover:bg-danger/10">
            Suspicious
          </button>
        </div>
      ) : (
        <p className="text-xs text-muted">{NEVER_LEARNABLE_REASON[f.rule] ?? "This alert can't be allowed."}</p>
      )}
      {msg && <p className="mt-2 text-xs text-muted">{msg}</p>}
    </div>
  );
}

function LearnedRules({ s, owner, setOwner, onChange }: { s: Ready; owner: `0x${string}` | null; setOwner: (a: `0x${string}`) => void; onChange: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const rules = s.learning.rules.filter((r) => r.status !== "rejected");
  const stats = s.agent?.learning;
  const isOwner = owner && owner.toLowerCase() === s.guard.owner.toLowerCase();

  const approve = async (id: string) => {
    const r = s.learning.rules.find((x) => x.id === id)!;
    setBusy(id);
    setMsg(null);
    try {
      const account = owner ?? (await connectOwner());
      if (!owner) setOwner(account);
      const signature = await signApproval(account, approvalMessage(r, s.guard.address));
      await learn({ action: "approve", ruleId: id, signature });
      setMsg("Approved with the owner's signature. The agent verifies it before using the rule.");
      onChange();
    } catch (e) {
      setMsg(friendlyError(e));
    }
    setBusy(null);
  };
  const reject = async (id: string, action: "reject" | "revoke") => {
    setBusy(id);
    await learn({ action, ruleId: id }).catch(() => undefined);
    setBusy(null);
    onChange();
  };

  return (
    <section className="card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold">
          <GraduationCap size={18} className="text-bnb-2" /> Learned rules
        </h2>
        <span className="text-xs text-muted">
          Review → candidate → owner signs → rule. {stats ? `${stats.approved} active · ${stats.allowedEvents} alerts skipped` : ""}
        </span>
      </div>
      <p className="mt-1 text-xs text-muted">
        Sentry gets quieter for your team and stays strict for attackers. Making it looser always needs the owner&apos;s signature; the tripwire and clipboard checks can never be allowed.
      </p>
      {stats && stats.invalidSignatures > 0 && (
        <p className="mt-2 rounded-lg border border-danger/50 bg-danger/10 px-3 py-2 text-xs text-danger">
          {stats.invalidSignatures} rule(s) marked approved without a valid owner signature were ignored. Someone may have edited the rules file.
        </p>
      )}
      {rules.length === 0 ? (
        <p className="mt-3 text-sm text-muted">No rules yet. Use &quot;That was me&quot; on an alert you expected.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {rules.map((r) => (
            <li
              key={r.id}
              className={`rounded-lg border px-3 py-2 text-sm ${r.status === "approved" && !r.verified ? "border-danger/60 bg-danger/10" : r.status === "approved" ? "border-safe/40 bg-safe/5" : "border-bnb-2/40 bg-bnb-2/5"}`}
            >
              <div className="flex flex-wrap items-center gap-2">
                {r.status === "approved" && !r.verified ? (
                  <ShieldAlert size={15} className="text-danger" />
                ) : r.status === "approved" ? (
                  <BookCheck size={15} className="text-safe" />
                ) : (
                  <GraduationCap size={15} className="text-bnb-2" />
                )}
                <span className="min-w-0 break-all">{describeRule(r)}</span>
                <span className="ml-auto flex gap-1">
                  {r.status === "candidate" ? (
                    <>
                      <button
                        disabled={!!busy || s.chain !== "bscTestnet"}
                        onClick={() => approve(r.id)}
                        className="rounded bg-safe/20 px-2 py-1 text-xs text-safe disabled:opacity-40"
                        title={s.chain !== "bscTestnet" ? "Local chain: npm run owner -- approve-rule " + r.id : "Sign with the owner wallet"}
                      >
                        {busy === r.id ? "Sign in wallet…" : "Owner approves"}
                      </button>
                      <button disabled={!!busy} onClick={() => reject(r.id, "reject")} className="rounded bg-danger/20 px-2 py-1 text-xs text-danger disabled:opacity-40">
                        Reject
                      </button>
                    </>
                  ) : (
                    <button disabled={!!busy} onClick={() => reject(r.id, "revoke")} className="rounded border border-line px-2 py-1 text-xs text-muted hover:text-text disabled:opacity-40">
                      Revoke
                    </button>
                  )}
                </span>
              </div>
              <div className="mt-1 text-[11px] text-muted">
                {r.status === "approved" && !r.verified
                  ? "FORGED: signature is not from the owner. Ignored by the agent."
                  : r.status === "approved"
                    ? `Signed by owner ${short(s.guard.owner)} · ${r.signature?.slice(0, 14)}…`
                    : `Candidate · ${r.rule}`}
                {r.status === "candidate" && s.chain !== "bscTestnet" && <> · local chain: <code className="font-mono">npm run owner -- approve-rule {r.id}</code></>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {stats && <p className="mt-3 font-mono text-[11px] text-muted">rules hash in every health report: {stats.rulesHash.slice(0, 16)}…</p>}
      {msg && <p className="mt-2 text-xs text-muted">{msg}</p>}
      {isOwner === false && owner && <p className="mt-2 text-xs text-danger">Connected wallet is not the owner.</p>}
    </section>
  );
}

function Severity({ s }: { s: Finding["severity"] }) {
  const cls = s === "critical" ? "bg-danger text-ink" : s === "high" ? "bg-danger/25 text-danger" : "bg-warn/20 text-warn";
  return <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${cls}`}>{s}</span>;
}

function Checks({ s }: { s: Ready }) {
  const checks = s.agent?.checks ?? {};
  return (
    <section className="card p-5">
      <h2 className="flex items-center gap-2 font-semibold">
        <Radio size={18} className="text-bnb" /> What the agent is watching
      </h2>
      <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {Object.entries(checks).map(([id, c]) => {
          const Icon = CHECK_ICONS[id] ?? Radio;
          const tone = c.status === "alert" ? "text-danger" : c.status === "ok" ? "text-safe" : "text-muted";
          return (
            <div key={id} className={`rounded-xl border p-3 ${c.status === "alert" ? "border-danger/50 bg-danger/5" : "border-line bg-surface/60"}`}>
              <div className="flex items-center gap-2">
                <Icon size={16} className={tone} />
                <span className="text-sm font-medium">{c.label}</span>
                <span className={`ml-auto text-[11px] font-semibold uppercase ${tone}`}>{c.status === "off" ? "off" : c.status}</span>
              </div>
              <p className="mt-1.5 text-xs text-muted">{c.detail}</p>
            </div>
          );
        })}
      </div>
    </section>
  );
}

type WithdrawResult = { outcome?: "sent" | "held" | "blocked"; reason?: string | null; amount?: string; explorer?: string | null; txHash?: string; error?: string };

function LaptopPanel({ s, onDone }: { s: Ready; onDone: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [results, setResults] = useState<WithdrawResult[]>([]);
  const request = async (amount: string) => {
    setBusy(amount);
    const r = (await fetch("/api/withdraw", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ amount }) })
      .then((x) => x.json())
      .catch((e) => ({ error: String(e) }))) as WithdrawResult;
    setResults((prev) => [r, ...prev].slice(0, 4));
    setBusy(null);
    onDone();
  };
  return (
    <section className="card p-5">
      <h2 className="flex items-center gap-2 font-semibold">
        <Laptop size={18} className="text-bnb" /> Laptop requests a withdrawal
      </h2>
      <p className="mt-1 text-xs text-muted">
        Sent from the laptop&apos;s ops wallet {short(s.guard.operator)}. The contract decides, not this page. (Demo payments go to the owner&apos;s own wallet.)
      </p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button onClick={() => request("0.005")} disabled={!!busy} className="rounded-lg bg-bnb px-3 py-2 text-sm font-semibold text-ink hover:bg-bnb-2 disabled:opacity-50">
          {busy === "0.005" ? "Sending…" : "Pay 0.005 tBNB"}
          <span className="block text-[11px] font-normal opacity-80">within limits</span>
        </button>
        <button onClick={() => request("0.02")} disabled={!!busy} className="rounded-lg border border-bnb/60 px-3 py-2 text-sm font-medium hover:bg-bnb/10 disabled:opacity-50">
          {busy === "0.02" ? "Sending…" : "Pay 0.02 tBNB"}
          <span className="block text-[11px] font-normal text-muted">above per-payment limit</span>
        </button>
      </div>
      <ul className="mt-3 space-y-2">
        {results.map((r, i) => (
          <li key={i} className={`slide-in rounded-lg border px-3 py-2 text-sm ${r.error || r.outcome === "blocked" ? "border-danger/50 bg-danger/5" : r.outcome === "held" ? "border-warn/50 bg-warn/5" : "border-safe/40 bg-safe/5"}`}>
            {r.error ? (
              <span className="text-danger">{r.error}</span>
            ) : (
              <>
                <b className={r.outcome === "sent" ? "text-safe" : r.outcome === "held" ? "text-warn" : "text-danger"}>{r.outcome === "sent" ? "Sent" : r.outcome === "held" ? "Held for second device" : "Blocked on-chain"}</b>{" "}
                {r.amount} tBNB
                {r.reason && <span className="block text-xs text-muted">{r.reason}</span>}
                {r.explorer && (
                  <a href={r.explorer} target="_blank" rel="noreferrer" className="mt-0.5 inline-flex items-center gap-1 text-xs text-bnb hover:underline">
                    View transaction <ExternalLink size={11} />
                  </a>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function OwnerPanel({ s, onDone, account, setAccount }: { s: Ready; onDone: () => void; account: `0x${string}` | null; setAccount: (a: `0x${string}`) => void }) {
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const g = s.guard;
  const isOwner = account && account.toLowerCase() === g.owner.toLowerCase();

  const act = async (key: string, fn: "approve" | "reject" | "unfreeze", args: unknown[] = []) => {
    if (!account) return;
    setBusy(key);
    setMsg(null);
    try {
      await ownerAction(g.address, account, fn, args);
      setMsg(fn === "unfreeze" ? "Guard unfrozen." : fn === "approve" ? "Approved and sent." : "Rejected.");
      onDone();
    } catch (e) {
      setMsg(friendlyError(e));
    }
    setBusy(null);
  };

  return (
    <section className="card p-5">
      <h2 className="flex items-center gap-2 font-semibold">
        <Smartphone size={18} className="text-bnb-2" /> Second device (owner)
      </h2>
      <p className="mt-1 text-xs text-muted">
        Only the owner wallet {short(g.owner)} can approve held payments or unfreeze. A hacked laptop can&apos;t.
      </p>
      {s.chain !== "bscTestnet" ? (
        <p className="mt-3 text-xs text-muted">Local rehearsal chain: use <code className="font-mono">npm run owner</code> instead of a browser wallet.</p>
      ) : !account ? (
        <button
          onClick={async () => {
            try {
              setAccount(await connectOwner());
              setMsg(null);
            } catch (e) {
              setMsg(friendlyError(e));
            }
          }}
          className="mt-3 w-full rounded-lg bg-bnb px-3 py-2 text-sm font-semibold text-ink hover:bg-bnb-2"
        >
          Connect owner wallet
        </button>
      ) : (
        <p className={`mt-3 text-xs ${isOwner ? "text-safe" : "text-danger"}`}>
          {isOwner ? "Connected as owner" : "Connected wallet is not the owner"} · {short(account)}
        </p>
      )}

      {g.frozen && (
        <button
          disabled={!isOwner || !!busy}
          onClick={() => act("unfreeze", "unfreeze")}
          className="mt-3 w-full rounded-lg border border-danger/60 px-3 py-2 text-sm font-medium text-danger hover:bg-danger/10 disabled:opacity-40"
        >
          {busy === "unfreeze" ? "Confirm in wallet…" : "Unfreeze guard"}
        </button>
      )}

      <div className="mt-4">
        <div className="text-xs font-medium uppercase tracking-wide text-muted">Waiting for approval</div>
        {g.pending.length === 0 ? (
          <p className="mt-2 text-sm text-muted">Nothing waiting.</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {g.pending.map((p) => (
              <li key={p.id} className="flex items-center gap-2 rounded-lg border border-warn/40 bg-warn/5 px-3 py-2 text-sm">
                <span>
                  #{p.id} · <b>{p.amount} tBNB</b> → <span className="font-mono text-xs">{short(p.to)}</span>
                </span>
                <span className="ml-auto flex gap-1">
                  <button disabled={!isOwner || !!busy || g.frozen} onClick={() => act(`a${p.id}`, "approve", [BigInt(p.id)])} className="rounded bg-safe/20 px-2 py-1 text-xs text-safe disabled:opacity-40">
                    {busy === `a${p.id}` ? "…" : "Approve"}
                  </button>
                  <button disabled={!isOwner || !!busy} onClick={() => act(`r${p.id}`, "reject", [BigInt(p.id)])} className="rounded bg-danger/20 px-2 py-1 text-xs text-danger disabled:opacity-40">
                    {busy === `r${p.id}` ? "…" : "Reject"}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {msg && <p className="mt-3 text-xs text-muted">{msg}</p>}
    </section>
  );
}

function Activity({ s }: { s: Ready }) {
  const tone = { good: "bg-safe", warn: "bg-warn", bad: "bg-danger", info: "bg-bnb" } as const;
  return (
    <section className="card p-5">
      <h2 className="flex items-center gap-2 font-semibold">
        <Unplug size={18} className="text-bnb" /> On-chain record
      </h2>
      <p className="mt-1 text-xs text-muted">Every report, freeze, payment and refusal is an event on the guard contract.</p>
      <ul className="mt-3 max-h-80 space-y-2 overflow-auto pr-1">
        {s.activity.length === 0 && <li className="text-sm text-muted">No events yet.</li>}
        {s.activity.map((a) => (
          <li key={a.txHash + a.event} className="flex gap-2 text-sm">
            <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${tone[a.tone]}`} />
            <span className="min-w-0">
              <span className="break-words">{a.text}</span>
              {a.explorer && (
                <a href={a.explorer} target="_blank" rel="noreferrer" className="ml-1 inline-flex items-center text-bnb hover:underline">
                  <ExternalLink size={11} />
                </a>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Privacy() {
  return (
    <section className="mt-6 grid gap-4 md:grid-cols-2">
      <div className="card p-5 text-sm">
        <h3 className="font-semibold text-safe">Sentry watches</h3>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-muted">
          <li>A bait wallet planted on the laptop (on-chain tripwire)</li>
          <li>New startup items (how malware survives restarts)</li>
          <li>Wallet addresses in the clipboard, only to spot swaps</li>
          <li>Unsigned programs that start talking to the internet</li>
          <li>New browser extensions</li>
        </ul>
      </div>
      <div className="card p-5 text-sm">
        <h3 className="font-semibold text-danger">Sentry never collects</h3>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-muted">
          <li>Keystrokes, screenshots or screen recordings</li>
          <li>Browsing history, messages or file contents</li>
          <li>Any clipboard text that is not a wallet address</li>
        </ul>
        <p className="mt-2 text-xs text-muted">The employee sees exactly what the agent sees, on this page. Only a hash of each health report goes on-chain.</p>
      </div>
    </section>
  );
}

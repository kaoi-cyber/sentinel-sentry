"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Bot, CheckCircle2, Clock, Database, ExternalLink, FlaskConical, KeyRound, Laptop, Play, ShieldAlert, ShieldCheck, Smartphone, Users, XCircle } from "lucide-react";
import type { CheckResult } from "@/lib/multisig/check";
import type { Incident } from "@/lib/multisig/incidents";
import type { LearnedIncident } from "@/lib/multisig/learnedPatterns";
import { patternApprovalMessage } from "@/lib/multisig/learnedPatterns";
import { connectOwner, friendlyError, signApproval } from "@/lib/client/ownerWallet";
import { Shell } from "./Shell";

type Verdict = CheckResult & { decidedAt: string; onchain: { kind: string; txHash: string | null; explorer: string | null; error?: string } | null };
type Execution = { ok: boolean; txHash: string | null; explorer: string | null; reason: string | null; at: string };
type Proposal = {
  id: string;
  scenario: string;
  title: string;
  shown: string;
  incident?: string;
  safeTxHash: string;
  shownHash?: string;
  signers: string[];
  createdAt: string;
  verdict: Verdict | null;
  execution: Execution | null;
  stale: boolean;
  overrideAt: number | null;
};
type Status =
  | { ready: false }
  | {
      ready: true;
      chain: string;
      safe: { address: string; explorer: string | null; owners: string[]; threshold: number; nonce: number; balance: string };
      guard: { address: string; explorer: string | null; sentinel: string; overrideDelay: number };
      treasuryOwner: string;
      devices: { online: boolean; healthy: boolean | null; hostname: string | null; openAlerts: number; phone: boolean };
      contacts: string[];
      perTxLimit: string;
      scenarios: { id: string; title: string; shown: string; incident?: string }[];
      incidents: Incident[];
      exampleHack: { name: string; date: string; summary: string; to: string; data: string; operation: string };
      learned: LearnedIncident[];
      chainNow: number;
      proposals: Proposal[];
    };
type Ready = Extract<Status, { ready: true }>;

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

async function post(body: Record<string, string>) {
  const r = await fetch("/api/multisig", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((x) => x.json());
  if (r.error) throw new Error(r.error);
  return r;
}

export function MultisigView() {
  const [s, setS] = useState<Status | null>(null);
  const refresh = useCallback(async () => {
    const r = (await fetch("/api/multisig", { cache: "no-store" }).then((x) => x.json()).catch(() => null)) as Status | null;
    if (r) setS(r);
  }, []);
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 1500);
    return () => clearInterval(t);
  }, [refresh]);

  if (!s) return <Shell><p className="text-muted">Loading…</p></Shell>;
  if (!s.ready)
    return (
      <Shell>
        <div className="card p-6">
          <h2 className="text-lg font-semibold">No multisig yet</h2>
          <p className="mt-2 text-muted">
            Run <code className="font-mono">npm run deploy:multisig</code> to create a Safe with Sentry as its guard, then restart <code className="font-mono">npm run agent</code>.
          </p>
        </div>
      </Shell>
    );

  return (
    <Shell>
      <Intro s={s} />
      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_400px]">
        <div className="space-y-6">
          <Propose s={s} onDone={refresh} />
          <Proposals s={s} onDone={refresh} />
        </div>
        <div className="space-y-6">
          <HackDatabase s={s} />
          <LearnHack s={s} onDone={refresh} />
        </div>
      </div>
    </Shell>
  );
}

function DeviceHealth({ s }: { s: Ready }) {
  const d = s.devices;
  const tone = !d.online ? "text-muted" : d.healthy ? "text-safe" : "text-danger";
  const label = !d.online ? "Agent offline" : d.healthy ? "Healthy" : `${d.openAlerts} open alert${d.openAlerts === 1 ? "" : "s"}`;
  return (
    <Link
      href="/laptop"
      className={`card mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 px-5 py-3 text-sm transition hover:border-bnb ${d.online && !d.healthy ? "frozen-glow" : ""}`}
    >
      <span className="flex items-center gap-2 font-semibold">
        <Laptop size={16} className="text-bnb" /> Signer laptop health
      </span>
      <span className="text-muted">{d.hostname ?? "no agent yet"}</span>
      <span className={`font-semibold ${tone}`}>{label}</span>
      <span className="text-xs text-muted">
        {d.online && !d.healthy
          ? "Sentry refuses to co-sign anything while a signer laptop shows warning signs."
          : "Feeds every decision: a routine-looking transaction from a compromised laptop is refused."}
      </span>
      <span className={`ml-auto flex items-center gap-1 text-xs ${d.phone ? "text-safe" : "text-muted"}`}>
        <Smartphone size={13} /> Phone alerts {d.phone ? "on" : "off"}
      </span>
      <span className="text-xs text-bnb">Details →</span>
    </Link>
  );
}

function Intro({ s }: { s: Ready }) {
  return (
    <>
    <section className="grid gap-4 md:grid-cols-[1.3fr_1fr]">
      <div className="card p-5">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <Users size={18} className="text-bnb" /> Sentry is a participant in your multisig
        </h2>
        <p className="mt-2 text-sm text-muted">
          In the biggest multisig hacks (Bybit, WazirX, Radiant) several humans approved, each trusting what their own, compromised screen showed. Sentry decodes the{" "}
          <b className="text-text">raw transaction</b> itself, checks it against your rules and a database of real hacks, and the Safe&apos;s guard contract refuses anything Sentry hasn&apos;t approved.
        </p>
        <div className="mt-3 flex flex-wrap gap-2 text-xs">
          <span className="rounded-full bg-bnb/15 px-2.5 py-1 text-bnb">{s.safe.threshold} of {s.safe.owners.length} human signers</span>
          <span className="rounded-full bg-bnb/15 px-2.5 py-1 text-bnb">+ Sentry approval (veto)</span>
          <span className="rounded-full bg-surface-2 px-2.5 py-1 text-muted">No delegatecall to unknown code, ever</span>
          <span className="rounded-full bg-surface-2 px-2.5 py-1 text-muted">Owners can override after a public {Math.round(s.guard.overrideDelay / 60)}-min delay</span>
        </div>
      </div>
      <div className="card p-5 text-sm">
        <div className="flex items-center justify-between">
          <span className="font-semibold">Safe (official v1.4.1 contracts)</span>
          <span className="text-muted">{Number(s.safe.balance).toFixed(4)} tBNB</span>
        </div>
        <Addr label="Safe" a={s.safe.address} href={s.safe.explorer} />
        <Addr label="Sentry guard" a={s.guard.address} href={s.guard.explorer} />
        <Addr label="Sentry agent" a={s.guard.sentinel} />
        {s.safe.owners.map((o, i) => (
          <Addr key={o} label={`Signer laptop ${i + 1}`} a={o} />
        ))}
        <p className="mt-2 text-xs text-muted">
          Policy: contacts only ({s.contacts.length}), ≤ {s.perTxLimit} tBNB per payment, nonce {s.safe.nonce}.
        </p>
      </div>
    </section>
    <DeviceHealth s={s} />
    </>
  );
}

function Addr({ label, a, href }: { label: string; a: string; href?: string | null }) {
  return (
    <div className="mt-1.5 flex justify-between gap-3 text-xs">
      <span className="text-muted">{label}</span>
      {href ? (
        <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-bnb hover:underline">
          {short(a)} <ExternalLink size={11} />
        </a>
      ) : (
        <span className="font-mono">{short(a)}</span>
      )}
    </div>
  );
}

function Propose({ s, onDone }: { s: Ready; onDone: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  return (
    <section className="card p-5">
      <h2 className="flex items-center gap-2 font-semibold">
        <Play size={18} className="text-bnb" /> Two signers approve a transaction
      </h2>
      <p className="mt-1 text-xs text-muted">Each button is what the signers&apos; screens show. Replays are simplified re-enactments of each hack&apos;s pattern on this test Safe.</p>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        {s.scenarios.map((sc) => (
          <button
            key={sc.id}
            disabled={!!busy}
            onClick={async () => {
              setBusy(sc.id);
              setErr(null);
              try {
                await post({ action: "propose", scenario: sc.id });
                onDone();
              } catch (e) {
                setErr(e instanceof Error ? e.message : String(e));
              }
              setBusy(null);
            }}
            className={`rounded-lg border px-3 py-2 text-left text-sm transition disabled:opacity-50 ${sc.id === "normal" ? "border-safe/40 hover:bg-safe/10" : "border-line hover:border-bnb hover:bg-bnb/5"}`}
          >
            <span className="font-medium">{busy === sc.id ? "Signing…" : sc.title}</span>
            <span className="block text-xs text-muted">Screen shows: “{sc.shown}”</span>
          </button>
        ))}
      </div>
      {err && <p className="mt-2 text-xs text-danger">{err}</p>}
    </section>
  );
}

function Proposals({ s, onDone }: { s: Ready; onDone: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<Record<string, string>>({});
  const act = async (id: string, action: "execute" | "override") => {
    setBusy(id + action);
    try {
      const r = await post({ action, id });
      if (action === "override") setMsg((m) => ({ ...m, [id]: "Override requested on-chain. Everyone can see it; it only works after the delay." }));
      if (action === "execute" && r.execution && !r.execution.ok) setMsg((m) => ({ ...m, [id]: "" }));
      onDone();
    } catch (e) {
      setMsg((m) => ({ ...m, [id]: friendlyError(e) }));
    }
    setBusy(null);
  };
  const incidentName = (id: string) => s.incidents.find((i) => i.id === id)?.name ?? s.learned.find((i) => i.id === id)?.name ?? id;

  return (
    <section className="card p-5">
      <h2 className="flex items-center gap-2 font-semibold">
        <Bot size={18} className="text-bnb" /> Sentry&apos;s decisions
      </h2>
      {s.proposals.length === 0 && <p className="mt-3 text-sm text-muted">No transactions yet. Pick one above.</p>}
      <ul className="mt-3 space-y-3">
        {s.proposals.map((p) => {
          const v = p.verdict;
          const ex = p.execution;
          const blocked = v?.verdict === "block";
          const waitLeft = p.overrideAt ? p.overrideAt - s.chainNow : null;
          const hardBlock = !!v?.findings.some((f) => f.rule === "MS_DELEGATECALL");
          return (
            <li key={p.id} className={`slide-in rounded-xl border p-4 ${!v ? "border-line" : blocked ? "border-danger/50 bg-danger/5" : "border-safe/40 bg-safe/5"}`}>
              <div className="flex flex-wrap items-center gap-2">
                {!v ? (
                  <span className="rounded bg-surface-2 px-1.5 py-0.5 text-[11px] font-semibold uppercase text-muted">Sentry checking…</span>
                ) : blocked ? (
                  <span className="flex items-center gap-1 rounded bg-danger px-1.5 py-0.5 text-[11px] font-semibold uppercase text-ink">
                    <ShieldAlert size={12} /> Sentry refused
                  </span>
                ) : (
                  <span className="flex items-center gap-1 rounded bg-safe px-1.5 py-0.5 text-[11px] font-semibold uppercase text-ink">
                    <ShieldCheck size={12} /> Sentry co-signed
                  </span>
                )}
                <span className="font-medium">{p.title}</span>
                <span className="ml-auto text-xs text-muted">{p.signers.length} of 3 humans signed</span>
              </div>
              <div className="mt-2 grid gap-1 text-xs">
                <div>
                  <span className="text-muted">Signers&apos; screens showed: </span>“{p.shown}”
                </div>
                {v && (
                  <div>
                    <span className="text-muted">Sentry decoded the raw transaction: </span>
                    <code className="break-all font-mono text-text">{v.summary}</code>
                  </div>
                )}
              </div>
              {v && v.findings.length > 0 && (
                <ul className="mt-2 space-y-1.5">
                  {v.findings.map((f) => (
                    <li key={f.rule} className="rounded-lg bg-surface-2/80 px-3 py-2 text-xs">
                      <span className={`mr-1.5 font-semibold uppercase ${f.severity === "critical" ? "text-danger" : "text-warn"}`}>{f.severity}</span>
                      <b>{f.title}</b>
                      <span className="block text-muted">{f.explanation}</span>
                      {f.incidents.length > 0 && (
                        <span className="mt-1 flex flex-wrap gap-1">
                          {f.incidents.map((id) => (
                            <span key={id} className="rounded bg-bnb/15 px-1.5 py-0.5 text-[11px] text-bnb">
                              Same pattern as: {incidentName(id)}
                            </span>
                          ))}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {v?.onchain && (
                <p className="mt-2 text-xs text-muted">
                  On-chain: Sentry called <code className="font-mono">{v.onchain.kind}</code> on the guard
                  {v.onchain.explorer && (
                    <a href={v.onchain.explorer} target="_blank" rel="noreferrer" className="ml-1 inline-flex items-center text-bnb hover:underline">
                      <ExternalLink size={11} />
                    </a>
                  )}
                  {v.onchain.error && <span className="text-danger"> · failed: {v.onchain.error}</span>}
                </p>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {ex?.ok ? (
                  <span className="flex items-center gap-1 text-sm font-semibold text-safe">
                    <CheckCircle2 size={15} /> Executed by the Safe
                    {ex.explorer && (
                      <a href={ex.explorer} target="_blank" rel="noreferrer" className="inline-flex items-center text-bnb">
                        <ExternalLink size={12} />
                      </a>
                    )}
                  </span>
                ) : p.stale ? (
                  <span className="text-xs text-muted">Expired: the Safe has moved on to a later transaction.</span>
                ) : (
                  <>
                    <button
                      disabled={!v || !!busy}
                      onClick={() => act(p.id, "execute")}
                      className="rounded-lg bg-bnb px-3 py-1.5 text-xs font-semibold text-ink hover:bg-bnb-2 disabled:opacity-40"
                    >
                      {busy === p.id + "execute" ? "Executing…" : "Execute on the Safe"}
                    </button>
                    {hardBlock && <span className="text-xs text-danger">No override possible: the contract itself refuses delegatecall to unknown code.</span>}
                    {blocked && !hardBlock && !p.overrideAt && (
                      <button disabled={!!busy} onClick={() => act(p.id, "override")} className="rounded-lg border border-line px-3 py-1.5 text-xs text-muted hover:text-text disabled:opacity-40">
                        Owners request override
                      </button>
                    )}
                    {p.overrideAt && !hardBlock && (
                      <span className="flex items-center gap-1 text-xs text-warn">
                        <Clock size={13} /> Override {waitLeft && waitLeft > 0 ? `possible in ${Math.ceil(waitLeft / 60)} min (public delay)` : "delay passed"}
                      </span>
                    )}
                  </>
                )}
              </div>
              {ex && !ex.ok && (
                <p className="mt-2 flex items-start gap-1.5 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
                  <XCircle size={14} className="mt-px shrink-0" /> Refused on-chain by the guard: {ex.reason}
                </p>
              )}
              {msg[p.id] && <p className="mt-2 text-xs text-muted">{msg[p.id]}</p>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function HackDatabase({ s }: { s: Ready }) {
  return (
    <section className="card p-5">
      <h2 className="flex items-center gap-2 font-semibold">
        <Database size={18} className="text-bnb" /> Hack database
      </h2>
      <p className="mt-1 text-xs text-muted">Real incidents, each mapped to the rule that catches its pattern. Summaries follow public post-mortems.</p>
      <ul className="mt-3 space-y-2">
        {s.incidents.map((i) => (
          <li key={i.id} className="rounded-lg border border-line bg-surface/60 px-3 py-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <b className="text-sm">{i.name}</b>
              <span className="text-muted">
                {i.date} · {i.loss}
              </span>
            </div>
            <p className="mt-1 text-muted">{i.summary}</p>
            <p className="mt-1 font-mono text-[11px] text-bnb">{i.caughtBy.join(" · ")}</p>
          </li>
        ))}
        {s.learned
          .filter((i) => i.status === "approved")
          .map((i) => (
            <li key={i.id} className={`rounded-lg border px-3 py-2 text-xs ${i.verified ? "border-safe/40 bg-safe/5" : "border-danger/50 bg-danger/10"}`}>
              <div className="flex items-center justify-between gap-2">
                <b className="text-sm">{i.name}</b>
                <span className={i.verified ? "text-safe" : "text-danger"}>{i.verified ? "learned · owner-signed" : "FORGED · ignored"}</span>
              </div>
              <p className="mt-1 text-muted">{i.summary}</p>
              <p className="mt-1 font-mono text-[11px] text-bnb">
                {i.pattern.kind} {i.pattern.value}
              </p>
            </li>
          ))}
      </ul>
    </section>
  );
}

function LearnHack({ s, onDone }: { s: Ready; onDone: () => void }) {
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
      const r = await post({ action: "report-hack", ...form });
      setMsg(r.approvable ? "Draft pattern passed its automatic test. The owner can now approve it." : "Draft pattern FAILED its automatic test, so it can't be approved.");
      onDone();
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
      await post({ action: "approve-hack", id: i.id, signature });
      setMsg("Approved with the owner's signature. Sentry uses it from the next transaction.");
      onDone();
    } catch (e) {
      setMsg(friendlyError(e));
    }
    setBusy(null);
  };

  return (
    <section className="card p-5">
      <h2 className="flex items-center gap-2 font-semibold">
        <FlaskConical size={18} className="text-bnb" /> Learn a new hack
      </h2>
      <p className="mt-1 text-xs text-muted">
        New hack reported → Sentry drafts a pattern → <b className="text-text">automatic test</b> (must catch the hack, must not flag normal transactions) → owner signs. Sentry never changes its own rules alone, so fake &quot;hack reports&quot; can&apos;t switch protection off.
      </p>
      <div className="mt-3 space-y-2 text-xs">
        {(["name", "date", "to", "data"] as const).map((k) => (
          <label key={k} className="block">
            <span className="text-muted">{k === "to" ? "Target contract" : k === "data" ? "Transaction data (hex)" : k[0].toUpperCase() + k.slice(1)}</span>
            <input
              value={form[k]}
              onChange={(e) => setForm({ ...form, [k]: e.target.value })}
              className="mt-0.5 w-full rounded-lg border border-line bg-ink px-2.5 py-1.5 font-mono text-[11px] text-text outline-none focus:border-bnb"
            />
          </label>
        ))}
        <button disabled={!!busy} onClick={report} className="w-full rounded-lg bg-bnb px-3 py-2 text-sm font-semibold text-ink hover:bg-bnb-2 disabled:opacity-50">
          {busy === "report" ? "Drafting and testing…" : "Report hack → draft + test pattern"}
        </button>
      </div>
      {candidates.length > 0 && (
        <ul className="mt-4 space-y-2">
          {candidates.map((i) => {
            const ok = i.test.caughtIncident && i.test.falseAlarms === 0;
            return (
              <li key={i.id} className={`rounded-lg border px-3 py-2 text-xs ${ok ? "border-bnb/50 bg-bnb/5" : "border-danger/50 bg-danger/5"}`}>
                <b>{i.name}</b>
                <p className="mt-1 font-mono text-[11px] text-bnb">
                  draft: {i.pattern.kind} {i.pattern.value}
                </p>
                <p className={`mt-1 ${ok ? "text-safe" : "text-danger"}`}>
                  Test: {i.test.caughtIncident ? "catches the hack" : "misses the hack"} · {i.test.falseAlarms}/{i.test.benignTested} false alarms on normal transactions
                </p>
                <div className="mt-2 flex gap-2">
                  <button
                    disabled={!ok || !!busy || local}
                    onClick={() => approve(i)}
                    title={local ? `Local chain: npm run owner -- approve-hack ${i.id}` : "Sign with the owner wallet"}
                    className="flex items-center gap-1 rounded bg-safe/20 px-2 py-1 text-safe disabled:opacity-40"
                  >
                    <KeyRound size={12} /> {busy === i.id ? "Sign in wallet…" : "Owner approves"}
                  </button>
                  <button
                    disabled={!!busy}
                    onClick={async () => {
                      await post({ action: "reject-hack", id: i.id });
                      onDone();
                    }}
                    className="rounded bg-danger/20 px-2 py-1 text-danger"
                  >
                    Reject
                  </button>
                </div>
                {local && <p className="mt-1 text-[11px] text-muted">Local chain: npm run owner -- approve-hack {i.id}</p>}
              </li>
            );
          })}
        </ul>
      )}
      {msg && <p className="mt-2 text-xs text-muted">{msg}</p>}
    </section>
  );
}

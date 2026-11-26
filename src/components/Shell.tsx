"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ShieldCheck } from "lucide-react";

const NAV = [
  { href: "/", label: "Multisig co-signer" },
  { href: "/laptop", label: "Signer laptops" },
];

export function Shell({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  const path = usePathname();
  return (
    <div className="mx-auto max-w-7xl px-5 py-6">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 place-items-center rounded-xl bg-bnb text-ink">
              <ShieldCheck size={22} />
            </div>
            <div>
              <h1 className="text-xl font-semibold tracking-tight">Sentinel Sentry</h1>
              <p className="text-sm text-muted">The AI co-signer for your multisig · BNB Chain testnet</p>
            </div>
          </div>
          <nav className="flex gap-1 rounded-xl border border-line bg-surface/70 p-1">
            {NAV.map((n) => (
              <Link
                key={n.href}
                href={n.href}
                className={`rounded-lg px-3 py-1.5 text-sm transition ${path === n.href ? "bg-bnb font-semibold text-ink" : "text-muted hover:text-text"}`}
              >
                {n.label}
              </Link>
            ))}
          </nav>
        </div>
        {right}
      </header>
      {children}
    </div>
  );
}

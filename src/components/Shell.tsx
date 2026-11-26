"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";

const NAV = [
  { href: "/", label: "Multisig co-signer", photo: "/images/security-team.jpg" },
  { href: "/laptop", label: "Signer laptops", photo: "/images/city-padlock.jpg" },
];

/** Sentry's mark: a yellow shield with a keyhole. Our own drawing — not a Binance or BNB logo. */
function Mark() {
  return (
    <svg viewBox="0 0 32 32" className="h-9 w-9" aria-hidden="true">
      <path d="M16 2 4 6.5v8.7c0 7.3 5.1 13.3 12 14.8 6.9-1.5 12-7.5 12-14.8V6.5L16 2Z" fill="#f0b90b" />
      <circle cx="16" cy="13.5" r="3.2" fill="#0b0e11" />
      <path d="M14.4 15.5h3.2l1 6.5h-5.2l1-6.5Z" fill="#0b0e11" />
    </svg>
  );
}

/**
 * One photo per page, shown in black and white with a soft BNB-yellow tint so the page stays
 * strictly black, grey, white and yellow. It fades into the black page behind the content.
 */
function Backdrop({ src }: { src: string }) {
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-x-0 top-0 -z-10 h-[680px] overflow-hidden">
      <div className="absolute inset-y-0 right-0 w-full md:w-[60%] [mask-image:linear-gradient(to_bottom,black_40%,transparent)] md:[mask-image:linear-gradient(to_left,black_35%,transparent),linear-gradient(to_bottom,black_45%,transparent)] md:[mask-composite:intersect]">
        <Image key={src} src={src} alt="" fill priority sizes="(min-width: 768px) 60vw, 100vw" className="object-cover object-center opacity-45 grayscale contrast-125" />
        <div className="absolute inset-0 bg-bnb/15 mix-blend-color" />
      </div>
      <div className="absolute inset-0 bg-gradient-to-b from-ink/60 via-ink/40 to-ink md:from-ink/30 md:via-transparent" />
    </div>
  );
}

export function Shell({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  const path = usePathname();
  const photo = NAV.find((n) => n.href === path)?.photo ?? NAV[0].photo;
  return (
    <>
      <Backdrop src={photo} />
      <div className="mx-auto max-w-6xl px-5 pb-12">
        <header className="sticky top-0 z-20 -mx-5 mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-line/60 bg-ink/70 px-5 py-3 backdrop-blur-md">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            <Link href="/" className="flex items-center gap-2.5">
              <Mark />
              <span>
                <span className="block text-lg font-semibold leading-tight tracking-tight">Sentinel Sentry</span>
                <span className="block text-xs text-muted">The AI co-signer for your multisig</span>
              </span>
            </Link>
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
    </>
  );
}

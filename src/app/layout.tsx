import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Sentinel Sentry — the AI co-signer for your multisig",
  description:
    "Sentry joins your Safe multisig as a participant with a veto: it decodes the raw transaction, checks it against your rules, signer-laptop health and a database of real hacks, and the Safe's guard contract refuses anything Sentry hasn't approved. Built on BNB Chain.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className={`${geistSans.variable} ${geistMono.variable} min-h-screen font-sans antialiased`}>{children}</body>
    </html>
  );
}

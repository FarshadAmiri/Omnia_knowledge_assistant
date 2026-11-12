import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { Providers } from "@/app/providers";
import "./globals.css";

// Self-hosted variable fonts (latin subsets) — build-time reproducibility:
// next/font/google fetches from fonts.googleapis.com at build, which breaks
// on networks where Google is unreachable or flaky.
const inter = localFont({
  src: "../fonts/inter-var-latin.woff2",
  variable: "--font-sans",
  display: "swap",
});

const jetbrainsMono = localFont({
  src: "../fonts/jetbrains-mono-var-latin.woff2",
  variable: "--font-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: "NEXUS — Knowledge Assistant",
    template: "%s · NEXUS",
  },
  description:
    "NEXUS turns your documents into grounded answers: knowledge bases, assistants, agent executions with full traces, and citations.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#0a0d18" },
    { media: "(prefers-color-scheme: light)", color: "#f7f8fb" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${inter.variable} ${jetbrainsMono.variable} font-sans antialiased`}>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}

import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "@fontsource-variable/source-serif-4/wght.css";
import "@fontsource-variable/source-serif-4/wght-italic.css";
import "./globals.css";
import { ServiceWorker } from "@/components/ServiceWorker";

export const metadata: Metadata = {
  title: "Natter",
  description: "A private notebook.",
  applicationName: "Natter",
  manifest: "/manifest.webmanifest",
  robots: { index: false, follow: false, noarchive: true },
  appleWebApp: { capable: true, title: "Natter", statusBarStyle: "default" },
  icons: { icon: "/icons/icon.svg", apple: "/icons/apple-touch-icon.png" },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f0e4" },
    { media: "(prefers-color-scheme: dark)", color: "#171411" },
  ],
  width: "device-width",
  initialScale: 1,
  // The on-screen keyboard shrinks the page instead of covering the bottom toolbar.
  interactiveWidget: "resizes-content",
};

// Every page needs a fresh CSP nonce and reads the session cookie, so nothing here is static.
export const dynamic = "force-dynamic";

// Applies the saved theme before the first paint, so there is no flash of the wrong colours.
const themeScript = `try{var p=JSON.parse(localStorage.getItem("natter:prefs")||"{}");if(p.theme==="light"||p.theme==="dark")document.documentElement.dataset.theme=p.theme}catch(e){}`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>
        {children}
        <ServiceWorker />
      </body>
    </html>
  );
}

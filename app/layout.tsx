import type { Metadata, Viewport } from "next";
import ServiceWorkerRegistrar from "@/components/ServiceWorkerRegistrar";
import { strings } from "@/lib/i18n/strings";
import "./globals.css";

export const metadata: Metadata = {
  title: strings.en.appName,
  description: strings.en.pwaDescription,
  icons: {
    icon: [{ url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  appleWebApp: { capable: true, title: "PMOS", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover", // lets the safe-area insets reach the frame in standalone mode
  themeColor: "#FAF9F6",
  colorScheme: "light",
};

/**
 * Static root layout. `lang` starts at the SPEC default ("ko"); LocaleProvider
 * updates it to the cookie preference on the client.
 */
export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ko" className="h-full antialiased">
      <body className="min-h-full bg-alabaster text-charcoal">
        {children}
        <ServiceWorkerRegistrar />
      </body>
    </html>
  );
}

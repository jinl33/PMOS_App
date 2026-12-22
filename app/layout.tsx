import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "PMOS Tracker",
  description: "Calm, cycle-agnostic daily tracker",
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
      <body className="min-h-full bg-alabaster text-charcoal">{children}</body>
    </html>
  );
}

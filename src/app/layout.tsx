import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "Namma Paisa", description: "Your shop's accounts, on WhatsApp." };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}

import "./globals.css";
import type { ReactNode } from "react";

export const metadata = { title: "cotaseg", description: "Cotação multi-seguradora" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR">
      <body>
        <main className="mx-auto max-w-4xl px-4 py-8">{children}</main>
      </body>
    </html>
  );
}

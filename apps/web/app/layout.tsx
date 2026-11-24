import "./globals.css";
import type { ReactNode } from "react";

export const metadata = { title: "cotaseg", description: "Cotação, contratação e gestão de seguros" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR">
      <body>{children}</body>
    </html>
  );
}

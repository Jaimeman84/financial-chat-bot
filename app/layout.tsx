import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Financial Chatbot",
  description: "A simple financial education chatbot — not financial advice.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

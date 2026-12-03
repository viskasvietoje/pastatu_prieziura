import type { Metadata } from "next";
import { Fraunces } from "next/font/google";
import "./globals.css";

const fraunces = Fraunces({
  subsets: ["latin", "latin-ext"],
  weight: ["600"],
  style: ["normal"],
  variable: "--font-display",
});

export const metadata: Metadata = {
  title: "Pastatai.",
  description: "Pastatų priežiūros administravimo sistema",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="lt" className={fraunces.variable}>
      <body>{children}</body>
    </html>
  );
}

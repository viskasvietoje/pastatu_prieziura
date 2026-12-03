import type { Metadata } from "next";
import { Montserrat } from "next/font/google";
import "./globals.css";

const montserrat = Montserrat({
  subsets: ["latin", "latin-ext"],
  weight: ["700"],
  variable: "--font-display",
});

export const metadata: Metadata = {
  title: "Pastatai.",
  description: "Pastatų priežiūros administravimo sistema",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="lt" className={montserrat.variable}>
      <body>{children}</body>
    </html>
  );
}

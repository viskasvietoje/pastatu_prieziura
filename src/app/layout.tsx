import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Pastatai.",
  description: "Pastatų priežiūros administravimo sistema",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="lt">
      <body>{children}</body>
    </html>
  );
}

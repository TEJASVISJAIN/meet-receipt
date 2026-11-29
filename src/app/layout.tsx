import type { Metadata } from "next";
import { Bricolage_Grotesque, Courier_Prime } from "next/font/google";
import "./globals.css";

/** One identity across the landing page and the app: Bricolage for words, Courier Prime for money, like a till. */
const display = Bricolage_Grotesque({ subsets: ["latin"], variable: "--font-display", axes: ["wdth", "opsz"] });
const receipt = Courier_Prime({ subsets: ["latin"], weight: ["400", "700"], variable: "--font-receipt" });

export const metadata: Metadata = {
  title: "Meet Receipt",
  description: "What your meetings cost, and what came out of them.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${display.variable} ${receipt.variable}`}>
      <body>{children}</body>
    </html>
  );
}

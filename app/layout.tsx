import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = { title:"DIVIQ · Property Calendar",description:"Your property availability and reservations, in one place." };
export default function RootLayout({children}:{children:React.ReactNode}){return <html lang="en"><body>{children}</body></html>}

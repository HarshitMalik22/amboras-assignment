import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Amboras Analytics — Store Dashboard',
  description: 'Real-time analytics dashboard for multi-tenant eCommerce stores',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <head>
        <link
          href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>{children}</body>
    </html>
  );
}

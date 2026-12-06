import './globals.css';
import type { Metadata } from 'next';
import { EIGHTFORGE_THEME_STYLE_TEXT } from '@/lib/theme/colors';

export const metadata: Metadata = {
  title: 'EightForge',
  description:
    'Operational intelligence platform turning complex contract, billing, and field data into verified project truth.',
};

const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem('ef-theme');var d=localStorage.getItem('ef-density');document.documentElement.dataset.theme=(t==='light'||t==='dark')?t:'dark';document.documentElement.dataset.density=(d==='compact'||d==='comfortable')?d:'comfortable';}catch(e){document.documentElement.dataset.theme='dark';document.documentElement.dataset.density='comfortable';}})();`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" data-theme="dark" data-density="comfortable" suppressHydrationWarning>
      <head>
        <style
          id="eightforge-theme"
          dangerouslySetInnerHTML={{ __html: EIGHTFORGE_THEME_STYLE_TEXT }}
        />
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="bg-[var(--ef-background-primary)] text-[var(--ef-text-primary)] antialiased">
        {children}
      </body>
    </html>
  );
}

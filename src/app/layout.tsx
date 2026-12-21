import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'Nông trại gà',
  description: 'Nuôi gà mỗi ngày: điểm danh trước 8 giờ sáng, đổi gà và chọi gà với người chơi khác.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="vi">
      <body>{children}</body>
    </html>
  );
}

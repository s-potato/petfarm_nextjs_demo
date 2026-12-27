'use server';
// Makes the sample players of development, or puts them back as they were.
import { refresh } from 'next/cache';

export interface SeedState {
  ok: boolean;
  text: string;
}

export async function makeSamples(): Promise<SeedState> {
  if (process.env.NODE_ENV === 'production') return { ok: false, text: 'Không dùng được ở bản chạy thật.' };
  const { seed, seedAllowed } = await import('@/server/dev/seed');
  if (!seedAllowed()) return { ok: false, text: 'Chỉ tạo dữ liệu mẫu trong database trên máy này (xem DATABASE_URL).' };
  const r = await seed();
  refresh();
  return { ok: true, text: `Xong: ${r.players} người chơi, ${r.chickens} gà, ${r.fights} trận chọi, ${r.offers} lời mời đổi gà.` };
}

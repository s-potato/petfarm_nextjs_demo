// The sample players of development: who they are and what each one is for. seed.ts fills them in.
// Their tokens are written here, so anyone could play as them: they exist only outside production.
import { dayKey, tzOffsetMs } from '@petfarm/core';

export const HOUR = 3600_000;
/** The sample farms start this long before the data is made; from there on they are played. */
export const LEAD = 84 * HOUR;
const AGE = 90 * 24 * HOUR;
export const HOME_ZONE = 'Asia/Ho_Chi_Minh';

export interface SampleAccount {
  key: string;
  name: string;
  /** What to try with this account, for /dev/accounts. */
  what: string;
  /**
   * Home time unless given. A number: a timezone where it is that many hours before (or, below 0, after)
   * the check-in deadline when the data is made, so a check-in is on time whatever the hour here.
   */
  zone?: string | number;
}

// New ones go last: the ids below count along the list.
const LIST: SampleAccount[] = [
  { key: 'minh', name: 'Minh Anh', what: 'Bắt đầu ở đây. Vườn đầy, kho nhiều gà, 3 tin chọi chưa đọc, 2 lời mời đổi gà, 1 trả lời chờ duyệt, chiêu mới chờ xếp, 1 gà đổi về không sửa tên được.' },
  { key: 'thu', name: 'Cô Thu Sưu Tầm', what: 'Đủ 26 loài, đủ độ hiếm, cấp 1–10, vài con Lấp lánh, 2 gà đã mất: thử lọc, sắp xếp và trang Loài.' },
  { key: 'tan', name: 'Tân Binh', zone: 3, what: 'Mới vào, chỉ có trứng, chưa có đội. Trứng 0% còn nguyên vẹn, cần 3 lần điểm danh đúng giờ.' },
  { key: 'ap', name: 'Ông Ấp Trứng', zone: 3, what: 'Trứng 67% đã nứt, vườn đã đủ 3 gà. Điểm danh thì nở và một gà phải vào kho.' },
  { key: 'lon', name: 'Sắp Tiến Hóa', zone: 3, what: 'Điểm danh một lần là gà lên cấp 7, thành gà trưởng thành và có chiêu mới khi đã đủ 4 chiêu.' },
  { key: 'cap', name: 'Sắp Lên Cấp', what: 'Cả đội thiếu 1 EXP. Thắng một trận Chọi người (dễ nhất: Gà Mờ) là cả ba lên cấp và hỏi thay chiêu.' },
  { key: 'matga', name: 'Sắp Mất Gà', zone: 1, what: 'Gà đang nuôi còn 25% chăm sóc. Không điểm danh trước 8:00 (giờ của tài khoản) là mất.' },
  { key: 'vuamat', name: 'Vừa Mất Gà', what: 'Gà đang nuôi mất hôm qua vì lỡ điểm danh. Thử ấp trứng mới hoặc đưa gà khác lên nuôi.' },
  { key: 'tre', name: 'Đi Trễ', zone: -5, what: 'Hôm nay điểm danh muộn: gà mất 25% chăm sóc và chuỗi ngày về 0.' },
  { key: 'chuoi', name: 'Ba Ngày Liền', zone: 3, what: 'Đã điểm danh 2 ngày liền, gà còn 50%. Điểm danh ngày thứ ba thì gà được hồi 25%.' },
  { key: 'het', name: 'Hết Lượt', what: 'Đã dùng 10/10 lượt chọi hôm nay. Nhiều lông vũ để thử cường hóa.' },
  { key: 'dang', name: 'Đang Chọi Dở', what: 'Đã rời một trận đang đánh dở với Bảo. Tab Chọi có nút quay lại, còn gần 24 giờ để đánh xong. Mở thêm một trình duyệt khác để đánh tiếp ở đó.' },
  { key: 'dai', name: 'Đại Cao Thủ', zone: 3, what: 'Ba gà cấp 10, cường hóa tối đa, đứng đầu bảng. Điểm danh thêm 1 lần là gà được hồi đầy chăm sóc.' },
  { key: 'mo', name: 'Gà Mờ', what: 'Một gà cấp 1: đối thủ dễ nhất, giỏ có lông vũ để lấy.' },
  { key: 'gio', name: 'Giỏ Trống', what: 'Một gà cấp 2, giỏ không có lông vũ: thắng cũng không lấy được gì.' },
  { key: 'alex', name: 'Alexandra Featherstone-Whitaker', zone: 'America/New_York', what: 'Tiếng Anh, giờ New York, tên người chơi và tên gà dài hết mức.' },
  { key: 'lan', name: 'Lan', what: 'Mời Minh Anh đổi: Gà Cầu Vồng lấy Gà Cá.' },
  { key: 'bao', name: 'Bảo', what: 'Đã trả lời lời mời chung của Minh Anh, đang chờ. Có tin thắng từ "Bỏ Quên Trận", vì trận đó để quá 24 giờ.' },
  { key: 'tung', name: 'Tùng', what: 'Mời Minh Anh đổi một gà cấp 2 lấy Gà Rắn.' },
  { key: 'hoa', name: 'Hoa', what: 'Có lời mời chung, Minh Anh đã trả lời: duyệt hoặc từ chối ở đây.' },
  { key: 'khoa', name: 'Anh Khoa', what: 'Mời chung: đổi Gà Rồng lấy Gà Gấu Trúc.' },
  { key: 'hanh', name: 'Chị Hạnh', what: 'Mời chung: đổi Gà Alien lấy Gà Cầu Vồng.' },
  { key: 'nam', name: 'Dì Năm', what: 'Mời chung: đổi Gà Lợn lấy gà bất kỳ.' },
  { key: 'long', name: 'Vườn Ông Long', what: 'Đội mạnh, bằng điểm chọi với Minh Anh trên bảng xếp hạng.' },
  { key: 'vang', name: 'Đi Vắng', what: 'Không điểm danh 10 ngày: không có trong danh sách Chọi người, chỉ tìm theo tên mới thấy.' },
  { key: 'nua', name: 'Đang Ấp Dở', zone: 3, what: 'Chỉ có trứng 33%, chưa nứt. Điểm danh một lần thì lên 67% và nứt.' },
  { key: 'bo', name: 'Bỏ Quên Trận', what: 'Để một trận với Bảo dở dang quá 24 giờ. Mở nông trại ra là trận bị xử thua, tab Chọi ghi lý do.' },
];

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface Sample extends SampleAccount {
  id: string;
  token: string;
  checkinId: string;
}

/** Fixed ids and tokens: making the data again keeps every browser signed in. */
export const SAMPLES: readonly Sample[] = LIST.map((a, i) => ({
  ...a,
  id: `5eed0000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
  token: `pf_seed_${a.key}`,
  checkinId: `PF-MAU${LETTERS[Math.floor(i / LETTERS.length)]}${LETTERS[i % LETTERS.length]}`,
}));

export const SAMPLE_IDS: readonly string[] = SAMPLES.map((s) => s.id);

/** The timezone of a sample account made at `now`, with the server's deadline ('HH:MM'). */
export function zoneOf(a: SampleAccount, now: number, deadline: string): string {
  if (typeof a.zone !== 'number') return a.zone ?? HOME_ZONE;
  const [h = 8] = deadline.split(':').map(Number);
  // The local hour wanted, kept inside the day; the minutes are the same everywhere.
  const hour = Math.min(23, Math.max(0, h - a.zone));
  let offset = (((hour - new Date(now).getUTCHours()) % 24) + 24) % 24;
  if (offset > 12) offset -= 24;
  // Etc/GMT names count the other way round: Etc/GMT-7 is 7 hours ahead of UTC.
  return offset === 0 ? 'Etc/GMT' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
}

/** When a sample player says it joined, and back: the day the data was made isn't stored anywhere else. */
export const joinedAt = (made: number): number => made - LEAD - AGE;
export const madeAt = (joined: number): number => joined + LEAD + AGE;

/** 'YYYY-MM-DD' and 'HH:MM' of an instant in a timezone. */
export function localClock(at: number, tz: string): { day: string; time: string } {
  return { day: dayKey(at, tz), time: new Date(at + tzOffsetMs(at, tz)).toISOString().slice(11, 16) };
}

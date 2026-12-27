import { Farm } from './farm';

export default function Home() {
  return (
    <main>
      <h1>Nông trại gà</h1>
      <p className="lead">Bấm vào nông trại ở góc dưới bên phải để bắt đầu: mỗi người chơi có một quả trứng.</p>

      <h2>Điểm danh mỗi ngày</h2>
      <ol className="steps">
        <li>Mở tab <b>Nuôi</b> và lấy <b>Mã điểm danh</b> của bạn (dạng <code>PF-7K3QX</code>).</li>
        <li>Đưa mã đó cho hệ thống điểm danh bạn dùng hằng ngày.</li>
        <li>Điểm danh trước <b>8:00</b> sáng: trứng nở, gà lớn thêm và lên cấp.</li>
      </ol>
      <p>Quên một ngày, gà mất 25% chăm sóc, và có thể cả một con trong vườn. Điểm danh ba ngày liền thì một con được hồi sức.</p>

      <h2>Chơi cùng mọi người</h2>
      <p>Đổi gà ở tab <b>Trao đổi</b>, chọi với vườn của người khác ở tab <b>Chọi</b> (10 lượt mỗi ngày), và xem ai đứng đầu ở tab <b>Xếp hạng</b>.</p>

      {process.env.NODE_ENV !== 'production' && (
        <p className="note">Đang phát triển: <a href="/dev/accounts">tài khoản mẫu</a> · <a href="/dev/checkin">giả lập hệ thống điểm danh</a>.</p>
      )}
      <Farm />
    </main>
  );
}

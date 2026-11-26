import { useEffect, useState } from 'react';
import { Bell, Database, LifeBuoy, UserRound, X } from 'lucide-react';

export default function SettingsPage({ email }) {
  const [policy, setPolicy] = useState(null);
  const policyContent = {
    'Điều khoản dịch vụ': [
      'Điều 1: Mục đích và Phạm vi áp dụng',
      'Hệ thống Smart Parking (gọi tắt là "Hệ thống") được phát triển để tự động hóa quản lý bãi đỗ xe thông qua công nghệ nhận diện biển số (YOLO26n + OCR) và đối chiếu khuôn mặt theo phiên gửi xe (YuNet + SFace).',
      'Điều 2: Quyền và Trách nhiệm của Ban Quản lý (Quản trị viên)',
      'Cung cấp dịch vụ: Vận hành một cổng với một camera khuôn mặt và một camera biển số, tùy thuộc vào nguồn điện, mạng, thiết bị và lịch bảo trì.',
      'Từ chối mở cổng: Hệ thống giữ barie đóng và kích hoạt cảnh báo nếu biển số không có phiên phù hợp hoặc khuôn mặt không khớp với ảnh đã chụp lúc vào.',
      'Miễn trừ trách nhiệm tài sản: Hệ thống đóng vai trò hỗ trợ kiểm soát an ninh ra/vào. Ban quản lý không chịu trách nhiệm đối với tài sản cá nhân để quên bên trong xe.',
      'Điều 3: Quy định đối với người điều khiển phương tiện',
      'Khi qua cổng, người lái cần dừng để Camera 2 nhìn rõ biển số và Camera 1 nhìn rõ khuôn mặt; giữ biển số rõ nét và nhìn thẳng vào camera khuôn mặt.',
    ],

    'Chính sách bảo mật': [
      'Hệ thống Smart Parking thu thập và xử lý dữ liệu hình ảnh, biển số xe và nhật ký ra/vào nhằm phục vụ trực tiếp cho việc xác thực phiên gửi xe và đảm bảo an ninh bãi đỗ.',
      '1. Dữ liệu thu thập theo phiên gửi xe:',
      '- Chuỗi biển số xe và độ tin cậy OCR được ghi nhận theo từng lượt qua cổng.',
      '- Ảnh khuôn mặt người lái chụp tại cổng vào, lưu trong bucket parking-images riêng tư và chỉ cấp URL ký tạm thời cho quản trị viên đã đăng nhập.',
      '- Thời điểm vào/ra, thời lượng gửi xe và nhật ký cảnh báo an ninh (system_logs).',
      '2. Bảo mật và phân quyền:',
      'Cơ sở dữ liệu và lưu trữ ảnh được vận hành trên Supabase với chính sách RLS và xác thực JWT quyền admin trên API máy chủ.',
      'Dữ liệu chỉ được sử dụng cho mục đích quản trị bãi đỗ và đối soát sự cố an ninh theo quy định của đơn vị vận hành.',
    ],
  };

  useEffect(() => {
    if (!policy) return undefined;
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setPolicy(null);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [policy]);

  return (
    <div className="page-stack">
      <div className="page-heading">
        <div>
          <h1>Cài đặt</h1>
          <p>Tài khoản quản trị, kết nối dữ liệu và chính sách vận hành.</p>
        </div>
      </div>
      <section className="settings-grid">
        <article className="settings-card">
          <div className="settings-card-icon"><UserRound size={19} /></div>
          <div><h2>Tài khoản quản trị</h2><p>Thông tin phiên đăng nhập hiện tại</p></div>
          <dl><dt>Email</dt><dd>{email || 'Không xác định'}</dd><dt>Vai trò</dt><dd>Quản trị viên</dd></dl>
        </article>
        <article className="settings-card">
          <div className="settings-card-icon"><Database size={19} /></div>
          <div><h2>Kết nối dữ liệu</h2><p>Dịch vụ đang được sử dụng bởi workspace</p></div>
          <dl><dt>Cơ sở dữ liệu</dt><dd>Supabase</dd><dt>Lưu trữ ảnh</dt><dd>parking-images · riêng tư</dd></dl>
        </article>
        <article className="settings-card">
          <div className="settings-card-icon"><Bell size={19} /></div>
          <div><h2>Thông báo</h2><p>Cảnh báo phát hiện từ nhật ký hệ thống</p></div>
          <dl><dt>Realtime</dt><dd>Đăng ký theo dõi sự kiện bãi đỗ</dd><dt>Quyền truy cập</dt><dd>Supabase Auth · admin</dd></dl>
        </article>
        <article className="settings-card support-card">
          <div className="settings-card-icon"><LifeBuoy size={19} /></div>
          <div><h2>Thông tin hệ thống &amp; Hỗ trợ</h2><p>Thông tin hỗ trợ dành cho quản trị viên</p></div>
          <dl>
            <dt>Điều khoản dịch vụ</dt><dd><button type="button" className="settings-link" onClick={() => setPolicy('Điều khoản dịch vụ')}>Điều khoản sử dụng hệ thống Smart Parking</button></dd>
            <dt>Chính sách bảo mật</dt><dd><button type="button" className="settings-link" onClick={() => setPolicy('Chính sách bảo mật')}>Bảo vệ dữ liệu phiên gửi xe và Face ID</button></dd>
          </dl>
        </article>
      </section>
      {policy && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setPolicy(null)}>
          <section className="policy-dialog" role="dialog" aria-modal="true" aria-labelledby="policy-title" onMouseDown={(event) => event.stopPropagation()}>
            <div className="policy-dialog-heading">
              <h2 id="policy-title">{policy}</h2>
              <button type="button" className="modal-close" aria-label="Đóng nội dung" onClick={() => setPolicy(null)}><X size={19} /></button>
            </div>
            <div className="policy-dialog-content">
              {(policyContent[policy] || []).map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

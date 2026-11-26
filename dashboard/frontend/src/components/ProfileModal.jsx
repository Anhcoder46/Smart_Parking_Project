import { useEffect, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, CarFront, Clock3, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { formatLicensePlate } from '../utils/licensePlate.js';

const dateFormat = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'medium' });

export default function ProfileModal({ event, onClose }) {
  const [brokenImage, setBrokenImage] = useState(false);
  const faceImage = event?.face_image_url || event?.image_url || '';

  useEffect(() => {
    setBrokenImage(false);
  }, [faceImage]);

  if (!event) return null;

  const authorized = event.is_authorized ?? event.face_match;
  const isEntry = event.direction === 'entry';
  const plateLabel = event.license_plate ? formatLicensePlate(event.license_plate) : 'CHƯA RÕ';

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section className="profile-modal" role="dialog" aria-modal="true" aria-labelledby="profile-title" onMouseDown={(e) => e.stopPropagation()}>
        <button type="button" className="modal-close" aria-label="Đóng chi tiết" onClick={onClose}><X size={19} /></button>
        <div className="profile-cover" />
        <div className="profile-content">
          {faceImage && !brokenImage ? (
            <img
              className="profile-photo"
              src={faceImage}
              alt={`Ảnh khuôn mặt của xe ${plateLabel}`}
              onError={() => setBrokenImage(true)}
            />
          ) : (
            <div className="profile-photo flex items-center justify-center bg-slate-100 text-slate-400">
              <CarFront size={32} />
            </div>
          )}
          <span
            className={`table-status ${authorized ? 'table-status-good' : 'table-status-alert'}`}
            style={{ marginTop: '12px' }}
          >
            {authorized ? <ShieldCheck size={13} /> : <ShieldAlert size={13} />}
            {authorized ? 'Hợp lệ' : 'Cảnh báo'}
          </span>
          <h2 id="profile-title">{plateLabel}</h2>
          <p className="profile-subtitle">Chi tiết phiên gửi xe</p>
          <div className="profile-details">
            <div>
              <Clock3 size={17} />
              <span>
                <small>Thời gian</small>
                <strong>{event.created_at ? dateFormat.format(new Date(event.created_at)) : '—'}</strong>
              </span>
            </div>
            <div>
              {isEntry ? <ArrowDownLeft size={17} /> : <ArrowUpRight size={17} />}
              <span>
                <small>Hướng di chuyển</small>
                <strong>{isEntry ? 'Xe vào' : 'Xe ra'}</strong>
              </span>
            </div>
            <div>
              <CarFront size={17} />
              <span>
                <small>Độ tin cậy OCR</small>
                <strong>{event.plate_confidence != null ? `${Number(event.plate_confidence).toFixed(1)}%` : '—'}</strong>
              </span>
            </div>
            <div>
              {authorized ? <ShieldCheck size={17} /> : <ShieldAlert size={17} />}
              <span>
                <small>Độ tin cậy Face ID</small>
                <strong>
                  {event.face_confidence != null
                    ? `${Number(event.face_confidence).toFixed(1)}%`
                    : (faceImage ? 'Đã lưu ảnh nhận diện' : 'Chưa có ảnh')}
                </strong>
              </span>
            </div>
          </div>
          <button type="button" className="button button-primary profile-done" onClick={onClose}>Đóng</button>
        </div>
      </section>
    </div>
  );
}

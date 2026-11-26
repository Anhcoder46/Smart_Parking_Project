import { CircleCheck, CircleAlert, X } from 'lucide-react';

export default function ToastNotification({ toast, onDismiss }) {
  if (!toast) return null;

  const success = toast.type === 'success';
  const Icon = success ? CircleCheck : CircleAlert;

  return (
    <div className={`toast-notification toast-${success ? 'success' : 'error'}`} role={success ? 'status' : 'alert'}>
      <Icon size={19} aria-hidden="true" />
      <span>{toast.message}</span>
      <button type="button" aria-label="Đóng thông báo" onClick={onDismiss}><X size={16} /></button>
    </div>
  );
}

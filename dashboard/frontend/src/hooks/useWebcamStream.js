import { useCallback, useEffect, useRef, useState } from 'react';

function stopMediaStream(mediaStream) {
  if (!mediaStream) return;
  for (const track of mediaStream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already-stopped track errors
    }
  }
}

function mapWebcamError(error) {
  const name = error?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Trình duyệt đang chặn quyền truy cập webcam. Hãy cấp quyền Camera trong thanh địa chỉ rồi thử lại.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'Không tìm thấy thiết bị webcam khả dụng trên máy tính này.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Webcam đang được ứng dụng khác sử dụng (ví dụ Python AI hoặc app họp trực tuyến). Hãy giải phóng camera rồi thử lại.';
  }
  if (name === 'OverconstrainedError') {
    return 'Webcam không hỗ trợ độ phân giải yêu cầu.';
  }
  if (name === 'SecurityError') {
    return 'Trình duyệt yêu cầu kết nối HTTPS hoặc localhost để mở webcam.';
  }
  return 'Không thể khởi động webcam trình duyệt. Vui lòng kiểm tra thiết bị và thử lại.';
}

export function useWebcamStream({ active }) {
  const [stream, setStream] = useState(null);
  const [status, setStatus] = useState('idle'); // 'idle' | 'connecting' | 'live' | 'error'
  const [errorMessage, setErrorMessage] = useState('');
  const [attempt, setAttempt] = useState(0);
  const activeStreamRef = useRef(null);

  const restart = useCallback(() => {
    setAttempt((prev) => prev + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;

    const releaseCurrent = () => {
      if (activeStreamRef.current) {
        stopMediaStream(activeStreamRef.current);
        activeStreamRef.current = null;
      }
      setStream(null);
    };

    if (!active) {
      releaseCurrent();
      setStatus('idle');
      setErrorMessage('');
      return undefined;
    }

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      releaseCurrent();
      setStatus('error');
      setErrorMessage(
        'Trình duyệt không hỗ trợ webcam hoặc trang đang chạy ngoài ngữ cảnh bảo mật (HTTPS / localhost).',
      );
      return undefined;
    }

    releaseCurrent();
    setStatus('connecting');
    setErrorMessage('');

    const startStream = async () => {
      try {
        let nextStream;
        try {
          nextStream = await navigator.mediaDevices.getUserMedia({
            video: {
              width: { ideal: 640 },
              height: { ideal: 480 },
              facingMode: 'user',
            },
            audio: false,
          });
        } catch (constraintErr) {
          if (constraintErr?.name === 'OverconstrainedError') {
            nextStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          } else {
            throw constraintErr;
          }
        }

        if (cancelled) {
          stopMediaStream(nextStream);
          return;
        }

        activeStreamRef.current = nextStream;
        setStream(nextStream);
        setStatus('live');
        setErrorMessage('');
      } catch (err) {
        if (cancelled) return;
        releaseCurrent();
        setStatus('error');
        setErrorMessage(mapWebcamError(err));
      }
    };

    startStream();

    return () => {
      cancelled = true;
      releaseCurrent();
    };
  }, [active, attempt]);

  return {
    stream,
    status,
    errorMessage,
    restart,
  };
}

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

export type ToastTone = "info" | "success" | "warning" | "danger";

export interface ToastItem {
  id: string;
  title: string;
  body?: string;
  tone: ToastTone;
}

interface ToastContextValue {
  pushToast: (toast: Omit<ToastItem, "id"> & { durationMs?: number }) => string;
  dismissToast: (id: string) => void;
}

const ToastContext = createContext<ToastContextValue>({
  pushToast: () => "",
  dismissToast: () => undefined,
});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<string, number>>(new Map());

  const dismissToast = useCallback((id: string) => {
    const t = timersRef.current.get(id);
    if (t) {
      window.clearTimeout(t);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pushToast = useCallback(
    (input: Omit<ToastItem, "id"> & { durationMs?: number }) => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const item: ToastItem = {
        id,
        title: input.title,
        body: input.body,
        tone: input.tone,
      };
      setToasts((prev) => [...prev.slice(-4), item]);
      const duration = input.durationMs ?? 4500;
      if (duration > 0) {
        const timer = window.setTimeout(() => {
          timersRef.current.delete(id);
          setToasts((prev) => prev.filter((x) => x.id !== id));
        }, duration);
        timersRef.current.set(id, timer);
      }
      return id;
    },
    [],
  );

  const value = useMemo(
    () => ({ pushToast, dismissToast }),
    [pushToast, dismissToast],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      {toasts.length > 0 && (
        <div className="ui-toast-stack" role="region" aria-label="Bildirimler">
          {toasts.map((toast) => (
            <div key={toast.id} className={`ui-toast ui-toast--${toast.tone}`}>
              <div className="ui-toast-content">
                <div className="ui-toast-title">{toast.title}</div>
                {toast.body && <div className="ui-toast-body">{toast.body}</div>}
              </div>
              <button
                type="button"
                className="ui-toast-close"
                onClick={() => dismissToast(toast.id)}
                aria-label="Kapat"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}

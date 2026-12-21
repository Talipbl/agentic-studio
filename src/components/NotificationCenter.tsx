import { useCallback, useEffect, useState } from "react";
import {
  clearNotifications,
  fetchNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  respondToApproval,
  subscribeNotificationsStream,
  type AppNotification,
  type PendingApproval,
} from "../api";

const KIND_LABELS: Record<AppNotification["kind"], string> = {
  task_done: "Görev bitti",
  approval_required: "Onay bekleniyor",
  recurring_due: "Tekrarlayan görev",
  info: "Bilgi",
  error: "Hata",
};

export function NotificationCenter() {
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<PendingApproval[]>([]);
  const [toasts, setToasts] = useState<AppNotification[]>([]);
  const [desktopPerm, setDesktopPerm] = useState<NotificationPermission | "unsupported">(() =>
    typeof window !== "undefined" && "Notification" in window ? Notification.permission : "unsupported",
  );

  const refresh = useCallback(async () => {
    try {
      const res = await fetchNotifications();
      setNotifications(res.notifications);
      setPendingApprovals(res.pendingApprovals);
    } catch {
      // backend might be restarting
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      void refresh();
    }, 15_000);

    const unsubscribe = subscribeNotificationsStream((incoming) => {
      setNotifications((prev) => [incoming, ...prev.filter((n) => n.id !== incoming.id)].slice(0, 60));
      setToasts((prev) => [incoming, ...prev.filter((t) => t.id !== incoming.id)].slice(0, 4));

      if (incoming.kind === "approval_required") {
        void refresh();
      } else {
        window.setTimeout(() => {
          setToasts((prev) => prev.filter((t) => t.id !== incoming.id));
        }, 6500);
      }

      if (
        typeof window !== "undefined" &&
        "Notification" in window &&
        Notification.permission === "granted"
      ) {
        try {
          new Notification(incoming.title, {
            body: incoming.body || KIND_LABELS[incoming.kind],
          });
        } catch {
          // ignore desktop notification error
        }
      }
    });

    return () => {
      window.clearInterval(timer);
      unsubscribe();
    };
  }, [refresh]);

  async function enableDesktopNotifications() {
    if (typeof window === "undefined" || !("Notification" in window)) return;
    const perm = await Notification.requestPermission();
    setDesktopPerm(perm);
  }

  async function handleApproval(id: string, approved: boolean) {
    await respondToApproval(id, approved).catch(() => undefined);
    setToasts((prev) => prev.filter((t) => t.sourceId !== id));
    await refresh();
  }

  const unreadCount = notifications.filter((n) => !n.read).length;
  const badgeCount = unreadCount + pendingApprovals.length;

  return (
    <>
      <div style={{ position: "relative" }}>
        <button
          type="button"
          className={open ? "sidebar-mini-btn active" : "sidebar-mini-btn"}
          onClick={() => {
            setOpen((v) => !v);
            void refresh();
          }}
          title="Bildirimler ve onaylar"
        >
          Bildirim{badgeCount > 0 ? ` (${badgeCount})` : ""}
        </button>

        {open && (
          <div
            style={{
              position: "fixed",
              left: 16,
              bottom: 64,
              width: 360,
              maxHeight: 460,
              overflowY: "auto",
              zIndex: 90,
              padding: 12,
              borderRadius: 12,
              background: "#131720",
              border: "1px solid #2b3344",
              boxShadow: "0 14px 40px rgba(0,0,0,0.55)",
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong style={{ fontSize: 13 }}>Bildirimler</strong>
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  type="button"
                  className="studio-btn"
                  style={{ fontSize: 11, padding: "3px 8px" }}
                  onClick={() => void markAllNotificationsRead().then(refresh)}
                >
                  Okundu
                </button>
                <button
                  type="button"
                  className="studio-btn"
                  style={{ fontSize: 11, padding: "3px 8px" }}
                  onClick={() => void clearNotifications().then(refresh)}
                >
                  Temizle
                </button>
                <button
                  type="button"
                  className="studio-btn"
                  style={{ fontSize: 11, padding: "3px 8px" }}
                  onClick={() => setOpen(false)}
                >
                  ×
                </button>
              </div>
            </div>

            {desktopPerm === "default" && (
              <button
                type="button"
                className="studio-btn"
                style={{ fontSize: 11 }}
                onClick={() => void enableDesktopNotifications()}
              >
                Masaüstü bildirimlerine izin ver
              </button>
            )}

            {pendingApprovals.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <div className="small" style={{ color: "#fbbf24", fontWeight: 600 }}>
                  Onay Bekleyen İşlemler ({pendingApprovals.length})
                </div>
                {pendingApprovals.map((ap) => (
                  <div
                    key={ap.id}
                    style={{
                      padding: 8,
                      borderRadius: 8,
                      border: "1px solid rgba(245, 158, 11, 0.45)",
                      background: "rgba(245, 158, 11, 0.12)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                    }}
                  >
                    <div className="small">{ap.summary}</div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        className="studio-btn primary"
                        style={{ fontSize: 11, padding: "3px 8px" }}
                        onClick={() => void handleApproval(ap.id, true)}
                      >
                        Onayla
                      </button>
                      <button
                        type="button"
                        className="studio-btn"
                        style={{ fontSize: 11, padding: "3px 8px" }}
                        onClick={() => void handleApproval(ap.id, false)}
                      >
                        Reddet
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {notifications.length === 0 ? (
              <p className="small muted" style={{ margin: 0 }}>
                Henüz bildirim yok. Uzun görev bittiğinde veya onay gerektiğinde burada görünür.
              </p>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {notifications.map((n) => (
                  <div
                    key={n.id}
                    onClick={() => {
                      if (!n.read) void markNotificationRead(n.id).then(refresh);
                    }}
                    style={{
                      padding: 8,
                      borderRadius: 8,
                      cursor: "pointer",
                      border:
                        n.kind === "approval_required"
                          ? "1px solid rgba(245, 158, 11, 0.4)"
                          : n.kind === "error"
                            ? "1px solid rgba(239, 68, 68, 0.4)"
                            : "1px solid rgba(255, 255, 255, 0.08)",
                      background: n.read ? "rgba(255,255,255,0.02)" : "rgba(59, 130, 246, 0.1)",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
                      <strong style={{ fontSize: 12 }}>{n.title}</strong>
                      <span className="small muted" style={{ fontSize: 10 }}>
                        {KIND_LABELS[n.kind]}
                      </span>
                    </div>
                    {n.body && (
                      <div className="small muted" style={{ marginTop: 3 }}>
                        {n.body}
                      </div>
                    )}
                    <div className="small muted" style={{ fontSize: 10, marginTop: 4 }}>
                      {n.createdAt}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Live bottom-right toast stack */}
      {toasts.length > 0 && (
        <div
          style={{
            position: "fixed",
            right: 18,
            bottom: 18,
            width: 340,
            zIndex: 100,
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              style={{
                padding: "10px 12px",
                borderRadius: 10,
                background: "#131720",
                border:
                  t.kind === "approval_required"
                    ? "1px solid rgba(245, 158, 11, 0.6)"
                    : t.kind === "error"
                      ? "1px solid rgba(239, 68, 68, 0.6)"
                      : "1px solid rgba(16, 185, 129, 0.55)",
                boxShadow: "0 10px 28px rgba(0,0,0,0.45)",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <strong style={{ fontSize: 12 }}>
                  {t.kind === "approval_required" ? "⏳ " : t.kind === "task_done" ? "✓ " : "🔔 "}
                  {t.title}
                </strong>
                <button
                  type="button"
                  className="studio-btn"
                  style={{ fontSize: 10, padding: "1px 6px" }}
                  onClick={() => setToasts((prev) => prev.filter((item) => item.id !== t.id))}
                >
                  ×
                </button>
              </div>
              {t.body && <div className="small muted">{t.body}</div>}
              {t.kind === "approval_required" && t.sourceId && (
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className="studio-btn primary"
                    style={{ fontSize: 11, padding: "3px 8px" }}
                    onClick={() => void handleApproval(t.sourceId!, true)}
                  >
                    Onayla
                  </button>
                  <button
                    type="button"
                    className="studio-btn"
                    style={{ fontSize: 11, padding: "3px 8px" }}
                    onClick={() => void handleApproval(t.sourceId!, false)}
                  >
                    Reddet
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

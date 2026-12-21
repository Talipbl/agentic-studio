import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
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

type FilterTab = "all" | "unread" | "approvals";

function formatNotificationTime(raw: string): string {
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw;
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec >= 0 && diffSec < 60) return "Az önce";
  if (diffSec >= 60 && diffSec < 3600) return `${Math.floor(diffSec / 60)} dk önce`;
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });
  }
  return date.toLocaleString("tr-TR", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function NotificationCenter() {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<FilterTab>("all");
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<PendingApproval[]>([]);
  const [busyApprovalId, setBusyApprovalId] = useState<string | null>(null);
  const [toasts, setToasts] = useState<AppNotification[]>([]);
  const [desktopPerm, setDesktopPerm] = useState<NotificationPermission | "unsupported">(() =>
    typeof window !== "undefined" && "Notification" in window ? Notification.permission : "unsupported",
  );
  const [popoverPos, setPopoverPos] = useState<{ left: number; bottom: number }>({
    left: 16,
    bottom: 64,
  });
  const triggerRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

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

  const updatePopoverPosition = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const popoverWidth = Math.min(410, window.innerWidth - 32);
    const left = Math.min(Math.max(16, rect.left), Math.max(16, window.innerWidth - popoverWidth - 16));
    const bottom = Math.max(16, window.innerHeight - rect.top + 10);
    setPopoverPos({ left: Math.round(left), bottom: Math.round(bottom) });
  }, []);

  useEffect(() => {
    if (!open) return;
    updatePopoverPosition();
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        popoverRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", updatePopoverPosition);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", updatePopoverPosition);
    };
  }, [open, updatePopoverPosition]);

  async function enableDesktopNotifications() {
    if (typeof window === "undefined" || !("Notification" in window)) return;
    const perm = await Notification.requestPermission();
    setDesktopPerm(perm);
  }

  async function handleApproval(id: string, approved: boolean) {
    if (busyApprovalId === id) return;
    setBusyApprovalId(id);
    try {
      await respondToApproval(id, approved).catch(() => undefined);
      setToasts((prev) => prev.filter((t) => t.sourceId !== id));
      await refresh();
    } finally {
      setBusyApprovalId(null);
    }
  }

  const unreadCount = useMemo(() => notifications.filter((n) => !n.read).length, [notifications]);
  const badgeCount = unreadCount + pendingApprovals.length;

  const visibleNotifications = useMemo(() => {
    if (filter === "unread") return notifications.filter((n) => !n.read);
    if (filter === "approvals") return notifications.filter((n) => n.kind === "approval_required");
    return notifications;
  }, [notifications, filter]);

  return (
    <>
      <div className="notif-trigger-wrap" ref={triggerRef}>
        <button
          type="button"
          className={open ? "sidebar-mini-btn notif-trigger-btn active" : "sidebar-mini-btn notif-trigger-btn"}
          onClick={() => {
            setOpen((v) => !v);
            void refresh();
          }}
          title="Bildirimler ve onaylar"
        >
          <span>Bildirim</span>
          {badgeCount > 0 && <span className="notif-trigger-badge">{badgeCount}</span>}
        </button>
      </div>

      {open &&
        createPortal(
          <div
            ref={popoverRef}
            className="notif-popover"
            role="dialog"
            aria-label="Bildirim Merkezi"
            style={{ left: popoverPos.left, bottom: popoverPos.bottom }}
          >
            <div className="notif-popover-head">
              <div className="notif-popover-title-wrap">
                <strong className="notif-popover-title">Bildirimler</strong>
                {badgeCount > 0 && <span className="notif-count-pill">{badgeCount}</span>}
              </div>
              <div className="notif-head-actions">
                <button
                  type="button"
                  className="studio-btn notif-head-btn"
                  disabled={unreadCount === 0}
                  onClick={() => void markAllNotificationsRead().then(refresh)}
                >
                  Tümünü Oku
                </button>
                <button
                  type="button"
                  className="studio-btn notif-head-btn"
                  disabled={notifications.length === 0}
                  onClick={() => void clearNotifications().then(refresh)}
                >
                  Temizle
                </button>
                <button
                  type="button"
                  className="icon-btn notif-close-btn"
                  title="Kapat (Esc)"
                  onClick={() => setOpen(false)}
                >
                  ×
                </button>
              </div>
            </div>

            <div className="notif-filter-bar" role="tablist" aria-label="Bildirim filtresi">
              <button
                type="button"
                role="tab"
                aria-selected={filter === "all"}
                className={filter === "all" ? "notif-filter-tab active" : "notif-filter-tab"}
                onClick={() => setFilter("all")}
              >
                Tümü ({notifications.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filter === "unread"}
                className={filter === "unread" ? "notif-filter-tab active" : "notif-filter-tab"}
                onClick={() => setFilter("unread")}
              >
                Okunmamış ({unreadCount})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filter === "approvals"}
                className={filter === "approvals" ? "notif-filter-tab active" : "notif-filter-tab"}
                onClick={() => setFilter("approvals")}
              >
                Onaylar ({pendingApprovals.length})
              </button>
            </div>

            {desktopPerm === "default" && (
              <div className="notif-perm-banner">
                <span>Masaüstü bildirimleri kapalı.</span>
                <button
                  type="button"
                  className="studio-btn notif-head-btn"
                  onClick={() => void enableDesktopNotifications()}
                >
                  İzin Ver
                </button>
              </div>
            )}

            <div className="notif-popover-body">
              {pendingApprovals.length > 0 && (filter === "all" || filter === "approvals") && (
                <div className="notif-section">
                  <div className="notif-section-label warning">
                    Onay Bekleyen İşlemler ({pendingApprovals.length})
                  </div>
                  {pendingApprovals.map((ap) => {
                    const isBusy = busyApprovalId === ap.id;
                    return (
                      <div key={ap.id} className="notif-approval-card">
                        <div className="notif-approval-summary">{ap.summary}</div>
                        <div className="notif-approval-actions">
                          <button
                            type="button"
                            className="studio-btn primary notif-action-btn"
                            disabled={isBusy}
                            onClick={() => void handleApproval(ap.id, true)}
                          >
                            {isBusy ? "İşleniyor…" : "Onayla"}
                          </button>
                          <button
                            type="button"
                            className="studio-btn danger-btn notif-action-btn"
                            disabled={isBusy}
                            onClick={() => void handleApproval(ap.id, false)}
                          >
                            Reddet
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {visibleNotifications.length === 0 ? (
                <div className="notif-empty-state">
                  <div className="notif-empty-icon">🔔</div>
                  <div className="notif-empty-title">
                    {filter === "unread"
                      ? "Okunmamış bildirim yok"
                      : filter === "approvals"
                        ? "Onay bekleyen bildirim yok"
                        : "Henüz bildirim yok"}
                  </div>
                  <p className="notif-empty-sub">
                    Uzun bir görev tamamlandığında veya onay gerektiğinde burada görünür.
                  </p>
                </div>
              ) : (
                <div className="notif-list">
                  {visibleNotifications.map((n) => (
                    <div
                      key={n.id}
                      className={`notif-card kind-${n.kind}${n.read ? " is-read" : " is-unread"}`}
                      onClick={() => {
                        if (!n.read) void markNotificationRead(n.id).then(refresh);
                      }}
                    >
                      <div className="notif-card-head">
                        <div className="notif-card-title-wrap">
                          {!n.read && <span className="notif-unread-dot" aria-label="Okunmadı" />}
                          <strong className="notif-card-title">{n.title}</strong>
                        </div>
                        <span className={`notif-kind-pill kind-${n.kind}`}>
                          {KIND_LABELS[n.kind]}
                        </span>
                      </div>
                      {n.body && <div className="notif-card-body">{n.body}</div>}
                      <div className="notif-card-foot">
                        <span title={n.createdAt}>{formatNotificationTime(n.createdAt)}</span>
                        {!n.read && <span className="notif-mark-hint">Okundu işaretle</span>}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}

      {/* Live bottom-right toast stack */}
      {toasts.length > 0 &&
        createPortal(
          <div className="notif-toast-stack">
          {toasts.map((t) => {
            const isBusy = t.sourceId ? busyApprovalId === t.sourceId : false;
            return (
              <div key={t.id} className={`notif-toast-card kind-${t.kind}`}>
                <div className="notif-toast-head">
                  <strong className="notif-toast-title">
                    {t.kind === "approval_required"
                      ? "⏳ "
                      : t.kind === "task_done"
                        ? "✓ "
                        : t.kind === "error"
                          ? "⚠ "
                          : "🔔 "}
                    {t.title}
                  </strong>
                  <button
                    type="button"
                    className="icon-btn notif-toast-close"
                    title="Kapat"
                    onClick={() => setToasts((prev) => prev.filter((item) => item.id !== t.id))}
                  >
                    ×
                  </button>
                </div>
                {t.body && <div className="notif-toast-body">{t.body}</div>}
                {t.kind === "approval_required" && t.sourceId && (
                  <div className="notif-approval-actions">
                    <button
                      type="button"
                      className="studio-btn primary notif-action-btn"
                      disabled={isBusy}
                      onClick={() => void handleApproval(t.sourceId!, true)}
                    >
                      {isBusy ? "İşleniyor…" : "Onayla"}
                    </button>
                    <button
                      type="button"
                      className="studio-btn danger-btn notif-action-btn"
                      disabled={isBusy}
                      onClick={() => void handleApproval(t.sourceId!, false)}
                    >
                      Reddet
                    </button>
                  </div>
                )}
              </div>
            );
          })}
          </div>,
          document.body,
        )}
    </>
  );
}

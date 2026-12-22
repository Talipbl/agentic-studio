import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  approveEmployeeInboxItem,
  clearNotifications,
  fetchEmployeeInbox,
  fetchInterruptedRuns,
  fetchNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  respondToApproval,
  resumeInterruptedRun,
  subscribeNotificationsStream,
  type AppNotification,
  type InterruptedRunView,
  type PendingApproval,
  type RoleInboxItem,
} from "../../api";
import { StatusBadge, useToast } from "../ui";
import type { AppRoute } from "./navigation";

const KIND_LABELS: Record<AppNotification["kind"], string> = {
  task_done: "Görev bitti",
  approval_required: "Onay gerekli",
  recurring_due: "Tekrarlayan",
  info: "Bilgi",
  error: "Hata",
};

type FilterTab = "all" | "approvals" | "unread";

function formatRelativeTime(raw: string): string {
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw;
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec >= 0 && diffSec < 60) return "Az önce";
  if (diffSec >= 60 && diffSec < 3600) return `${Math.floor(diffSec / 60)} dk önce`;
  return date.toLocaleString("tr-TR", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

interface ActionCenterProps {
  onNavigate?: (route: AppRoute) => void;
}

export function ActionCenter({ onNavigate }: ActionCenterProps) {
  const { pushToast } = useToast();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<FilterTab>("all");
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<PendingApproval[]>([]);
  const [interruptedRuns, setInterruptedRuns] = useState<InterruptedRunView[]>([]);
  const [inboxApprovals, setInboxApprovals] = useState<RoleInboxItem[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [desktopPerm, setDesktopPerm] = useState<NotificationPermission | "unsupported">(() =>
    typeof window !== "undefined" && "Notification" in window ? Notification.permission : "unsupported",
  );
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const drawerRef = useRef<HTMLDivElement | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [notifRes, interruptedRes, inboxRes] = await Promise.all([
        fetchNotifications().catch(() => ({ notifications: [], pendingApprovals: [] })),
        fetchInterruptedRuns().catch(() => ({ runs: [] })),
        fetchEmployeeInbox({ status: "needs_approval" }).catch(() => ({ items: [] })),
      ]);
      setNotifications(notifRes.notifications);
      setPendingApprovals(notifRes.pendingApprovals);
      setInterruptedRuns(interruptedRes.runs);
      setInboxApprovals(inboxRes.items);
    } catch {
      // backend restarting
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15_000);
    const unsubscribe = subscribeNotificationsStream((incoming) => {
      setNotifications((prev) => [incoming, ...prev.filter((n) => n.id !== incoming.id)].slice(0, 60));

      const tone =
        incoming.kind === "error"
          ? "danger"
          : incoming.kind === "approval_required"
            ? "warning"
            : incoming.kind === "task_done"
              ? "success"
              : "info";

      pushToast({
        title: incoming.title,
        body: incoming.body || KIND_LABELS[incoming.kind],
        tone,
        durationMs: incoming.kind === "approval_required" ? 7000 : 4500,
      });

      if (incoming.kind === "approval_required") {
        void refresh();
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
          // ignore desktop notification errors
        }
      }
    });

    return () => {
      window.clearInterval(timer);
      unsubscribe();
    };
  }, [refresh, pushToast]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || drawerRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const totalApprovals = pendingApprovals.length + interruptedRuns.length + inboxApprovals.length;
  const unreadCount = useMemo(() => notifications.filter((n) => !n.read).length, [notifications]);
  const totalBadge = totalApprovals + unreadCount;

  const visibleNotifications = useMemo(() => {
    if (filter === "unread") return notifications.filter((n) => !n.read);
    if (filter === "approvals") return notifications.filter((n) => n.kind === "approval_required");
    return notifications;
  }, [notifications, filter]);

  async function handleRuntimeApproval(id: string, approved: boolean) {
    setBusyId(id);
    try {
      await respondToApproval(id, approved);
      await refresh();
    } finally {
      setBusyId(null);
    }
  }

  async function handleInterrupted(runId: string, approved: boolean) {
    setBusyId(runId);
    try {
      await resumeInterruptedRun(runId, approved);
      pushToast({
        title: approved ? "Çalıştırma devam ettirildi" : "Çalıştırma reddedildi",
        tone: approved ? "success" : "info",
      });
      await refresh();
    } finally {
      setBusyId(null);
    }
  }

  async function handleInboxApproval(id: string, approved: boolean) {
    setBusyId(id);
    try {
      await approveEmployeeInboxItem(id, approved);
      pushToast({
        title: approved ? "Rol iş kutusu görevi onaylandı" : "Rol iş kutusu görevi reddedildi",
        tone: approved ? "success" : "info",
      });
      await refresh();
    } finally {
      setBusyId(null);
    }
  }

  async function enableDesktopNotifications() {
    if (typeof window === "undefined" || !("Notification" in window)) return;
    const perm = await Notification.requestPermission();
    setDesktopPerm(perm);
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`action-center-trigger ${totalApprovals > 0 ? "has-approvals" : ""}`}
        onClick={() => {
          setOpen((v) => !v);
          void refresh();
        }}
        title="Birleşik Eylem, Onay ve Bildirim Merkezi"
      >
        <span aria-hidden="true">{totalApprovals > 0 ? "⏳" : "🔔"}</span>
        <span>{totalApprovals > 0 ? "Onaylar" : "Bildirim"}</span>
        {totalBadge > 0 && <span className="action-center-badge">{totalBadge}</span>}
      </button>

      {open &&
        createPortal(
          <div
            ref={drawerRef}
            className="action-center-drawer"
            role="dialog"
            aria-label="Eylem ve Bildirim Merkezi"
          >
            <div className="action-center-head">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <strong>Eylem & Onay Merkezi</strong>
                {totalApprovals > 0 && (
                  <StatusBadge tone="warning">{totalApprovals} onay</StatusBadge>
                )}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <button
                  type="button"
                  className="ui-btn ui-btn--ghost ui-btn--sm"
                  disabled={unreadCount === 0}
                  onClick={() => void markAllNotificationsRead().then(refresh)}
                >
                  Tümünü Oku
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn--ghost ui-btn--sm"
                  disabled={notifications.length === 0}
                  onClick={() => void clearNotifications().then(refresh)}
                >
                  Temizle
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn--ghost ui-btn--sm"
                  onClick={() => setOpen(false)}
                  aria-label="Kapat"
                >
                  ×
                </button>
              </div>
            </div>

            <div className="action-center-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={filter === "all"}
                className={`action-center-tab ${filter === "all" ? "active" : ""}`}
                onClick={() => setFilter("all")}
              >
                Tümü ({notifications.length + totalApprovals})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filter === "approvals"}
                className={`action-center-tab ${filter === "approvals" ? "active" : ""}`}
                onClick={() => setFilter("approvals")}
              >
                Onaylar ({totalApprovals})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filter === "unread"}
                className={`action-center-tab ${filter === "unread" ? "active" : ""}`}
                onClick={() => setFilter("unread")}
              >
                Okunmamış ({unreadCount})
              </button>
            </div>

            {desktopPerm === "default" && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "8px 14px",
                  background: "var(--surface-1)",
                  borderBottom: "1px solid var(--border-subtle)",
                  fontSize: 12,
                }}
              >
                <span className="muted">Masaüstü bildirimleri kapalı.</span>
                <button
                  type="button"
                  className="ui-btn ui-btn--sm"
                  onClick={() => void enableDesktopNotifications()}
                >
                  İzin Ver
                </button>
              </div>
            )}

            <div className="action-center-body">
              {(filter === "all" || filter === "approvals") && pendingApprovals.length > 0 && (
                <div>
                  <div className="action-center-group-title">
                    Araç & Yönetici Onayları ({pendingApprovals.length})
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {pendingApprovals.map((ap) => (
                      <div key={ap.id} className="action-center-card warning">
                        <div style={{ fontSize: 12.5 }}>{ap.summary}</div>
                        <div className="action-center-card-actions">
                          <button
                            type="button"
                            className="ui-btn ui-btn--primary ui-btn--sm"
                            disabled={busyId === ap.id}
                            onClick={() => void handleRuntimeApproval(ap.id, true)}
                          >
                            Onayla
                          </button>
                          <button
                            type="button"
                            className="ui-btn ui-btn--danger ui-btn--sm"
                            disabled={busyId === ap.id}
                            onClick={() => void handleRuntimeApproval(ap.id, false)}
                          >
                            Reddet
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {(filter === "all" || filter === "approvals") && interruptedRuns.length > 0 && (
                <div>
                  <div className="action-center-group-title">
                    Kesilen Çalıştırmalar / Checkpoint ({interruptedRuns.length})
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {interruptedRuns.map((run) => (
                      <div key={run.runId} className="action-center-card warning">
                        <div style={{ fontSize: 12.5, fontWeight: 500 }}>
                          {run.task || run.runId}
                        </div>
                        <div className="action-center-card-actions">
                          <button
                            type="button"
                            className="ui-btn ui-btn--primary ui-btn--sm"
                            disabled={busyId === run.runId}
                            onClick={() => void handleInterrupted(run.runId, true)}
                          >
                            Devam Et
                          </button>
                          <button
                            type="button"
                            className="ui-btn ui-btn--danger ui-btn--sm"
                            disabled={busyId === run.runId}
                            onClick={() => void handleInterrupted(run.runId, false)}
                          >
                            Reddet
                          </button>
                          {onNavigate && (
                            <button
                              type="button"
                              className="ui-btn ui-btn--ghost ui-btn--sm"
                              onClick={() => {
                                onNavigate({ workspace: "ops", subTab: "overview" });
                                setOpen(false);
                              }}
                            >
                              Operasyon →
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {(filter === "all" || filter === "approvals") && inboxApprovals.length > 0 && (
                <div>
                  <div className="action-center-group-title">
                    Rol İş Kutusu Onayları ({inboxApprovals.length})
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {inboxApprovals.map((item) => (
                      <div key={item.id} className="action-center-card warning">
                        <div style={{ fontSize: 12.5, fontWeight: 500 }}>{item.title}</div>
                        {item.description && (
                          <div className="small muted">{item.description}</div>
                        )}
                        <div className="action-center-card-actions">
                          <button
                            type="button"
                            className="ui-btn ui-btn--primary ui-btn--sm"
                            disabled={busyId === item.id}
                            onClick={() => void handleInboxApproval(item.id, true)}
                          >
                            Onayla
                          </button>
                          <button
                            type="button"
                            className="ui-btn ui-btn--danger ui-btn--sm"
                            disabled={busyId === item.id}
                            onClick={() => void handleInboxApproval(item.id, false)}
                          >
                            Reddet
                          </button>
                          {onNavigate && (
                            <button
                              type="button"
                              className="ui-btn ui-btn--ghost ui-btn--sm"
                              onClick={() => {
                                onNavigate({ workspace: "team", subTab: "inbox" });
                                setOpen(false);
                              }}
                            >
                              İş Kutusu →
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {visibleNotifications.length > 0 ? (
                <div>
                  <div className="action-center-group-title">
                    Bildirimler ({visibleNotifications.length})
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {visibleNotifications.map((n) => (
                      <div
                        key={n.id}
                        className="action-center-card"
                        style={{
                          cursor: n.read ? "default" : "pointer",
                          opacity: n.read ? 0.72 : 1,
                        }}
                        onClick={() => {
                          if (!n.read) void markNotificationRead(n.id).then(refresh);
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                          }}
                        >
                          <strong style={{ fontSize: 12.5 }}>{n.title}</strong>
                          <StatusBadge
                            tone={
                              n.kind === "error"
                                ? "danger"
                                : n.kind === "approval_required"
                                  ? "warning"
                                  : n.kind === "task_done"
                                    ? "success"
                                    : "info"
                            }
                          >
                            {KIND_LABELS[n.kind]}
                          </StatusBadge>
                        </div>
                        {n.body && <div className="small muted">{n.body}</div>}
                        <div className="small muted">{formatRelativeTime(n.createdAt)}</div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                totalApprovals === 0 && (
                  <div style={{ textAlign: "center", padding: "28px 12px" }} className="muted">
                    Bekleyen onay veya bildirim yok.
                  </div>
                )
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

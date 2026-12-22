export type StatusTone = "neutral" | "info" | "running" | "success" | "warning" | "danger";

export interface EnumDisplay {
  label: string;
  tone: StatusTone;
}

const ENUM_MAP: Record<string, EnumDisplay> = {
  // Çalıştırma & adım durumları
  idle: { label: "Hazır", tone: "neutral" },
  waiting: { label: "Bekliyor", tone: "warning" },
  pending: { label: "Sırada", tone: "neutral" },
  queued: { label: "Kuyrukta", tone: "neutral" },
  running: { label: "Çalışıyor", tone: "running" },
  in_progress: { label: "Çalışıyor", tone: "running" },
  done: { label: "Tamamlandı", tone: "success" },
  completed: { label: "Tamamlandı", tone: "success" },
  ok: { label: "Başarılı", tone: "success" },
  stopped: { label: "Durduruldu", tone: "warning" },
  cancelled: { label: "İptal Edildi", tone: "neutral" },
  interrupted: { label: "Kesildi", tone: "warning" },
  error: { label: "Hata", tone: "danger" },
  failed: { label: "Başarısız", tone: "danger" },

  // Onay & güvenlik durumları
  needs_approval: { label: "Onay Bekliyor", tone: "warning" },
  approved: { label: "Onaylandı", tone: "success" },
  rejected: { label: "Reddedildi", tone: "danger" },
  blocked: { label: "Engellendi", tone: "danger" },
  denied: { label: "Reddedildi", tone: "danger" },
  allow: { label: "İzin Ver", tone: "success" },
  ask: { label: "Onay İste", tone: "warning" },
  deny: { label: "Engelle", tone: "danger" },

  // Öncelikler
  low: { label: "Düşük", tone: "neutral" },
  normal: { label: "Normal", tone: "info" },
  high: { label: "Yüksek", tone: "danger" },

  // CLI & sistem durumları
  ready: { label: "Hazır", tone: "success" },
  needs_login: { label: "Giriş Gerekli", tone: "warning" },
  not_installed: { label: "Kurulu Değil", tone: "neutral" },
  indexing: { label: "İndeksleniyor", tone: "running" },

  // Sandbox modları
  workspace: { label: "Çalışma Klasörü", tone: "info" },
  strict: { label: "Sıkı Koruma", tone: "warning" },
  off: { label: "Kapalı", tone: "danger" },
};

export function getEnumDisplay(value: string | null | undefined): EnumDisplay {
  if (!value) return { label: "—", tone: "neutral" };
  const normalized = value.trim().toLowerCase();
  return ENUM_MAP[normalized] ?? { label: value, tone: "neutral" };
}

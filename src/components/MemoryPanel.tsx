import { useEffect, useMemo, useState } from "react";
import { RefreshIcon } from "./ui";
import { updateCapability, type CapabilityProfile, type TaskDomain } from "../api";

type Props = {
  profiles: CapabilityProfile[];
  domainLabels: Record<TaskDomain, string>;
  onRefresh: () => Promise<void>;
  onBackToCanvas: () => void;
};

type SortKey = "score" | "runs" | "latency";

const TARGET_TYPE_LABELS: Record<string, string> = {
  agent: "Ajan",
  model: "Model",
  cli: "CLI",
};

function scoreTone(score: number): "high" | "mid" | "low" {
  if (score >= 0.75) return "high";
  if (score >= 0.5) return "mid";
  return "low";
}

export function MemoryPanel({ profiles, domainLabels, onRefresh, onBackToCanvas }: Props) {
  const [search, setSearch] = useState("");
  const [domainFilter, setDomainFilter] = useState<string>("all");
  const [sortBy, setSortBy] = useState<SortKey>("score");
  const [refreshing, setRefreshing] = useState(false);

  const [editingProfile, setEditingProfile] = useState<CapabilityProfile | null>(null);
  const [scorePercent, setScorePercent] = useState(75);
  const [noteDraft, setNoteDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!editingProfile) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) {
        setEditingProfile(null);
        setError(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editingProfile, saving]);

  const stats = useMemo(() => {
    if (profiles.length === 0) {
      return { avgScore: 0, totalRuns: 0, thumbsUp: 0, thumbsDown: 0 };
    }
    let scoreSum = 0;
    let totalRuns = 0;
    let thumbsUp = 0;
    let thumbsDown = 0;
    for (const p of profiles) {
      scoreSum += p.score;
      totalRuns += p.successCount + p.failureCount;
      thumbsUp += p.userThumbsUp;
      thumbsDown += p.userThumbsDown;
    }
    return {
      avgScore: Math.round((scoreSum / profiles.length) * 100),
      totalRuns,
      thumbsUp,
      thumbsDown,
    };
  }, [profiles]);

  const domainCounts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const p of profiles) {
      map[p.domain] = (map[p.domain] ?? 0) + 1;
    }
    return map;
  }, [profiles]);

  const visibleProfiles = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = profiles.filter((p) => {
      if (domainFilter !== "all" && p.domain !== domainFilter) return false;
      if (!q) return true;
      const hay = [
        p.label,
        p.model ?? "",
        p.targetType,
        domainLabels[p.domain] ?? p.domain,
        p.managerNotes,
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });

    return [...filtered].sort((a, b) => {
      if (sortBy === "runs") {
        return b.successCount + b.failureCount - (a.successCount + a.failureCount);
      }
      if (sortBy === "latency") {
        const aLat = a.avgLatencyMs > 0 ? a.avgLatencyMs : Number.MAX_SAFE_INTEGER;
        const bLat = b.avgLatencyMs > 0 ? b.avgLatencyMs : Number.MAX_SAFE_INTEGER;
        return aLat - bLat;
      }
      return b.score - a.score;
    });
  }, [profiles, domainFilter, search, sortBy, domainLabels]);

  async function handleRefresh() {
    setRefreshing(true);
    setError(null);
    try {
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Profiller yenilenemedi.");
    } finally {
      setRefreshing(false);
    }
  }

  function openEdit(profile: CapabilityProfile) {
    setEditingProfile(profile);
    setScorePercent(Math.min(100, Math.max(0, Math.round(profile.score * 100))));
    setNoteDraft(profile.managerNotes);
    setError(null);
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingProfile || saving) return;
    setSaving(true);
    setError(null);
    try {
      const normalizedScore = Math.min(1, Math.max(0, Number((scorePercent / 100).toFixed(2))));
      await updateCapability({
        targetType: editingProfile.targetType,
        targetId: editingProfile.targetId,
        model: editingProfile.model,
        label: editingProfile.label,
        domain: editingProfile.domain,
        score: normalizedScore,
        managerNotes: noteDraft.trim(),
      });
      const updatedLabel = editingProfile.label;
      setEditingProfile(null);
      setNotice(`"${updatedLabel}" profili güncellendi.`);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Profil güncellenemedi.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="mem-page">
      <div className="cli-page-head">
        <div className="cli-head-info">
          <div className="cli-head-title-row">
            <h2>Yetenek &amp; Performans Belleği</h2>
            <span className="agents-count-pill">{profiles.length} profil</span>
          </div>
          <p className="muted small">
            Yönetici ajanların görev sonuçlarına göre ölçüp güncellediği kanal, ajan ve model başarı profilleri. Skorları ve gözlem notlarını manuel olarak da ince ayar yapabilirsiniz.
          </p>
        </div>
        <div className="cli-head-actions">
          <button
            type="button"
            className="studio-btn"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
          >
            <RefreshIcon className={refreshing ? "ui-icon-spin" : undefined} />
            <span>{refreshing ? "Yenileniyor…" : "Yenile"}</span>
          </button>
          <button type="button" className="studio-btn primary" onClick={onBackToCanvas}>
            ← Tuvale Dön
          </button>
        </div>
      </div>

      <div className="mem-stats-grid">
        <div className="mem-stat-card">
          <span className="mem-stat-label">Kayıtlı Profil</span>
          <strong className="mem-stat-value">{profiles.length}</strong>
        </div>
        <div className="mem-stat-card">
          <span className="mem-stat-label">Ortalama Skor</span>
          <strong className="mem-stat-value">{stats.avgScore}%</strong>
        </div>
        <div className="mem-stat-card">
          <span className="mem-stat-label">Toplam Çalıştırma</span>
          <strong className="mem-stat-value">{stats.totalRuns}</strong>
        </div>
        <div className="mem-stat-card">
          <span className="mem-stat-label">Kullanıcı Geri Bildirimi</span>
          <strong className="mem-stat-value">
            👍 {stats.thumbsUp} <span className="muted">/</span> 👎 {stats.thumbsDown}
          </strong>
        </div>
      </div>

      <div className="mem-toolbar">
        <div className="cli-filter-strip" role="tablist" aria-label="Alan filtresi">
          <button
            type="button"
            role="tab"
            aria-selected={domainFilter === "all"}
            className={domainFilter === "all" ? "cli-filter-pill active" : "cli-filter-pill"}
            onClick={() => setDomainFilter("all")}
          >
            Tümü ({profiles.length})
          </button>
          {(Object.keys(domainLabels) as TaskDomain[]).map((domain) => {
            const count = domainCounts[domain] ?? 0;
            if (count === 0) return null;
            return (
              <button
                key={domain}
                type="button"
                role="tab"
                aria-selected={domainFilter === domain}
                className={domainFilter === domain ? "cli-filter-pill active" : "cli-filter-pill"}
                onClick={() => setDomainFilter(domain)}
              >
                {domainLabels[domain]} ({count})
              </button>
            );
          })}
        </div>

        <div className="mem-toolbar-right">
          <div className="agents-search-wrap">
            <input
              className="agents-search-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Profil, model veya not ara..."
            />
            {search && (
              <button
                type="button"
                className="task-search-clear"
                title="Aramayı temizle"
                onClick={() => setSearch("")}
              >
                ×
              </button>
            )}
          </div>
          <select
            className="studio-select mem-sort-select"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
            aria-label="Sıralama"
          >
            <option value="score">Sırala: En Yüksek Skor</option>
            <option value="runs">Sırala: En Çok Çalıştırılan</option>
            <option value="latency">Sırala: En Hızlı</option>
          </select>
        </div>
      </div>

      {notice && (
        <div className="agents-notice-banner" role="status">
          <span>✓ {notice}</span>
          <button type="button" className="icon-btn" onClick={() => setNotice(null)} title="Kapat">
            ×
          </button>
        </div>
      )}
      {error && !editingProfile && (
        <div className="agents-error-banner" role="alert">
          <span>{error}</span>
          <button type="button" className="icon-btn" onClick={() => setError(null)} title="Kapat">
            ×
          </button>
        </div>
      )}

      {visibleProfiles.length === 0 ? (
        <div className="agents-empty-state">
          <div className="agents-empty-title">
            {profiles.length === 0
              ? "Henüz kayıtlı yetenek profili yok"
              : "Filtreyle eşleşen profil bulunamadı"}
          </div>
          <p className="muted small">
            {profiles.length === 0
              ? "Stüdyoda bir görev çalıştırdığınızda ajan ve model başarı profilleri otomatik olarak burada birikir."
              : "Arama veya alan filtresini temizleyerek diğer profilleri görebilirsiniz."}
          </p>
          {profiles.length > 0 && (
            <button
              type="button"
              className="studio-btn"
              onClick={() => {
                setSearch("");
                setDomainFilter("all");
              }}
            >
              Filtreleri Temizle
            </button>
          )}
        </div>
      ) : (
        <div className="mem-grid">
          {visibleProfiles.map((profile) => {
            const pct = Math.min(100, Math.max(0, Math.round(profile.score * 100)));
            const tone = scoreTone(profile.score);
            return (
              <article key={profile.id} className="mem-card">
                <div className="mem-card-head">
                  <div className="mem-card-titles">
                    <strong className="mem-card-title">{profile.label}</strong>
                    <div className="mem-card-badges">
                      <span className="agent-badge">
                        {TARGET_TYPE_LABELS[profile.targetType] ?? profile.targetType}
                      </span>
                      <span className="agent-badge manager">
                        {domainLabels[profile.domain] ?? profile.domain}
                      </span>
                    </div>
                  </div>
                  <span className={`mem-score-pill tone-${tone}`}>{pct}%</span>
                </div>

                <div className="mem-score-bar" aria-label={`Başarı skoru %${pct}`}>
                  <div className={`mem-score-fill tone-${tone}`} style={{ width: `${pct}%` }} />
                </div>

                <div className="mem-metrics-row">
                  <div className="mem-metric">
                    <span className="mem-metric-label">Başarılı</span>
                    <strong>{profile.successCount}</strong>
                  </div>
                  <div className="mem-metric">
                    <span className="mem-metric-label">Hata</span>
                    <strong>{profile.failureCount}</strong>
                  </div>
                  <div className="mem-metric">
                    <span className="mem-metric-label">Ort. Süre</span>
                    <strong>{(profile.avgLatencyMs / 1000).toFixed(1)}s</strong>
                  </div>
                  <div className="mem-metric">
                    <span className="mem-metric-label">Oy</span>
                    <strong>
                      👍{profile.userThumbsUp} 👎{profile.userThumbsDown}
                    </strong>
                  </div>
                </div>

                <div className={profile.managerNotes ? "mem-note-box" : "mem-note-box empty"}>
                  {profile.managerNotes || "Yönetici gözlem notu henüz eklenmemiş."}
                </div>

                <div className="mem-card-foot">
                  <button
                    type="button"
                    className="studio-btn"
                    onClick={() => openEdit(profile)}
                  >
                    Skor &amp; Notu Düzenle
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {editingProfile && (
        <div
          className="modal-backdrop agent-modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) {
              setEditingProfile(null);
              setError(null);
            }
          }}
        >
          <form className="agent-modal-card mem-edit-modal" onSubmit={handleSaveEdit}>
            <div className="agent-modal-head">
              <div>
                <h3>Yetenek Profilini Düzenle</h3>
                <p className="muted small">
                  {editingProfile.label} · {domainLabels[editingProfile.domain] ?? editingProfile.domain}
                </p>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => !saving && setEditingProfile(null)}
                title="Kapat (Esc)"
              >
                ×
              </button>
            </div>

            <div className="agent-modal-body">
              <div className="agent-field">
                <div className="agent-field-label-row">
                  <span className="agent-field-label">Başarı Skoru</span>
                  <strong className={`mem-score-pill tone-${scoreTone(scorePercent / 100)}`}>
                    {scorePercent}% ({(scorePercent / 100).toFixed(2)})
                  </strong>
                </div>
                <div className="mem-slider-row">
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={scorePercent}
                    onChange={(e) => setScorePercent(Number(e.target.value))}
                  />
                  <input
                    type="number"
                    min={0}
                    max={100}
                    className="mem-score-number"
                    value={scorePercent}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val)) {
                        setScorePercent(Math.min(100, Math.max(0, Math.round(val))));
                      }
                    }}
                  />
                </div>
              </div>

              <label className="agent-field">
                <span className="agent-field-label">Yönetici Gözlem Notu</span>
                <textarea
                  autoFocus
                  rows={4}
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  placeholder="Örn. Büyük TypeScript refaktörlerinde hızlı ve tutarlı, kısa görevlerde tercih edilebilir…"
                />
              </label>

              {error && <div className="agents-error-banner">{error}</div>}
            </div>

            <div className="agent-modal-foot">
              <button
                type="button"
                className="studio-btn"
                disabled={saving}
                onClick={() => setEditingProfile(null)}
              >
                İptal
              </button>
              <button type="submit" className="studio-btn primary" disabled={saving}>
                {saving ? "Kaydediliyor…" : "Değişiklikleri Kaydet"}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}

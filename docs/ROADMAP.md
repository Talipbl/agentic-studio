# Agentic Studio — Geliştirme Yol Haritası

Bu plan, **Observability → Monitoring → Reliable → AI Chains → Content Creation → Vision AI → AI Employees → Scalable** sırasıyla 4 geliştirme dilimine bölünmüştür. Her dilim mevcut branch üzerinden açılan kendi branch'inde geliştirilir, derlenir ve test edilir.

---

## Dilim 1 — Observability + Monitoring + Reliable (Temel Dayanıklılık)

**Branch:** `feature/slice-1-observability-reliability`  
**Amaç:** Her çalıştırmayı `runId` ile izlemek, bellekten uçan kayıtları SQLite’a almak ve yeniden başlatmada iş/onay kaybını kesmek.

### 1.1 Observability (Yapılandırılmış log ve iz)
- **Yeni modül:** `server/src/telemetry.ts`
  - JSON satır loglayıcı (`runId`, `stepId`, `sessionId`, `level`, `event`, `durationMs`, `provider`, `model`, `tokensIn`, `tokensOut`).
  - `server/src/index.ts` içindeki `console.error` ve 500 hata yakalayıcıyı bu loglayıcıya bağla.
- **Veritabanı (`server/src/db.ts`, `schema_version` → `13`):**
  - `run_spans` tablosu: `id`, `run_id`, `parent_span_id`, `kind` (`plan | step | llm | tool | cli`), `name`, `status`, `provider`, `model`, `tokens_in`, `tokens_out`, `latency_ms`, `error`, `created_at`.
- **Bağlantı:** `server/src/graphs/orchestrator-graph.ts`, `server/src/graphs/workflow-graph.ts`, `server/src/chat.ts` içinde adım ve model çağrılarını span olarak kaydet.

### 1.2 Monitoring (Kalıcı çalıştırma geçmişi ve operasyon paneli)
- **Kalıcılık (`server/src/run-bus.ts` + `server/src/db.ts`):**
  - `orchestration_runs` tablosu: `run_id`, `session_id`, `task`, `status`, `started_at`, `finished_at`, `error_summary`.
  - Biten işlerin 30 dakika sonra yalnızca bellek tamponundan düşmesini sağla; özet ve son olaylar SQLite’da kalsın.
- **API (`server/src/index.ts`):**
  - `GET /ops/summary` (aktif iş sayısı, kuyruk, sidecar durumu, son 24 saat hata oranı, p50/p95 adım süresi).
  - `GET /ops/runs/:runId/spans` (tek çalıştırmanın iz ağacı).
- **Alarm kuralları:** `server/src/notifications.ts` üzerinden sidecar düşmesi, takılan adım ve başarısız tekrarlayan görev için bildirim üret.
- **Arayüz:** `src/components/OpsPanel.tsx` + `src/App.tsx` ikincil görünüm sekmesi (`ops`).

### 1.3 Reliable (Kalıcı onay, çökme kurtarma, sınırlı retry)
- **Kalıcı sohbet onayı (`server/src/approvals.ts` + `server/src/db.ts`):**
  - `pending_approvals` tablosu; sunucu açılışında süresi dolmamış bekleyen onayları geri yükle.
- **Çökme sonrası devam (`server/src/graphs/hitl-store.ts`, `server/src/graphs/orchestrator-graph.ts`):**
  - Açılışta `status = 'running'` kalan kayıtları `interrupted` olarak işaretle ve `/orchestrator/runs/interrupted` listesinde “Son checkpoint’ten devam et” aksiyonuyla sun.
- **Sınırlı retry:** `server/src/chat.ts` ve `server/src/cli-adapters/process.ts` için geçici ağ/timeout hatalarında en fazla 2 kez backoff’lu yeniden deneme.
- **Sidecar kurtarma:** `server/src/rag-sidecar.ts` içinde sağlık kontrolü başarısız olursa kontrollü yeniden başlatma (en fazla 3 deneme).

### Doğrulama (Dilim 1)
- `npm run test:server` + yeni testler: `server/src/graphs/recovery.test.ts` (yeniden başlatma sonrası bekleyen onay, span kaydı ve checkpoint devamı).
- `npm run build:all`.

---

## Dilim 2 — AI Chains + Content Creation (Zincir ve Teslim)

**Branch:** `feature/slice-2-chains-content`  
**Amaç:** Mevcut LangGraph motoruna koşul, döngü ve map-reduce eklemek; bunu somut belge/kod teslim şablonlarına bağlamak.

### 2.1 AI Chains
- **Şema (`server/src/workflows.ts`):** `WorkflowStep` içine `condition` (`always | on_success | on_failure`), `maxLoops`, `mapOver` (`files | lines`).
- **Motor (`server/src/graphs/workflow-graph.ts`):** Koşullu kenar (`addConditionalEdges`), `Send` tabanlı dosya listesi map-reduce düğümü ve döngü tavanı (varsayılan 3 tur).
- **Arayüz (`src/components/WorkflowsPanel.tsx`):** Adım koşulu ve döngü limiti seçicisi.

### 2.2 Content Creation
- **Şablonlar (`server/src/workflows.ts`):** `README güncelle`, `PR açıklaması`, `Changelog`, `Teknik özet`, `Commit metni` (`RAG getir → Taslak yaz → Denetçi kontrolü → Revizyon → Kaynaklı kaydet`).
- **Sürümlü dışa aktarma (`server/src/export.ts` + `server/src/rag.ts`):** `exports/<tur>/<slug>-v<N>.md` ve `formatSourcesForAnswer` ile otomatik “Kaynaklar” bölümü.

### Doğrulama (Dilim 2)
- `server/src/graphs/workflow-graph.test.ts` içine koşullu dal, döngü tavanı ve map-reduce testleri.
- `npm run build:all`.

---

## Dilim 3 — Vision AI (Sohbet ve Çalışma Klasörü Görüntü Okuma)

**Branch:** `feature/slice-3-vision-ai`  
**Amaç:** Sohbete ve ajanlara görsel okuma kazandırmak (ekran görüntüsü, mimari diyagram, taranmış PDF).

### 3.1 Multimodal mesaj hattı
- **Veritabanı (`server/src/db.ts`, `schema_version` → `14`):** `message_attachments` tablosu.
- **API (`server/src/index.ts`):** `POST /attachments`, mesajlarda `attachmentIds`.
- **Sağlayıcı uyarlaması (`server/src/chat.ts`):** `openai-compatible` için `image_url`, `ollama` için `images` dizisi (`qwen3-vl`, `gemma4`).

### 3.2 Arayüz, araç ve PDF OCR
- **Arayüz:** Sürükle-bırak / yapıştır görsel ekleme ve önizleme.
- **Araç (`server/src/tools.ts`):** `read_image` aracı (`resolveSafePath` ile).
- **Taranmış PDF (`rag-service/ingest.py`):** Metin katmanı boş PDF sayfalarını görüntüye çevirme seçeneği.

### Doğrulama (Dilim 3)
- Mock OpenAI + Ollama vision payload birim testi.
- `npm run build:all`.

---

## Dilim 4 — AI Employees + Scalable (Rol Kuyruğu ve Yerel Ölçek)

**Branch:** `feature/slice-4-employees-scale`  
**Amaç:** Tek makinede eşzamanlılık ve kuyruk disiplini kurmak; ajanları iş kutusu olan rol sahiplerine dönüştürmek.

### 4.1 Scalable
- **SQLite iş kuyruğu (`server/src/job-queue.ts` + `server/src/db.ts`, `schema_version` → `15`):** `jobs` tablosu, `BEGIN IMMEDIATE` + `UPDATE ... RETURNING`.
- **Eşzamanlılık tavanı:** `MAR_MAX_CONCURRENT_STEPS` (varsayılan 3).
- **Arka plan RAG ingest:** Büyük klasörleri parçalı indeksle ve SSE ilerleme aktar.

### 4.2 AI Employees
- **İş kutusu (`server/src/employees.ts`):** `role_inbox_items` tablosu.
- **Zamanlayıcı bağlantısı (`server/src/assistant.ts`):** Tekrarlayan görev hedefi olarak iş akışı / rol iş kutusu.
- **İstisna onayı ve arayüz:** `src/components/AgentsPanel.tsx` içine “İş kutusu” sekmesi.

### Doğrulama (Dilim 4)
- Kuyruk eşzamanlılık ve retry birim testleri.
- `npm run test:server` + `npm run build:all`.

---

## Kapsam Dışı
- Çok kullanıcılı kimlik doğrulama, Postgres geçişi ve Kubernetes.
- Görüntü/video üretimi ve 300+ SaaS bağlayıcısı.

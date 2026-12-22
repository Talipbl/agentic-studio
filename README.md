# Agentic Studio (v1.0.0)

Windows üzerinde çalışan yerel çok ajanlı masaüstü çalışma alanı. Yerel ve bulut LLM sağlayıcılarını, harici CLI araçlarını, iş akışlarını (AI Chains), yerel RAG ve belleği, kişisel asistanı ve OpenTelemetry gözlemlenebilirliğini tek arayüzde birleştirir.

## Öne Çıkan Özellikler

- **Ajan Stüdyosu (Agent Grid Studio):** Çoklu görev sekmeleri, otonom yönetici orkestrasyonu, canlı ajan kartları, onay/soru akışları ve **Farklı Kaydet** penceresiyle Markdown (`.md`) dışa aktarma.
- **Sağlayıcılar & CLI Araçları:** Ollama ve OpenAI uyumlu API sağlayıcıları; ayrıca yerel CLI kodlama araçlarıyla entegrasyon ve karşılaştırma.
- **İş Akışları (AI Chains) & Kişisel Asistan:** Sıralı ve ekip tabanlı çok adımlı iş akışları, sürümlü çıktı dışa aktarma, notlar ve yapılacaklar yönetimi.
- **Yerel RAG & Bellek:** Çalışma klasörü indeksleme (kod, metin, PDF, DOCX), kaynak/satır referanslı yanıtlar, proje kararları ve oturumlar arası kısa bellek.
- **Güvenlik & Hook Sistemi:** İzin/onay politikaları, gizli anahtar kasası ve olay tabanlı komut hook'ları.
- **Operasyon & OpenTelemetry:** Yerleşik OTLP/HTTP alıcısı, canlı iz (trace) görüntüleyici ve denetim kayıtları.

## Çalıştırma (Tauri Masaüstü)

Birincil yol masaüstü kabuğudur. Tauri penceresi açılınca Node arka uç (`127.0.0.1:47821`) otomatik başlar, pencere kapanınca durur.

```bash
npm install
npm run tauri:dev
```

Üretim kurulum paketi oluşturmak için:

```bash
npm run tauri:build
```

`tauri:build`, önce arayüzü derler, ardından Node sunucusu, gömülü `node.exe`, taşınabilir Python 3.12, RAG paketleri ve MiniLM model önbelleğini `src-tauri/resources/runtime` altına sahneleyip kurulum paketine ekler. Çıktılar:

- `src-tauri/target/release/` uygulama ikilisi
- `src-tauri/target/release/bundle/nsis/` Windows kurulum paketi

NSIS kurulum penceresinde bileşenler seçilebilir:
- **Agentic Studio ve Node sunucusu** (zorunlu)
- **Python RAG motoru** (varsayılan seçili; LlamaIndex, Chroma, yerel gömü modeli)
- **Masaüstü kısayolu**
- **Başlat menüsü kısayolu**

Varsayılan kurulumda tüm özellikler hedef makinede ek Python/Node kurulumu olmadan çalışır. RAG bileşeni kaldırılırsa uygulama SQLite FTS5 yedeğine düşer.

Gereksinimler (geliştirme / paketleme): Node.js, Python 3.12, Rust, Windows C++ Build Tools. İlk paketlemede gömülü Python indirilir; RAG venv yoksa `npm run rag:setup` çalışır.

> Tauri açıkken ayrıca `npm run server` çalıştırmayın; `47821` portu çakışır.

## Geliştirme (Tarayıcı, İsteğe Bağlı)

```bash
npm install

# Terminal 1: arka uç (http://127.0.0.1:47821)
npm run server

# Terminal 2: arayüz (http://localhost:1420)
npm run dev
```

Sağlık kontrolü: `http://127.0.0.1:47821/health`

Derleme ve test komutları:

```bash
npm run build:all
npm run test:server
npm run stage:desktop
```

## RAG ve Bellek

Görev sohbetinde **Bu klasöre göre yanıtla** açıkken uygulama seçilen çalışma klasörünü indeksler, ilgili parçaları bağlama ekler ve kaynak dosya/satır gösterir. Önceki görev ve sohbet özetleri kısa bellek olarak sonraki yanıtlara taşınır. İndeks durumu ve arama için **Bilgi → RAG** paneli kullanılır.

Varsayılan motor Python yan servisidir (`127.0.0.1:47822`): FastAPI, LlamaIndex, Chroma ve yerel `all-MiniLM-L6-v2` ONNX gömüleri. PDF ve DOCX de indekslenir. Node arka uç bu servisi kendisi başlatır ve kapatır. Python yoksa veya servis düşerse Node + SQLite FTS5 yedeği kullanılır.

```bash
npm run rag:setup
```

Yan servisi elle başlatmak için: `npm run rag`. Üretim LLM çağrıları Node tarafında kalır; Python yalnızca ingest ve retrieve yapar.

## Docker ile Çalıştırma (server + rag + frontend)

Tüm yığını (`rag`, `server`, `jaeger` ve React/Vite `frontend`) tek komutla ayağa kaldırmak için:

```bash
cp .env.example .env # isteğe bağlı port/workspace özelleştirmesi
docker compose up --build -d
```

- Arayüz: `http://localhost:1420` (Nginx üzerinden `/api/*` → `server:47821`)
- Node API sunucusu: `http://localhost:47821/health`
- Python RAG servisi: `http://localhost:47822/health`
- Jaeger UI: `http://localhost:16686`

Durdurmak için `docker compose down` (veriler `server-data`, `rag-data`, `rag-cache` volume'larında kalıcıdır).

## Yerel OpenTelemetry (İzleme)

OpenTelemetry tracing uygulama ile birlikte **otomatik** olarak ayağa kalkar:

- **Masaüstü / yerel (`npm run tauri:dev` veya `npm run server`):** Yerleşik OTLP/HTTP alıcısı `127.0.0.1:4318` üzerinde otomatik başlar. Port `4318` üzerinde zaten harici bir alıcı (`otel-desktop-viewer`, `otel-gui` veya Jaeger) çalışıyorsa doğrudan ona bağlanır.
- **Docker (`docker compose up --build -d`):** `jaeger` servisi (`http://localhost:16686`) diğer servislerle birlikte otomatik başlar.
- Kapatmak için `MAR_OTEL_ENABLED=0` verilebilir. Durum ve span sayısı arayüzdeki **Operasyon** panelinden izlenebilir.

## Komut Hook Sistemi

Ajan, araç, CLI ve orkestrasyon olaylarında özel komut/script çalıştırmak için JSON tabanlı hook dosyaları tanımlanabilir:

- **Proje hook'ları:** `<workspaceDir>/.agentic/hooks.json` (komut yolları çalışma klasörüne göredir)
- **Kullanıcı hook'ları:** `%APPDATA%/AgenticStudio/hooks.json` (komut yolları bu klasöre göredir; önce kullanıcı, sonra proje hook'ları çalışır)

### Örnek `.agentic/hooks.json`

```json
{
  "version": 1,
  "hooks": {
    "preToolUse": [
      {
        "command": "node .agentic/hooks/guard-write.mjs",
        "matcher": "write_file|run_terminal",
        "timeout": 10,
        "failClosed": true
      }
    ]
  }
}
```

### Örnek Node Script (`.agentic/hooks/guard-write.mjs`)

```js
let raw = "";
process.stdin.on("data", (chunk) => (raw += chunk));
process.stdin.on("end", () => {
  const input = JSON.parse(raw);
  const target = String(input.tool_input?.path ?? "");
  if (target.endsWith(".env")) {
    process.stdout.write(
      JSON.stringify({
        permission: "deny",
        user_message: ".env dosyasına yazma hook tarafından engellendi.",
      }),
    );
    return;
  }
  process.stdout.write(JSON.stringify({ permission: "allow" }));
});
```

- Çıkış kodu `0`: stdout JSON kararı (`permission`: `allow` | `deny` | `ask`, `updated_input`, `updated_prompt`, `additional_context`).
- Çıkış kodu `2`: işlemi doğrudan engeller (`deny`).
- Diğer çıkış kodları varsayılan olarak fail-open davranır; `failClosed: true` ile engelleyici yapılır.
- Desteklenen olaylar: `beforeSubmitPrompt`, `preToolUse`, `postToolUse`, `postToolUseFailure`, `beforeShellExecution`, `afterShellExecution`, `beforeReadFile`, `afterFileEdit`, `beforeCliRun`, `afterCliRun`, `subagentStart`, `subagentStop`, `stop`.

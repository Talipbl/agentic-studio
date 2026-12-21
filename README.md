# Multi-Agent-RAG

Windows üzerinde çalışan yerel çok ajanlı masaüstü uygulama.

## Çalıştırma (Tauri)

Birincil yol masaüstü kabuğudur. Tauri penceresi açılınca Node arka uç (`127.0.0.1:47821`) başlar, pencere kapanınca durur.

```bash
npm install
npm run tauri:dev
```

Gereksinimler: Node.js, Python 3.12, Rust, Windows C++ Build Tools.

Arayüz teması tarayıcıdaki stüdyo görünümüyle aynıdır. Tauri açıkken ayrıca `npm run server` çalıştırmayın; 47821 portu çakışır.

## Geliştirme (tarayıcı, isteğe bağlı)

```bash
npm install

# Terminal 1: arka uç (http://127.0.0.1:47821)
npm run server

# Terminal 2: arayüz (http://localhost:1420)
npm run dev
```

Sağlık kontrolü: `http://127.0.0.1:47821/health`

## RAG ve bellek

Görev sohbetinde **Bu klasöre göre yanıtla** açıkken uygulama seçilen çalışma klasörünü indeksler, ilgili parçaları bağlama ekler ve kaynak dosya/satır gösterir. Önceki görev ve sohbet özetleri kısa bellek olarak sonraki yanıtlara taşınır. İndeks durumu ve arama için kenar çubuğundaki **RAG** paneli kullanılır.

Varsayılan motor Python yan servisidir (`127.0.0.1:47822`): FastAPI, LlamaIndex, Chroma ve yerel `all-MiniLM-L6-v2` ONNX gömüleri. PDF ve DOCX de indekslenir. Node arka uç bu servisi kendisi başlatır ve kapatır. Python yoksa veya servis düşerse Node + SQLite FTS5 yedeği kullanılır.

```bash
npm run rag:setup
```

Yan servisi elle başlatmak için: `npm run rag`. Üretim LLM çağrıları Node tarafında kalır; Python yalnızca ingest ve retrieve yapar.

## Docker ile Çalıştırma (server + rag + frontend)

Tüm yığını (`rag`, `server` ve Tauri React/Vite `frontend`) tek komutla ayağa kaldırmak için:

```bash
cp .env.example .env # isteğe bağlı port/workspace özelleştirmesi
docker compose up --build -d
```

- Arayüz (Tauri frontend): `http://localhost:1420` (Nginx üzerinden `/api/*` → `server:47821`)
- Node API sunucusu: `http://localhost:47821/health`
- Python RAG servisi: `http://localhost:47822/health`

Durdurmak için `docker compose down` (veriler `server-data`, `rag-data`, `rag-cache` volume'larında kalıcıdır).

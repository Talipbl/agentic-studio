# Multi-Agent-RAG

Windows üzerinde çalışan yerel çok ajanlı masaüstü uygulama.

## Aşama 0

- Tauri + React + TypeScript arayüz
- Node.js + Hono arka uç (`127.0.0.1:47821`)
- SQLite şeması: ayarlar, sağlayıcılar, ajanlar, sohbetler, mesajlar
- Ana ekranda arka uç sağlık durumu

## Geliştirme (tarayıcı)

Masaüstü kabuğu (Tauri) Aşama 7’ye kadar ertelendi. Şimdilik arayüz tarayıcıda çalışır.

```bash
npm install

# Terminal 1: arka uç (http://127.0.0.1:47821)
npm run server

# Terminal 2: arayüz (http://localhost:1420)
npm run dev
```

Sağlık kontrolü: `http://127.0.0.1:47821/health`

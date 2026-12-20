# Multi-Agent-RAG

Windows üzerinde çalışan yerel çok ajanlı masaüstü uygulama.

## Çalıştırma (Tauri)

Birincil yol masaüstü kabuğudur. Tauri penceresi açılınca Node arka uç (`127.0.0.1:47821`) başlar, pencere kapanınca durur.

```bash
npm install
npm run tauri:dev
```

Gereksinimler: Node.js, Rust, Windows C++ Build Tools.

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

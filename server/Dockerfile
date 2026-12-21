FROM node:22-slim

WORKDIR /app

ENV NODE_ENV=production \
    MAR_HOST=0.0.0.0 \
    MAR_PORT=47821 \
    MAR_DB_PATH=/data/app.db \
    MAR_SECRETS_FILE=/data/secrets.json \
    MAR_RAG_HOST=rag \
    MAR_RAG_PORT=47822 \
    MAR_RAG_URL=http://rag:47822 \
    MAR_OLLAMA_URL=http://host.docker.internal:11434

COPY package.json package-lock.json ./
RUN npm ci

COPY server ./server

RUN mkdir -p /data /workspace

EXPOSE 47821

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=5 \
    CMD node -e "fetch('http://127.0.0.1:47821/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npx", "tsx", "server/src/index.ts"]

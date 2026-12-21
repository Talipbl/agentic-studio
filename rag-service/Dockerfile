FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    MAR_RAG_HOST=0.0.0.0 \
    MAR_RAG_PORT=47822 \
    MAR_RAG_DATA=/data/rag-chroma

WORKDIR /app

COPY rag-service/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir -r requirements.txt

COPY rag-service/app.py rag-service/embeddings.py rag-service/ingest.py rag-service/run.py rag-service/store.py ./

RUN mkdir -p /data/rag-chroma /workspace

EXPOSE 47822

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:47822/health', timeout=3)"

CMD ["python", "run.py"]

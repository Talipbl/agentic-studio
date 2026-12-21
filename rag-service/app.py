from __future__ import annotations

import os
import threading
import uuid
from typing import Any

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from ingest import collect_chunks
from store import delete_index, retrieve, write_index

app = FastAPI(title="Multi-Agent-RAG Python sidecar", version="0.1.0")

_jobs: dict[str, dict[str, Any]] = {}
_jobs_lock = threading.Lock()


class IngestRequest(BaseModel):
    rootPath: str
    indexId: str
    label: str | None = None


class RetrieveRequest(BaseModel):
    query: str
    indexId: str
    limit: int = Field(default=6, ge=1, le=20)


def _set_job(job_id: str, **fields: Any) -> None:
    with _jobs_lock:
        current = _jobs.get(job_id, {})
        current.update(fields)
        _jobs[job_id] = current


def _run_ingest(job_id: str, root_path: str, index_id: str) -> None:
    try:
        file_count, chunks = collect_chunks(root_path)
        chunk_count = write_index(index_id, chunks)
        _set_job(
            job_id,
            status="ready",
            fileCount=file_count,
            chunkCount=chunk_count,
            embeddingMode="python",
            error=None,
        )
    except Exception as error:
        _set_job(job_id, status="error", error=str(error))


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "status": "hazir",
        "service": "multi-agent-rag-python",
        "engine": "llamaindex-chroma",
        "embedding": "all-MiniLM-L6-v2",
    }


@app.post("/ingest")
def ingest(body: IngestRequest) -> dict[str, Any]:
    root = body.rootPath.strip()
    index_id = body.indexId.strip()
    if not root or not index_id:
        raise HTTPException(status_code=400, detail="rootPath ve indexId gerekli.")
    if not os.path.isdir(root):
        raise HTTPException(status_code=400, detail="İndekslenecek klasör bulunamadı.")

    job_id = str(uuid.uuid4())
    _set_job(
        job_id,
        status="indexing",
        indexId=index_id,
        rootPath=root,
        fileCount=0,
        chunkCount=0,
        embeddingMode="python",
        error=None,
    )
    thread = threading.Thread(target=_run_ingest, args=(job_id, root, index_id), daemon=True)
    thread.start()
    return {"jobId": job_id, "status": "indexing", "indexId": index_id}


@app.get("/jobs/{job_id}")
def job_status(job_id: str) -> dict[str, Any]:
    with _jobs_lock:
        job = _jobs.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="İş bulunamadı.")
    return job


@app.post("/retrieve")
def retrieve_chunks(body: RetrieveRequest) -> dict[str, Any]:
    query = body.query.strip()
    if not query:
        raise HTTPException(status_code=400, detail="Arama metni boş olamaz.")
    try:
        hits = retrieve(body.indexId.strip(), query, body.limit)
    except Exception as error:
        raise HTTPException(status_code=500, detail=str(error)) from error
    return {"hits": hits, "indexId": body.indexId, "engine": "python"}


@app.delete("/indexes/{index_id}")
def remove_index(index_id: str) -> dict[str, Any]:
    delete_index(index_id)
    return {"ok": True}

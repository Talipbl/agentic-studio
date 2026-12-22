from __future__ import annotations

import os
from pathlib import Path

import chromadb
from llama_index.core import StorageContext, VectorStoreIndex
from llama_index.core.schema import TextNode
from llama_index.vector_stores.chroma import ChromaVectorStore

from embeddings import LocalMiniLmEmbedding

_client: chromadb.PersistentClient | None = None
_embed: LocalMiniLmEmbedding | None = None


def data_dir() -> Path:
    override = os.environ.get("MAR_RAG_DATA")
    if override:
        path = Path(override)
    else:
        appdata = os.environ.get("APPDATA")
        path = Path(appdata) / "AgenticStudio" / "rag-chroma" if appdata else Path.cwd() / ".data" / "rag-chroma"
    path.mkdir(parents=True, exist_ok=True)
    return path


def client() -> chromadb.PersistentClient:
    global _client
    if _client is None:
        _client = chromadb.PersistentClient(path=str(data_dir()))
    return _client


def embed_model() -> LocalMiniLmEmbedding:
    global _embed
    if _embed is None:
        _embed = LocalMiniLmEmbedding()
    return _embed


def collection_name(index_id: str) -> str:
    safe = "".join(ch if ch.isalnum() else "_" for ch in index_id)
    return f"idx_{safe}"[:63]


def delete_index(index_id: str) -> None:
    name = collection_name(index_id)
    try:
        client().delete_collection(name)
    except Exception:
        pass


def write_index(index_id: str, chunks: list[dict]) -> int:
    delete_index(index_id)
    collection = client().get_or_create_collection(collection_name(index_id))
    vector_store = ChromaVectorStore(chroma_collection=collection)
    storage = StorageContext.from_defaults(vector_store=vector_store)
    nodes = []
    for i, chunk in enumerate(chunks):
        nodes.append(
            TextNode(
                text=chunk["content"],
                id_=f"{index_id}_{i}",
                metadata={
                    "index_id": index_id,
                    "rel_path": chunk["relPath"],
                    "start_line": int(chunk["startLine"]),
                    "end_line": int(chunk["endLine"]),
                },
            )
        )
    if not nodes:
        return 0
    VectorStoreIndex(nodes, storage_context=storage, embed_model=embed_model(), show_progress=False)
    return len(nodes)


def retrieve(index_id: str, query: str, limit: int = 6) -> list[dict]:
    name = collection_name(index_id)
    try:
        collection = client().get_collection(name)
    except Exception:
        return []
    vector_store = ChromaVectorStore(chroma_collection=collection)
    index = VectorStoreIndex.from_vector_store(vector_store, embed_model=embed_model())
    retriever = index.as_retriever(similarity_top_k=max(1, min(limit, 20)))
    hits = []
    for node in retriever.retrieve(query):
        meta = node.node.metadata or {}
        score = float(node.score or 0)
        snippet = " ".join((node.node.get_content() or "").split())
        if len(snippet) > 420:
            snippet = snippet[:420] + "…"
        hits.append(
            {
                "kind": "file",
                "path": str(meta.get("rel_path") or ""),
                "startLine": int(meta.get("start_line") or 1),
                "endLine": int(meta.get("end_line") or 1),
                "snippet": snippet,
                "score": round(score, 4),
            }
        )
    return hits

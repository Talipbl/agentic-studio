from llama_index.core.embeddings import BaseEmbedding
from chromadb.utils.embedding_functions import DefaultEmbeddingFunction


class LocalMiniLmEmbedding(BaseEmbedding):
    """Chroma'nın yerel ONNX MiniLM modeli. İlk çağrıda model önbelleğe alınır."""

    def __init__(self) -> None:
        super().__init__(model_name="all-MiniLM-L6-v2")
        self._fn = DefaultEmbeddingFunction()

    def _embed(self, texts: list[str]) -> list[list[float]]:
        vectors = self._fn(texts)
        return [list(map(float, vector)) for vector in vectors]

    def _get_query_embedding(self, query: str) -> list[float]:
        return self._embed([query])[0]

    def _get_text_embedding(self, text: str) -> list[float]:
        return self._embed([text])[0]

    def _get_text_embeddings(self, texts: list[str]) -> list[list[float]]:
        return self._embed(texts)

    async def _aget_query_embedding(self, query: str) -> list[float]:
        return self._get_query_embedding(query)

    async def _aget_text_embedding(self, text: str) -> list[float]:
        return self._get_text_embedding(text)

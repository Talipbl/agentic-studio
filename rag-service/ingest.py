from __future__ import annotations

from pathlib import Path

from pypdf import PdfReader
from docx import Document as DocxDocument

SKIP_DIRS = {
    "node_modules",
    ".git",
    "dist",
    "dist-ssr",
    ".data",
    "target",
    "gen",
    "coverage",
    ".next",
    ".turbo",
    ".cache",
    ".venv",
    "__pycache__",
}

TEXT_EXTENSIONS = {
    ".md",
    ".txt",
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".json",
    ".css",
    ".html",
    ".yml",
    ".yaml",
    ".toml",
    ".sql",
    ".py",
    ".rs",
    ".go",
    ".java",
    ".c",
    ".h",
    ".cpp",
    ".xml",
    ".csv",
    ".ini",
}

MAX_FILE_BYTES = 2_000_000
MAX_FILES = 4000
CHUNK_SIZE = 900
CHUNK_OVERLAP = 140


def _chunk_text(content: str) -> list[dict]:
    lines = content.replace("\r\n", "\n").split("\n")
    chunks: list[dict] = []
    buffer: list[str] = []
    start_line = 1
    size = 0

    def flush(end_line: int) -> None:
        text = "\n".join(buffer).strip()
        if text:
            chunks.append({"startLine": start_line, "endLine": end_line, "content": text})

    for index, line in enumerate(lines):
        buffer.append(line)
        size += len(line) + 1
        if size >= CHUNK_SIZE:
            flush(index + 1)
            overlap: list[str] = []
            overlap_size = 0
            for item in reversed(buffer):
                overlap.insert(0, item)
                overlap_size += len(item) + 1
                if overlap_size >= CHUNK_OVERLAP:
                    break
            buffer = overlap
            start_line = index + 2 - len(overlap)
            size = overlap_size
    if buffer:
        flush(len(lines))
    return chunks


def _read_pdf(path: Path) -> list[dict]:
    reader = PdfReader(str(path))
    chunks: list[dict] = []
    for page_no, page in enumerate(reader.pages, start=1):
        text = (page.extract_text() or "").strip()
        if not text:
            continue
        for chunk in _chunk_text(text):
            chunks.append(
                {
                    "startLine": page_no,
                    "endLine": page_no,
                    "content": chunk["content"],
                    "page": page_no,
                }
            )
    return chunks


def _read_docx(path: Path) -> list[dict]:
    document = DocxDocument(str(path))
    text = "\n".join(paragraph.text for paragraph in document.paragraphs if paragraph.text.strip())
    return _chunk_text(text)


def collect_chunks(root_path: str) -> tuple[int, list[dict]]:
    root = Path(root_path).resolve()
    files: list[Path] = []

    for path in root.rglob("*"):
        if len(files) >= MAX_FILES:
            break
        if not path.is_file():
            continue
        if any(part.startswith(".") or part in SKIP_DIRS for part in path.relative_to(root).parts[:-1]):
            continue
        if path.name.startswith("."):
            continue
        suffix = path.suffix.lower()
        if suffix not in TEXT_EXTENSIONS and suffix not in {".pdf", ".docx"} and path.name.lower() not in {
            "readme",
            "license",
            "dockerfile",
        }:
            continue
        try:
            size = path.stat().st_size
        except OSError:
            continue
        if size <= 0 or size > MAX_FILE_BYTES:
            continue
        files.append(path)

    prepared: list[dict] = []
    for path in files:
        rel = path.relative_to(root).as_posix()
        suffix = path.suffix.lower()
        try:
            if suffix == ".pdf":
                chunks = _read_pdf(path)
            elif suffix == ".docx":
                chunks = _read_docx(path)
            else:
                raw = path.read_text(encoding="utf-8", errors="ignore")
                if not raw.strip() or "\x00" in raw:
                    continue
                chunks = _chunk_text(raw)
        except Exception:
            continue
        for chunk in chunks:
            prepared.append({"relPath": rel, **chunk})
    return len(files), prepared

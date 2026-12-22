import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import uvicorn

if __name__ == "__main__":
    host = os.environ.get("MAR_RAG_HOST", "127.0.0.1")
    port = int(os.environ.get("MAR_RAG_PORT", "47822"))
    uvicorn.run("app:app", host=host, port=port, reload=False)

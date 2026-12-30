import os

import uvicorn

from .app import create_app

if __name__ == "__main__":
    uvicorn.run(
        create_app(),
        host=os.environ.get("SERPENTLAB_HOST", "127.0.0.1"),
        port=int(os.getenv("PORT") or os.getenv("SERPENTLAB_PORT", "8000")),
        workers=1,
    )

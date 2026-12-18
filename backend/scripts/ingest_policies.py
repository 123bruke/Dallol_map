from __future__ import annotations

import asyncio

from backend.app.services.knowledge import knowledge_service


async def main() -> None:
    import json
    from asyncio import to_thread
    result = await to_thread(knowledge_service.ingest_directory)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    asyncio.run(main())

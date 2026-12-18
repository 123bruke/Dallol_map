from __future__ import annotations

import json
import time
from typing import Any

from backend.app.settings import settings

_memory: dict[str, tuple[float, Any]] = {}
_redis_client = None


def _redis():
    global _redis_client
    if not settings.redis_url:
        return None
    if _redis_client is None:
        import redis.asyncio as redis_async
        _redis_client = redis_async.from_url(settings.redis_url, decode_responses=True, socket_connect_timeout=2)
    return _redis_client


async def cache_get(key: str) -> Any | None:
    client = _redis()
    if client is not None:
        try:
            value = await client.get(key)
            return json.loads(value) if value else None
        except Exception:
            pass
    entry = _memory.get(key)
    if entry and entry[0] > time.monotonic():
        return entry[1]
    _memory.pop(key, None)
    return None


async def cache_set(key: str, value: Any, ttl_seconds: int = 600) -> None:
    client = _redis()
    if client is not None:
        try:
            await client.set(key, json.dumps(value), ex=ttl_seconds)
            return
        except Exception:
            pass
    _memory[key] = (time.monotonic() + ttl_seconds, value)


async def cache_health() -> dict[str, Any]:
    client = _redis()
    if client is None:
        return {"configured": False, "available": True, "mode": "in-process memory fallback"}
    try:
        await client.ping()
        return {"configured": True, "available": True, "mode": "Redis"}
    except Exception as exc:
        return {"configured": True, "available": False, "mode": "in-process memory fallback", "error": type(exc).__name__}

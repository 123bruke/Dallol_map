from __future__ import annotations

import json
from typing import Any

from mcp import Client

from backend.app.settings import settings

SERVER_URLS = {
    "gis": settings.mcp_gis_url,
    "database": settings.mcp_database_url,
    "knowledge": settings.mcp_knowledge_url,
}


async def call_mcp(server: str, tool_name: str, arguments: dict[str, Any]) -> dict[str, Any]:
    url = SERVER_URLS[server]
    async with Client(url) as client:
        result = await client.call_tool(tool_name, arguments)
    if result.is_error:
        messages = [getattr(block, "text", "MCP tool failed") for block in result.content]
        raise RuntimeError("; ".join(messages))
    if result.structured_content is not None:
        return result.structured_content
    for block in result.content:
        text = getattr(block, "text", None)
        if text:
            try:
                return json.loads(text)
            except json.JSONDecodeError:
                return {"result": text}
    return {}


async def check_mcp_servers() -> dict[str, bool]:
    status: dict[str, bool] = {}
    for name, url in SERVER_URLS.items():
        try:
            async with Client(url) as client:
                await client.list_tools()
            status[name] = True
        except Exception:
            status[name] = False
    return status


async def discover_mcp_tools() -> list[dict[str, Any]]:
    discovered: list[dict[str, Any]] = []
    for server_name, url in SERVER_URLS.items():
        try:
            async with Client(url) as client:
                result = await client.list_tools()
                for tool in result.tools:
                    discovered.append({
                        "server": server_name,
                        "name": tool.name,
                        "title": tool.title,
                        "description": tool.description,
                        "input_schema": tool.input_schema,
                    })
        except Exception as exc:
            discovered.append({"server": server_name, "available": False, "error": type(exc).__name__})
    return discovered

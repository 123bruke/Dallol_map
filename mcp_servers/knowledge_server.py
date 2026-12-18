from __future__ import annotations

from typing import Any
import asyncio

from mcp.server import MCPServer

from backend.app.services.knowledge import knowledge_service

mcp = MCPServer("SmartMap GraphRAG and Policy Tools")


@mcp.tool(description="Hybrid retrieval over policy documents using Chroma vector search and Neo4j graph relationships, with a local keyword fallback.")
async def search_policy_graph(query: str, limit: int = 5) -> dict[str, Any]:
    if not query.strip():
        raise ValueError("Query cannot be empty")
    return await asyncio.to_thread(knowledge_service.search, query, max(1, min(limit, 10)))


@mcp.tool(description="Ingest Markdown policy documents from the configured knowledge_base/policies directory into ChromaDB and Neo4j. Requires Gemini embeddings when Chroma is used.")
async def ingest_policy_documents() -> dict[str, Any]:
    return await asyncio.to_thread(knowledge_service.ingest_directory)


if __name__ == "__main__":
    mcp.run(transport="streamable-http", host="0.0.0.0", port=8003, stateless_http=True)

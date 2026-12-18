from __future__ import annotations

from fastapi import APIRouter, HTTPException

from backend.app.agents.workflow import run_map_request
from backend.app.schemas.models import ChatRequest, ChatResponse
from backend.app.services.mcp_client import check_mcp_servers, discover_mcp_tools
from backend.app.services.cache import cache_health
from backend.app.settings import settings

router = APIRouter()


@router.get("/health")
async def health():
    servers = await check_mcp_servers()
    return {
        "status": "ok" if servers and all(servers.values()) else "degraded",
        "app": settings.app_name,
        "gemini_configured": bool(settings.gemini_api_key),
        "gemini_model": settings.gemini_model,
        "mcp_servers": servers,
        "cache": await cache_health(),
    }


@router.get("/agents")
async def agents():
    return {
        "orchestrator": "LangGraph",
        "llm": settings.gemini_model,
        "agents": [
            {"id": "intent", "name": "Intent Understanding", "role": "Convert natural language into a typed map plan."},
            {"id": "geospatial", "name": "Geospatial Retrieval", "role": "Geocode locations and retrieve OSM/PostGIS features through MCP."},
            {"id": "graphrag", "name": "Policy GraphRAG", "role": "Retrieve policy chunks from Chroma and expand related Neo4j graph links."},
            {"id": "composer", "name": "Map Response Composer", "role": "Explain validated map results and return map layers."},
        ],
    }


@router.post("/chat", response_model=ChatResponse)
async def chat(payload: ChatRequest):
    try:
        return await run_map_request(payload.message, payload.conversation_id)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Map workflow failed: {type(exc).__name__}: {exc}") from exc


@router.get("/tools")
async def tools():
    """Discover tools exposed by the connected MCP servers."""
    return {"tools": await discover_mcp_tools()}

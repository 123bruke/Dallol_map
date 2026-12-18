from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


class ChatRequest(BaseModel):
    message: str = Field(min_length=2, max_length=4000)
    conversation_id: str | None = None
    map_context: dict[str, Any] = Field(default_factory=dict)


class ChatResponse(BaseModel):
    conversation_id: str
    answer: str
    geojson: dict[str, Any] = Field(default_factory=lambda: {"type": "FeatureCollection", "features": []})
    layers: list[dict[str, Any]] = Field(default_factory=list)
    center: dict[str, Any] | None = None
    trace: list[str] = Field(default_factory=list)
    sources: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)


class MapIntent(BaseModel):
    location: str = "Adama, Ethiopia"
    categories: list[str] = Field(default_factory=list)
    radius_m: int = Field(default=5000, ge=100, le=50000)
    needs_policy: bool = False
    analysis: str | None = None
    user_goal: str = "Show requested geographic information on a map."


class HealthResponse(BaseModel):
    status: Literal["ok", "degraded"]
    app: str
    gemini_configured: bool
    mcp_servers: dict[str, bool]

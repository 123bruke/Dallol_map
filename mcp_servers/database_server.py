from __future__ import annotations

from typing import Any

import asyncpg
from mcp.server import MCPServer

from backend.app.settings import settings

mcp = MCPServer("SmartMap PostGIS Tools")


async def _connect():
    if not settings.postgis_dsn:
        raise RuntimeError("POSTGIS_DSN is not configured")
    return await asyncpg.connect(settings.postgis_dsn, timeout=8)


@mcp.tool(description="Search indexed PostGIS point features near a WGS84 coordinate. This tool uses fixed parameterized SQL against the geo_features table; it does not accept arbitrary SQL.")
async def search_postgis_places(latitude: float, longitude: float, category: str = "all", radius_m: int = 5000, limit: int = 150) -> dict[str, Any]:
    if not (-90 <= latitude <= 90 and -180 <= longitude <= 180):
        raise ValueError("Invalid coordinates")
    if not (100 <= radius_m <= 50000):
        raise ValueError("radius_m must be between 100 and 50000")
    if category not in {"all", "hospital", "school", "university", "pharmacy", "restaurant", "park", "road"}:
        raise ValueError(f"Unsupported category: {category}")
    conn = await _connect()
    try:
        rows = await conn.fetch(
            """
            SELECT id::text AS id, name, category, properties,
                   ST_AsGeoJSON(geom)::json AS geometry,
                   ST_Distance(geom::geography, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography) AS distance_m
            FROM geo_features
            WHERE ST_DWithin(geom::geography, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography, $3)
              AND ($4 = 'all' OR category = $4)
            ORDER BY distance_m ASC
            LIMIT $5
            """,
            longitude, latitude, radius_m, category, max(1, min(limit, 500)),
        )
        features = []
        for row in rows:
            properties = dict(row["properties"] or {})
            properties.update({"id": row["id"], "name": row["name"], "category": row["category"], "source": "PostGIS", "distance_m": round(row["distance_m"], 1)})
            features.append({"type": "Feature", "id": row["id"], "geometry": row["geometry"], "properties": properties})
        return {"type": "FeatureCollection", "features": features, "count": len(features), "source": "PostGIS", "available": True}
    finally:
        await conn.close()


@mcp.tool(description="Check whether the configured PostGIS database is reachable and the geo_features table exists.")
async def postgis_health() -> dict[str, Any]:
    try:
        conn = await _connect()
        try:
            version = await conn.fetchval("SELECT PostGIS_Full_Version()")
            exists = await conn.fetchval("SELECT to_regclass('public.geo_features') IS NOT NULL")
            return {"available": True, "postgis_version": version, "geo_features_table": bool(exists)}
        finally:
            await conn.close()
    except Exception as exc:
        return {"available": False, "error": f"{type(exc).__name__}: {exc}"}


if __name__ == "__main__":
    mcp.run(transport="streamable-http", host="0.0.0.0", port=8002, stateless_http=True)

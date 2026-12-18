from __future__ import annotations

from typing import Any

from mcp.server import MCPServer
from backend.app.services.geo import geocode_location as resolve_location
from backend.app.services.geo import haversine_m, search_osm_places as osm_search

mcp = MCPServer("SmartMap GIS Tools")


@mcp.tool(description="Geocode a place name into latitude and longitude using OpenStreetMap Nominatim.")
async def geocode_location(location: str) -> dict[str, Any]:
    return await resolve_location(location)


@mcp.tool(description="Search OpenStreetMap for a category of places around a coordinate. Categories: hospital, school, university, pharmacy, restaurant, park, road.")
async def search_osm_places(latitude: float, longitude: float, category: str, radius_m: int = 5000, limit: int = 120) -> dict[str, Any]:
    return await osm_search(latitude, longitude, category, radius_m, limit)


@mcp.tool(description="Calculate straight-line distance in meters between two WGS84 coordinates.")
async def calculate_distance(lat1: float, lon1: float, lat2: float, lon2: float) -> dict[str, float]:
    return {"distance_m": round(haversine_m(lat1, lon1, lat2, lon2), 2), "distance_km": round(haversine_m(lat1, lon1, lat2, lon2) / 1000, 3)}


if __name__ == "__main__":
    mcp.run(transport="streamable-http", host="0.0.0.0", port=8001, stateless_http=True)
# code streaming sections  
from __future__ import annotations

import hashlib
import json
import math
import re
from typing import Any

import httpx

from backend.app.settings import settings
from backend.app.services.cache import cache_get, cache_set

CATEGORY_TAGS: dict[str, list[tuple[str, str]]] = {
    "hospital": [("amenity", "hospital"), ("amenity", "clinic"), ("healthcare", "hospital")],
    "school": [("amenity", "school"), ("amenity", "university"), ("amenity", "college")],
    "university": [("amenity", "university"), ("amenity", "college")],
    "pharmacy": [("amenity", "pharmacy")],
    "restaurant": [("amenity", "restaurant"), ("amenity", "cafe")],
    "park": [("leisure", "park"), ("leisure", "garden")],
    "road": [("highway", "primary"), ("highway", "secondary"), ("highway", "tertiary"), ("highway", "residential")],
}

CATEGORY_SYNONYMS = {
    "hospitals": "hospital", "clinics": "hospital", "healthcare": "hospital", "health center": "hospital", "health centers": "hospital", "medical center": "hospital",
    "schools": "school", "universities": "university", "colleges": "university",
    "pharmacies": "pharmacy", "roads": "road", "parks": "park", "restaurants": "restaurant",
}


def normalize_category(category: str) -> str:
    value = re.sub(r"\s+", " ", category.lower().strip())
    return CATEGORY_SYNONYMS.get(value, value)


async def geocode_location(location: str) -> dict[str, Any]:
    """Resolve a human place name with Nominatim (OpenStreetMap)."""
    if not location.strip():
        raise ValueError("Location cannot be empty")
    cache_key = "geo:geocode:" + hashlib.sha1(location.lower().strip().encode()).hexdigest()
    cached = await cache_get(cache_key)
    if cached:
        return cached
    headers = {"User-Agent": settings.osm_user_agent}
    params = {"q": location, "format": "jsonv2", "limit": 1, "addressdetails": 1}
    async with httpx.AsyncClient(timeout=25, headers=headers) as client:
        response = await client.get(f"{settings.nominatim_url.rstrip('/')}/search", params=params)
        response.raise_for_status()
        results = response.json()
    if not results:
        raise LookupError(f"No geographic match found for '{location}'. Try a more specific place name.")
    result = results[0]
    resolved = {
        "lat": float(result["lat"]),
        "lon": float(result["lon"]),
        "display_name": result.get("display_name", location),
        "osm_type": result.get("osm_type"),
        "osm_id": result.get("osm_id"),
        "boundingbox": result.get("boundingbox"),
        "source": "Nominatim / OpenStreetMap",
    }
    await cache_set(cache_key, resolved, ttl_seconds=86400)
    return resolved


def _category_filter(category: str) -> str:
    category = normalize_category(category)
    tags = CATEGORY_TAGS.get(category)
    if not tags:
        tags = [("amenity", category)]
    fragments = []
    for key, value in tags:
        escaped = value.replace('"', '')
        if category == "road" and key == "highway":
            fragments.append(f'way(around:{{radius}},{{lat}},{{lon}})["{key}"="{escaped}"];')
        else:
            fragments.extend([
                f'node(around:{{radius}},{{lat}},{{lon}})["{key}"="{escaped}"];',
                f'way(around:{{radius}},{{lat}},{{lon}})["{key}"="{escaped}"];',
            ])
    return "\n".join(fragments)


async def search_osm_places(lat: float, lon: float, category: str, radius_m: int = 5000, limit: int = 120) -> dict[str, Any]:
    """Search OpenStreetMap Overpass and return GeoJSON features."""
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise ValueError("Invalid latitude/longitude")
    if not (100 <= radius_m <= 50000):
        raise ValueError("radius_m must be between 100 and 50000")
    if not (1 <= limit <= 500):
        raise ValueError("limit must be between 1 and 500")
    category = normalize_category(category)
    if category not in CATEGORY_TAGS:
        raise ValueError(f"Unsupported category: {category}")
    cache_payload = json.dumps([round(lat, 5), round(lon, 5), category, radius_m, limit])
    cache_key = "geo:osm:" + hashlib.sha1(cache_payload.encode()).hexdigest()
    cached = await cache_get(cache_key)
    if cached:
        return cached

    query = "[out:json][timeout:25];\n(\n" + _category_filter(category) + "\n);\nout center tags geom;"
    query = query.replace("{radius}", str(radius_m)).replace("{lat}", str(lat)).replace("{lon}", str(lon))
    headers = {"User-Agent": settings.osm_user_agent}
    async with httpx.AsyncClient(timeout=45, headers=headers) as client:
        response = await client.post(settings.overpass_url, data={"data": query})
        response.raise_for_status()
        payload = response.json()

    features: list[dict[str, Any]] = []
    for element in payload.get("elements", [])[:limit]:
        tags = element.get("tags", {})
        element_type = element.get("type")
        geometry: dict[str, Any] | None = None
        if element_type == "node" and "lat" in element and "lon" in element:
            geometry = {"type": "Point", "coordinates": [element["lon"], element["lat"]]}
        elif element_type in {"way", "relation"}:
            coords = [[p["lon"], p["lat"]] for p in element.get("geometry", []) if "lon" in p and "lat" in p]
            if len(coords) >= 2:
                geometry = {"type": "LineString", "coordinates": coords} if normalize_category(category) == "road" else {
                    "type": "Point",
                    "coordinates": [element.get("center", {}).get("lon", sum(p[0] for p in coords) / len(coords)),
                                    element.get("center", {}).get("lat", sum(p[1] for p in coords) / len(coords))],
                }
            elif element.get("center"):
                geometry = {"type": "Point", "coordinates": [element["center"]["lon"], element["center"]["lat"]]}
        if not geometry:
            continue
        title = tags.get("name") or tags.get("name:en") or f"Unnamed {normalize_category(category)}"
        feature_id = f"{element_type}/{element.get('id')}"
        features.append({
            "type": "Feature",
            "id": feature_id,
            "geometry": geometry,
            "properties": {
                "id": feature_id,
                "name": title,
                "category": normalize_category(category),
                "source": "OpenStreetMap",
                "osm_type": element_type,
                "osm_id": element.get("id"),
                "tags": {k: v for k, v in tags.items() if k in {"amenity", "healthcare", "highway", "leisure", "operator", "website"}},
            },
        })
    result = {"type": "FeatureCollection", "features": features, "source": "OpenStreetMap / Overpass", "count": len(features)}
    await cache_set(cache_key, result, ttl_seconds=900)
    return result


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    if not (-90 <= lat1 <= 90 and -90 <= lat2 <= 90 and -180 <= lon1 <= 180 and -180 <= lon2 <= 180):
        raise ValueError("Coordinates must be valid WGS84 latitude/longitude values")
    radius = 6_371_000
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * radius * math.asin(math.sqrt(a))

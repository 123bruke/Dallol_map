from __future__ import annotations

import json
import re
from typing import Any

from backend.app.schemas.models import MapIntent
from backend.app.settings import settings
from backend.app.services.geo import normalize_category

CATEGORY_WORDS = {
    "hospital": ["hospital", "hospitals", "clinic", "clinics", "health center", "healthcare"],
    "school": ["school", "schools"],
    "university": ["university", "universities", "college", "colleges"],
    "pharmacy": ["pharmacy", "pharmacies"],
    "restaurant": ["restaurant", "restaurants", "cafe", "cafes"],
    "park": ["park", "parks", "garden", "gardens"],
    "road": ["road", "roads", "street", "streets", "highway", "highways"],
}


def deterministic_intent(message: str) -> MapIntent:
    text = message.lower()
    categories = [category for category, words in CATEGORY_WORDS.items() if any(word in text for word in words)]
    radius_match = re.search(r"(\d+(?:\.\d+)?)\s*(km|kilometers?|m|meters?)", text)
    radius_m = 5000
    if radius_match:
        amount = float(radius_match.group(1))
        radius_m = int(amount * 1000 if radius_match.group(2).startswith("k") else amount)
    radius_m = max(100, min(radius_m, 50000))

    location = settings.default_map_location
    patterns = [
        r"\b(?:map|mapping)\s+of\s+(.+?)(?=\s+(?:showing|with|including|within|that)\b|[,.;!?]|$)",
        r"\b(?:in|around|near|within|at|of)\s+([A-Z][\w'’.-]*(?:\s+[A-Z][\w'’.-]*){0,4}(?:,\s*[A-Z][\w'’.-]*)?)",
        r"\b(?:in|around|near|within|at|of)\s+([a-z][\w'’.-]*(?:\s+[a-z][\w'’.-]*){0,3})",
    ]
    for pattern in patterns:
        match = re.search(pattern, message)
        if match:
            candidate = match.group(1).strip(" .,!?")
            if candidate and candidate.lower() not in {"the area", "my area", "this area", "5 km", "10 km"}:
                location = candidate if "," in candidate or "ethiopia" in candidate.lower() else f"{candidate}, Ethiopia"
                break

    needs_policy = any(word in text for word in ["policy", "regulation", "planning", "accessibility", "underserved", "land use", "environmental", "compliance"])
    analysis = "accessibility" if any(word in text for word in ["access", "accessible", "underserved", "coverage", "nearest"]) else None
    return MapIntent(
        location=location,
        categories=categories or [],
        radius_m=radius_m,
        needs_policy=needs_policy,
        analysis=analysis,
        user_goal=message.strip(),
    )


async def understand_intent(message: str) -> tuple[MapIntent, str]:
    """Use Gemini to structure the request; deterministic parsing remains available offline."""
    if not settings.gemini_api_key:
        return deterministic_intent(message), "rules-fallback"
    try:
        from google import genai
        from google.genai import types

        client = genai.Client(api_key=settings.gemini_api_key)
        prompt = f"""Convert this natural-language map request into JSON only.
Schema: {{"location": string, "categories": string[], "radius_m": integer, "needs_policy": boolean, "analysis": string|null, "user_goal": string}}.
Allowed categories: hospital, school, university, pharmacy, restaurant, park, road.
Use a specific location from the request; if missing use {settings.default_map_location!r}.
Radius must be from 100 to 50000 meters. Do not invent data or claim a location exists.
Request: {message}"""
        response = await client.aio.models.generate_content(
            model=settings.gemini_model,
            contents=prompt,
            config=types.GenerateContentConfig(response_mime_type="application/json"),
        )
        data: dict[str, Any] = json.loads(response.text or "{}")
        intent = MapIntent.model_validate(data)
        normalized = [normalize_category(category) for category in intent.categories]
        intent.categories = list(dict.fromkeys([category for category in normalized if category in CATEGORY_WORDS]))
        intent.radius_m = max(100, min(intent.radius_m, 50000))
        return intent, "gemini"
    except Exception:
        return deterministic_intent(message), "rules-fallback (Gemini unavailable or returned invalid output)"

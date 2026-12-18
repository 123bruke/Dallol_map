from backend.app.services.geo import haversine_m, normalize_category
from backend.app.services.intent import deterministic_intent


def test_intent_extracts_location_category_and_radius():
    result = deterministic_intent("Show hospitals and universities in Adama within 7 km")
    assert result.location.lower().startswith("adama")
    assert "hospital" in result.categories
    assert "university" in result.categories
    assert result.radius_m == 7000


def test_intent_extracts_place_from_map_of_phrase():
    result = deterministic_intent("Generate a 3D map of Addis Ababa showing hospitals and roads")
    assert result.location == "Addis Ababa, Ethiopia"
    assert "hospital" in result.categories
    assert "road" in result.categories


def test_intent_extracts_place_after_distance_phrase():
    result = deterministic_intent("Find universities within 8 km of Bishoftu")
    assert result.location == "Bishoftu, Ethiopia"
    assert result.radius_m == 8000
    assert "university" in result.categories


def test_intent_detects_policy_request():
    result = deterministic_intent("Find hospitals in Bishoftu and search healthcare accessibility policy")
    assert result.needs_policy is True
    assert "hospital" in result.categories


def test_haversine_distance_is_reasonable():
    distance = haversine_m(0, 0, 0, 1)
    assert 111_000 < distance < 112_000


def test_haversine_rejects_invalid_coordinates():
    import pytest

    with pytest.raises(ValueError):
        haversine_m(91, 0, 0, 0)


def test_category_normalization():
    assert normalize_category("hospitals") == "hospital"
    assert normalize_category("roads") == "road"


def test_memory_cache_round_trip():
    import asyncio
    from backend.app.services.cache import cache_get, cache_set

    async def run():
        await cache_set("test:cache:key", {"ok": True}, ttl_seconds=30)
        assert await cache_get("test:cache:key") == {"ok": True}

    asyncio.run(run())


def test_policy_front_matter_is_preserved():
    from pathlib import Path
    from backend.app.services.knowledge import KnowledgeService

    metadata, body = KnowledgeService()._parse_document(
        Path("regional-health-policy.md"),
        "---\ntitle: Regional Health Policy\nissuer: Ministry of Health\njurisdiction: Ethiopia\npublication_date: 2026-01-10\nsource_url: https://example.org/policy\nlicense: Open Government License\n---\n\nVerified source text with sufficient detail for retrieval.",
    )
    assert metadata["title"] == "Regional Health Policy"
    assert metadata["issuer"] == "Ministry of Health"
    assert metadata["jurisdiction"] == "Ethiopia"
    assert "Verified source text" in body

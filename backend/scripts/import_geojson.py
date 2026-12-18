from __future__ import annotations

import argparse
import asyncio
import json
from pathlib import Path
from typing import Any

import asyncpg

from backend.app.settings import settings


async def import_file(path: Path) -> int:
    if not settings.postgis_dsn:
        raise RuntimeError("POSTGIS_DSN must be set in .env")
    payload = json.loads(path.read_text(encoding="utf-8"))
    if payload.get("type") != "FeatureCollection":
        raise ValueError("Input must be a GeoJSON FeatureCollection")
    conn = await asyncpg.connect(settings.postgis_dsn)
    count = 0
    try:
        for index, feature in enumerate(payload.get("features", [])):
            geometry = feature.get("geometry")
            if not geometry:
                continue
            properties: dict[str, Any] = feature.get("properties") or {}
            feature_id = str(feature.get("id") or properties.get("id") or f"{path.stem}-{index}")
            name = str(properties.get("name") or feature_id)
            category = str(properties.get("category") or "other")
            await conn.execute(
                """
                INSERT INTO geo_features (id, name, category, properties, geom)
                VALUES ($1, $2, $3, $4::jsonb, ST_SetSRID(ST_GeomFromGeoJSON($5), 4326))
                ON CONFLICT (id) DO UPDATE SET
                  name = EXCLUDED.name, category = EXCLUDED.category,
                  properties = EXCLUDED.properties, geom = EXCLUDED.geom
                """,
                feature_id, name, category, json.dumps(properties), json.dumps(geometry),
            )
            count += 1
    finally:
        await conn.close()
    return count


async def main() -> None:
    parser = argparse.ArgumentParser(description="Import a GeoJSON FeatureCollection into SmartMap AI PostGIS.")
    parser.add_argument("file", type=Path, help="Path to a GeoJSON FeatureCollection")
    args = parser.parse_args()
    count = await import_file(args.file)
    print(f"Imported or updated {count} features from {args.file}")


if __name__ == "__main__":
    asyncio.run(main())

CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE IF NOT EXISTS geo_features (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    properties JSONB NOT NULL DEFAULT '{}'::jsonb,
    geom geometry(Geometry, 4326) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS geo_features_geom_gix ON geo_features USING GIST (geom);
CREATE INDEX IF NOT EXISTS geo_features_category_idx ON geo_features (category);

COMMENT ON TABLE geo_features IS 'Imported geographic features used by SmartMap AI PostGIS MCP tools.';

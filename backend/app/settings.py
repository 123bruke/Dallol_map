from __future__ import annotations

from pathlib import Path

from dotenv import load_dotenv
from pydantic_settings import BaseSettings, SettingsConfigDict

PROJECT_ROOT = Path(__file__).resolve().parents[2]
load_dotenv(PROJECT_ROOT / ".env")


class Settings(BaseSettings):
    """Environment-backed application settings."""

    model_config = SettingsConfigDict(extra="ignore", case_sensitive=False)

    app_name: str = "SmartMap AI"
    environment: str = "development"
    api_prefix: str = "/api"
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"

    gemini_api_key: str = ""
    # Gemini 2.5 Flash was retired on Google Cloud on 2026-10-20.
    # Change this value only if your specific API account still supports it.
    gemini_model: str = "gemini-3.8-flash"
    gemini_embedding_model: str = "gemini-embedding-2"

    default_map_location: str = "Adama, Ethiopia"
    osm_user_agent: str = "SmartMapAI/0.1 (configure contact in .env)"
    nominatim_url: str = "https://nominatim.openstreetmap.org"
    overpass_url: str = "https://overpass-api.de/api/interpreter"

    mcp_gis_url: str = "http://127.0.0.1:8001/mcp"
    mcp_database_url: str = "http://127.0.0.1:8002/mcp"
    mcp_knowledge_url: str = "http://127.0.0.1:8003/mcp"

    redis_url: str = ""
    postgis_dsn: str = ""
    neo4j_uri: str = ""
    neo4j_user: str = "neo4j"
    neo4j_password: str = ""
    chroma_host: str = ""
    chroma_port: int = 8000
    chroma_persist_dir: str = "./.smartmap/chroma"
    policy_directory: str = "./knowledge_base/policies"

    @property
    def allowed_origins(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

    @property
    def resolved_policy_directory(self) -> Path:
        path = Path(self.policy_directory)
        return path if path.is_absolute() else PROJECT_ROOT / path

    @property
    def resolved_chroma_directory(self) -> Path:
        path = Path(self.chroma_persist_dir)
        return path if path.is_absolute() else PROJECT_ROOT / path


settings = Settings()

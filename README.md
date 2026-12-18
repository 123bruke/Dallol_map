# SmartMap AI

**Agentic Geospatial Intelligence · Natural-language maps · 2D/3D GIS · MCP · GraphRAG**

SmartMap AI is a full-stack starter application for turning a natural-language request into a searchable geographic map. A user asks for places and layers, the LangGraph workflow interprets the request, calls GIS/database/knowledge MCP tools, and returns GeoJSON that is rendered in MapLibre (2D) or CesiumJS (3D).

> **Project status:** runnable MVP / engineering starter, not a production GIS platform. It includes working application code and real integrations, but production deployment still requires provider credentials, verified datasets, security hardening, operational controls, and broader tests.

## What is included

- **Frontend:** React + TypeScript + Vite, interactive MapLibre 2D map, CesiumJS 3D globe, assistant chat, layer controls, feature inspection, agent trace, service status.
- **Backend:** FastAPI, typed request/response schemas, LangGraph workflow, Gemini request parsing and response composition, deterministic fallback when Gemini is not configured.
- **MCP services:** three independent Streamable HTTP MCP servers.
  - GIS MCP: Nominatim geocoding, Overpass place search, distance calculation.
  - Database MCP: safe, parameterized PostGIS feature search (no free-form SQL tool).
  - Knowledge MCP: policy retrieval, ingestion, ChromaDB vector search and optional Neo4j graph expansion.
- **Spatial data:** PostGIS schema and GeoJSON import utility.
- **Knowledge base:** policy ingestion pipeline; no invented policy documents are included.
- **Infrastructure:** Docker Compose, optional PostGIS/Neo4j/Chroma/Redis profile, environment template, local development instructions. Redis provides a shared cache when enabled; otherwise a small in-process TTL cache is used.

## Architecture

```mermaid
flowchart TD
    U[User natural-language request] --> FE[React + TypeScript]
    FE --> API[FastAPI]
    API --> LG[LangGraph workflow]
    LG --> I[Intent Agent]
    I --> P[Planning Agent]
    P --> GIS[Geospatial Agent]
    GIS --> MG[MCP GIS Server]
    GIS --> MD[MCP PostGIS Server]
    P --> KR[GraphRAG Agent]
    KR --> MK[MCP Knowledge Server]
    MG --> OSM[Nominatim + Overpass]
    MD --> PG[(PostGIS)]
    MK --> CH[(ChromaDB)]
    MK --> NEO[(Neo4j)]
    GIS --> V[Visualization Agent]
    KR --> V
    V --> C[Response Composer]
    C --> FE
    FE --> MAP[MapLibre 2D / CesiumJS 3D]
```

### LangGraph workflow

1. **Intent:** Gemini converts the request into a typed location, category list, radius, and policy/analysis intent. Rule-based parsing is used if no Gemini key is configured or the model call fails.
2. **Planning:** produces an explicit execution plan for the required retrieval steps.
3. **Geospatial retrieval:** geocodes the location via the GIS MCP server, tries PostGIS for each requested category, then falls back to OpenStreetMap Overpass if PostGIS has no matching rows or is unavailable.
4. **Policy GraphRAG:** when policy-related language is detected, queries the Knowledge MCP server. Chroma vector retrieval is used when configured and populated; Neo4j provides relationship expansion when configured. A local keyword fallback is available for Markdown documents.
5. **Visualization:** creates a GeoJSON FeatureCollection and layer metadata.
6. **Response:** summarizes only the returned features and retrieved policy passages.

## Quick start — Windows PowerShell

### 1. Requirements

- Windows 10/11, macOS or Linux.
- Python 3.11+ (Python 3.12 recommended).
- Node.js 22 LTS recommended.
- Docker Desktop with Compose is optional but recommended for the data services.
- Internet connection for OpenStreetMap search and map tiles.
- A Gemini API key for Gemini-powered interpretation/answer generation. The app still runs without it using rule-based request parsing and deterministic summaries.

### 2. Prepare environment

From the project root:

```powershell
Copy-Item .env.example .env
```

Open `.env` and set:

```env
GEMINI_API_KEY=your_google_ai_studio_key
GEMINI_MODEL=gemini-3.8-flash
OSM_USER_AGENT=SmartMapAI/0.1 (your-contact-email@example.com)
```

The model is configurable. **Gemini 2.5 Flash reached its Google Cloud retirement date on October 20, 2026.** Use a currently supported model on your API account. If your specific Gemini API account still accepts `gemini-2.5-flash`, you can change `GEMINI_MODEL` in `.env`; otherwise use the configured newer Flash model.

### 3. Start with Docker Compose (recommended)

The default stack starts the API, three MCP servers, and the frontend. Optional data stores are not started in the default profile, keeping the first run lighter. The app can use live OpenStreetMap data without PostGIS.

```powershell
docker compose up --build
```

Open:

- Frontend: <http://localhost:5173>
- API health: <http://localhost:8000/api/health>
- API docs: <http://localhost:8000/docs>
- GIS MCP endpoint: <http://localhost:8001/mcp>
- PostGIS MCP endpoint: <http://localhost:8002/mcp>
- Knowledge MCP endpoint: <http://localhost:8003/mcp>

Try: `Show hospitals and universities in Adama`.

### 4. Run the optional database profile

The extra services use more RAM. On a 12 GB Windows machine, begin with the default stack first. Start the data profile only when you are ready to use PostGIS, Neo4j, ChromaDB, and Redis.

Set these values in `.env`:

```env
POSTGIS_DSN=postgresql://smartmap:smartmap_dev_password@postgis:5432/smartmap
NEO4J_URI=bolt://neo4j:7687
NEO4J_USER=neo4j
NEO4J_PASSWORD=smartmap_dev_password
CHROMA_HOST=chroma
CHROMA_PORT=8000
REDIS_URL=redis://redis:6379/0
```

Then run:

```powershell
docker compose --profile data up --build
```

Local development passwords in `docker-compose.yml` are for development only. Replace them before any shared or deployed use. Neo4j Browser is available at <http://localhost:7474>; Postgres is published on port `5432`; Chroma is published on host port `8004`; Redis is published on port `6379`.

### 5. Local run without Docker

For the easiest Windows setup, open PowerShell in the project root and run:

```powershell
.\setup.ps1
.\start-local.ps1
```

The setup script creates a virtual environment, installs the Python requirements, and installs frontend packages. The start script opens separate PowerShell windows for the three MCP servers, API, and React frontend. Then open <http://localhost:5173>.

To start the processes manually instead, create a virtual environment at the project root:

```powershell
# Use the Python version installed on your PC (3.11 or 3.12)
py -3.12 -m venv .venv
# If Python 3.12 is not installed, use: py -3.11 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r requirements.txt
```

In five separate PowerShell terminals, from the project root with the same virtual environment activated:

```powershell
$env:PYTHONPATH = (Get-Location).Path
python -m mcp_servers.gis_server
```

```powershell
$env:PYTHONPATH = (Get-Location).Path
python -m mcp_servers.database_server
```

```powershell
$env:PYTHONPATH = (Get-Location).Path
python -m mcp_servers.knowledge_server
```

```powershell
$env:PYTHONPATH = (Get-Location).Path
uvicorn backend.app.main:app --reload --port 8000
```

For local processes, keep the `MCP_*_URL` values in `.env` pointing at `http://127.0.0.1:8001/mcp`, `:8002/mcp`, and `:8003/mcp`. Docker Compose overrides them with internal service names for the API container.

```powershell
cd frontend
npm install
npm run dev
```

For local PostGIS/Neo4j/Chroma, start those services separately and update `.env`. If they are not configured, the PostGIS MCP tool reports the data store as unavailable, while the geographic workflow falls back to OpenStreetMap. The knowledge service can use local Markdown keyword search when no vector/graph services are configured.

## Example requests

- `Show hospitals and clinics in Adama`
- `Find universities within 8 km of Bishoftu`
- `Map parks and restaurants around Addis Ababa`
- `Show main roads and hospitals near Adama`
- `Search the urban planning policy for land-use restrictions in this region`

For policy search, put verified Markdown documents in `knowledge_base/policies/` first. The repository intentionally ships with no fabricated legal or policy text.

## Data ingestion

### Import a GeoJSON file into PostGIS

Prepare a GeoJSON `FeatureCollection`. Each feature should have a geometry and preferably `properties.name` and `properties.category`.

Set `POSTGIS_DSN` in `.env`, ensure the PostGIS service is running, and run:

```powershell
python -m backend.scripts.import_geojson .\path\to\your-data.geojson
```

The importer uses parameterized inserts and `ST_GeomFromGeoJSON`; the database schema and spatial index are created from `database/init.sql`.

### Ingest policy documents

1. Copy `knowledge_base/policies/template.md` to a new Markdown file and fill in the original title, issuer, jurisdiction, publication date, source URL, and license/usage information. The importer preserves these fields in Chroma metadata and Neo4j Policy nodes.
2. Configure `GEMINI_API_KEY` and start ChromaDB. Start Neo4j as well for graph expansion.
3. Run:

```powershell
python -m backend.scripts.ingest_policies
```

The starter creates vector chunks and `Policy` / `PolicyChunk` nodes linked by `HAS_CHUNK`. It does not infer a complete policy ontology. Add reviewed entity extraction and domain-specific graph relationships before using multi-hop policy reasoning in a real planning workflow.

## Useful API endpoints

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/health` | API, Gemini configuration, MCP server, and cache status |
| GET | `/api/agents` | Agent roles and orchestrator information |
| GET | `/api/tools` | Discover tools exposed by the connected MCP servers |
| POST | `/api/chat` | Execute a natural-language map request |
| GET | `/docs` | FastAPI OpenAPI documentation |

Example request body:

```json
{
  "message": "Show hospitals and universities in Adama within 5 km",
  "conversation_id": null,
  "map_context": {}
}
```

## Project structure

```text
smartmap-ai/
├── backend/
│   ├── app/
│   │   ├── agents/             # LangGraph workflow
│   │   ├── api/                # FastAPI endpoints
│   │   ├── schemas/            # Pydantic request/response models
│   │   └── services/           # Gemini, GIS, GraphRAG, MCP client
│   └── scripts/                # GeoJSON and policy ingestion utilities
├── mcp_servers/                # GIS, PostGIS, and Knowledge MCP servers
├── frontend/                   # React + MapLibre + CesiumJS
├── database/                   # PostGIS schema
├── knowledge_base/policies/    # User-supplied verified policy files
├── tests/
├── Dockerfile
├── docker-compose.yml
└── requirements.txt
```

## Important limitations and next engineering steps

- OpenStreetMap Nominatim and Overpass are public community services. They have usage policies, rate limits, availability constraints, and are not guaranteed for high-volume production traffic. Identify your application honestly with `OSM_USER_AGENT`, avoid aggressive repeated queries, and use a suitable hosted or self-managed provider for production.
- OSM data can be missing, stale, or incompletely tagged. A missing result does not prove that a facility or road does not exist.
- Current accessibility wording is intent detection only. This MVP does **not** yet compute a defensible population-weighted service-area model, flood-risk model, or regulatory compliance result.
- Chroma vector retrieval is enabled when a Gemini key and a populated Chroma collection are available. Neo4j enriches retrieved documents when matching Policy nodes exist. No fake policy corpus is bundled.
- 3D mode renders map imagery and geographic features on an ellipsoid. It does not ship licensed 3D building tiles or terrain datasets; connect an appropriate Cesium ion asset or your own 3D Tiles source for richer 3D scenes.
- The initial API stores no durable conversation history; conversation IDs are passed through for future persistence integration.
- Add authentication, rate limiting, audit logs, background jobs, tests for external providers, observability, secure secrets, and production deployment controls before exposing this service publicly.

## Testing

From the project root after installing `requirements.txt`:

```powershell
pytest -q
```

The initial tests cover rule-based intent parsing and distance calculation without calling external services.

## Attribution

- Geographic place data and map tiles: © OpenStreetMap contributors. See <https://www.openstreetmap.org/copyright>.
- 2D map rendering: MapLibre GL JS.
- 3D globe rendering: CesiumJS.

## License

This starter is provided under the MIT License. Third-party libraries, map datasets, and hosted services retain their own licenses and terms.

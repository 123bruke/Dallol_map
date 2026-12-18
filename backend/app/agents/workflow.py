from __future__ import annotations

import json
import uuid
from typing import Any, TypedDict

from langgraph.graph import END, StateGraph

from backend.app.schemas.models import MapIntent
from backend.app.services.intent import understand_intent
from backend.app.services.mcp_client import call_mcp
from backend.app.settings import settings


class WorkflowState(TypedDict, total=False):
    message: str
    conversation_id: str
    intent: dict[str, Any]
    intent_source: str
    plan: list[str]
    center: dict[str, Any]
    features: list[dict[str, Any]]
    policy: dict[str, Any]
    answer: str
    trace: list[str]
    sources: list[str]
    warnings: list[str]
    geojson: dict[str, Any]
    layers: list[dict[str, Any]]


async def understand_node(state: WorkflowState) -> dict[str, Any]:
    intent, source = await understand_intent(state["message"])
    return {
        "intent": intent.model_dump(),
        "intent_source": source,
        "trace": [f"Intent parsed using {source}"],
        "warnings": [],
        "sources": [],
    }


async def planning_node(state: WorkflowState) -> dict[str, Any]:
    intent = MapIntent.model_validate(state["intent"])
    plan = ["Resolve the requested place name", "Search PostGIS and fall back to OpenStreetMap for requested layers"]
    if intent.needs_policy:
        plan.append("Retrieve policy passages and related graph entities")
    plan.extend(["Validate returned geographic features", "Build map layers and a GeoJSON feature collection", "Summarize results and data provenance"])
    trace = list(state.get("trace", []))
    trace.append(f"Planning Agent created a {len(plan)}-step execution plan")
    return {"plan": plan, "trace": trace}


async def geospatial_node(state: WorkflowState) -> dict[str, Any]:
    intent = MapIntent.model_validate(state["intent"])
    trace = list(state.get("trace", []))
    warnings = list(state.get("warnings", []))
    sources = list(state.get("sources", []))
    features: list[dict[str, Any]] = []
    center: dict[str, Any] = {}

    try:
        place = await call_mcp("gis", "geocode_location", {"location": intent.location})
        center = {"lat": float(place["lat"]), "lon": float(place["lon"]), "label": place.get("display_name", intent.location)}
        sources.append("OpenStreetMap Nominatim")
        trace.append(f"Geospatial Agent geocoded {intent.location}")
    except Exception as exc:
        warnings.append(f"Could not geocode '{intent.location}': {exc}")
        return {"center": center, "features": [], "trace": trace, "warnings": warnings, "sources": sources}

    for category in intent.categories:
        category_features: list[dict[str, Any]] = []
        try:
            db_result = await call_mcp("database", "search_postgis_places", {
                "latitude": center["lat"], "longitude": center["lon"],
                "category": category, "radius_m": intent.radius_m, "limit": 150,
            })
            category_features = db_result.get("features", [])
            if category_features:
                sources.append("PostGIS")
                trace.append(f"Retrieved {len(category_features)} {category} feature(s) from PostGIS")
        except Exception:
            trace.append(f"PostGIS unavailable for {category}; trying OpenStreetMap")

        if not category_features:
            try:
                osm_result = await call_mcp("gis", "search_osm_places", {
                    "latitude": center["lat"], "longitude": center["lon"],
                    "category": category, "radius_m": intent.radius_m, "limit": 120,
                })
                category_features = osm_result.get("features", [])
                if category_features:
                    sources.append("OpenStreetMap / Overpass")
                trace.append(f"Retrieved {len(category_features)} {category} feature(s) from OpenStreetMap")
            except Exception as exc:
                warnings.append(f"Could not retrieve {category} data: {exc}")
        features.extend(category_features)

    deduplicated: dict[str, dict[str, Any]] = {}
    for index, feature in enumerate(features):
        key = str(feature.get("id") or feature.get("properties", {}).get("id") or index)
        deduplicated[key] = feature
    return {
        "center": center,
        "features": list(deduplicated.values()),
        "trace": trace,
        "warnings": warnings,
        "sources": list(dict.fromkeys(sources)),
    }


async def policy_node(state: WorkflowState) -> dict[str, Any]:
    intent = MapIntent.model_validate(state["intent"])
    if not intent.needs_policy:
        return {"policy": {"results": [], "graph_relationships": [], "count": 0}, "trace": state.get("trace", [])}
    trace = list(state.get("trace", []))
    try:
        result = await call_mcp("knowledge", "search_policy_graph", {"query": state["message"], "limit": 5})
        trace.append(f"GraphRAG Agent retrieved {result.get('count', 0)} policy chunk(s) ({result.get('retrieval_mode', 'unknown')})")
        warnings.extend(result.get("warnings", []))
        sources = list(state.get("sources", []))
        for hit in result.get("results", []):
            label = hit.get("title") or hit.get("source")
            if label:
                sources.append(f"Policy: {label}")
        return {"policy": result, "trace": trace, "warnings": warnings, "sources": list(dict.fromkeys(sources))}
    except Exception as exc:
        warnings = list(state.get("warnings", []))
        warnings.append(f"Policy retrieval unavailable: {exc}")
        return {"policy": {"results": [], "graph_relationships": [], "count": 0}, "warnings": warnings, "trace": trace}


async def visualization_node(state: WorkflowState) -> dict[str, Any]:
    features = state.get("features", [])
    category_counts: dict[str, int] = {}
    for feature in features:
        category = feature.get("properties", {}).get("category", "other")
        category_counts[category] = category_counts.get(category, 0) + 1
    intent = MapIntent.model_validate(state["intent"])
    layers = [
        {"id": category, "name": category.replace("_", " ").title(), "visible": True, "count": category_counts.get(category, 0)}
        for category in intent.categories
    ]
    trace = list(state.get("trace", []))
    trace.append(f"Visualization Agent prepared {len(layers)} layer(s) and {len(features)} feature(s)")
    return {"layers": layers, "geojson": {"type": "FeatureCollection", "features": features}, "trace": trace}


async def compose_node(state: WorkflowState) -> dict[str, Any]:
    intent = MapIntent.model_validate(state["intent"])
    features = state.get("features", [])
    policy = state.get("policy", {})
    policy_results = policy.get("results", [])
    graph_rels = policy.get("graph_relationships", [])
    category_counts: dict[str, int] = {}
    for feature in features:
        category = feature.get("properties", {}).get("category", "other")
        category_counts[category] = category_counts.get(category, 0) + 1

    answer = (
        f"I prepared a map for **{intent.location}** within a {intent.radius_m / 1000:g} km search radius. "
        f"I found {len(features)} mapped feature(s): "
        + (", ".join(f"{count} {category}" for category, count in sorted(category_counts.items())) if category_counts else "no matching features in the connected data sources")
        + "."
    )
    if intent.needs_policy:
        if policy_results:
            references = []
            for item in policy_results[:5]:
                title = item.get("title") or item.get("source") or "Untitled policy document"
                details = [title]
                if item.get("jurisdiction"):
                    details.append(str(item["jurisdiction"]))
                if item.get("publication_date"):
                    details.append(str(item["publication_date"]))
                if item.get("source_url"):
                    details.append(str(item["source_url"]))
                references.append(" — ".join(details))
            answer += f" Policy retrieval returned {len(policy_results)} relevant passage(s). Supporting documents: " + "; ".join(references) + ". Review source passages before relying on them for planning or compliance decisions."
            if graph_rels:
                answer += f" The knowledge graph also returned {len(graph_rels)} related relationship(s)."
        else:
            answer += " No indexed policy passages matched this request. Add verified policy documents to the knowledge base and run ingestion before using policy-based answers."
    if not features:
        answer += " Try increasing the radius, changing the location, or checking whether the category is present in OpenStreetMap or your PostGIS database."
    if intent.analysis == "accessibility":
        answer += " Note: this MVP currently maps the requested facilities but does not yet compute a validated population-weighted service-area or underserved-zone analysis."

    if settings.gemini_api_key:
        try:
            from google import genai
            client = genai.Client(api_key=settings.gemini_api_key)
            compact_context = {
                "request": state["message"], "location": intent.location, "feature_counts": category_counts,
                "policy_passages": [{
                    "source": hit.get("source"), "title": hit.get("title"),
                    "issuer": hit.get("issuer"), "jurisdiction": hit.get("jurisdiction"),
                    "publication_date": hit.get("publication_date"), "source_url": hit.get("source_url"),
                    "text": hit.get("text", "")[:900],
                } for hit in policy_results[:4]],
                "warnings": state.get("warnings", []),
            }
            response = await client.aio.models.generate_content(
                model=settings.gemini_model,
                contents=("Explain the map results clearly and conservatively. Never invent places, statistics, policy rules, or analysis not present in the context. Mention that OpenStreetMap data can be incomplete. When policy passages are provided, cite their document title and source URL exactly as supplied; distinguish retrieved source text from your interpretation. Context: " + json.dumps(compact_context)),
            )
            if response.text:
                answer = response.text.strip()
        except Exception:
            pass

    trace = list(state.get("trace", []))
    trace.append("Response Agent completed the map summary")
    return {"answer": answer, "trace": trace}


def build_workflow():
    graph = StateGraph(WorkflowState)
    graph.add_node("understand", understand_node)
    graph.add_node("planning", planning_node)
    graph.add_node("geospatial", geospatial_node)
    graph.add_node("policy_graphrag", policy_node)
    graph.add_node("visualization", visualization_node)
    graph.add_node("compose", compose_node)
    graph.set_entry_point("understand")
    graph.add_edge("understand", "planning")
    graph.add_edge("planning", "geospatial")
    graph.add_edge("geospatial", "policy_graphrag")
    graph.add_edge("policy_graphrag", "visualization")
    graph.add_edge("visualization", "compose")
    graph.add_edge("compose", END)
    return graph.compile()


workflow = build_workflow()


async def run_map_request(message: str, conversation_id: str | None = None) -> dict[str, Any]:
    conversation_id = conversation_id or str(uuid.uuid4())
    result = await workflow.ainvoke({"message": message, "conversation_id": conversation_id})
    return {
        "conversation_id": result.get("conversation_id", conversation_id),
        "answer": result.get("answer", "The map request completed."),
        "geojson": result.get("geojson", {"type": "FeatureCollection", "features": []}),
        "layers": result.get("layers", []),
        "center": result.get("center"),
        "trace": result.get("trace", []),
        "sources": list(dict.fromkeys(result.get("sources", []))),
        "warnings": result.get("warnings", []),
    }

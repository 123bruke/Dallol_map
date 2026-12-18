from __future__ import annotations

import hashlib
import re
from pathlib import Path
from typing import Any

from backend.app.settings import settings


class KnowledgeService:
    """Hybrid policy retrieval: Chroma vectors + Neo4j relationships, with a lexical fallback."""

    def __init__(self) -> None:
        self._chroma = None
        self._collection = None
        self._neo4j = None

    def _get_collection(self):
        if self._collection is not None:
            return self._collection
        import chromadb

        if settings.chroma_host:
            self._chroma = chromadb.HttpClient(host=settings.chroma_host, port=settings.chroma_port)
        else:
            settings.resolved_chroma_directory.mkdir(parents=True, exist_ok=True)
            self._chroma = chromadb.PersistentClient(path=str(settings.resolved_chroma_directory))
        self._collection = self._chroma.get_or_create_collection(
            name="smartmap_policy_chunks",
            metadata={"hnsw:space": "cosine", "description": "Policy and planning document chunks"},
        )
        return self._collection

    def _embed(self, text: str) -> list[float]:
        if not settings.gemini_api_key:
            raise RuntimeError("GEMINI_API_KEY is required to create Gemini embeddings")
        from google import genai

        client = genai.Client(api_key=settings.gemini_api_key)
        response = client.models.embed_content(model=settings.gemini_embedding_model, contents=text)
        if not response.embeddings:
            raise RuntimeError("Gemini returned no embedding")
        return list(response.embeddings[0].values)

    def _parse_document(self, path: Path, content: str) -> tuple[dict[str, str], str]:
        """Read lightweight YAML-style front matter without requiring a YAML parser."""
        metadata = {
            "title": path.stem.replace("_", " ").replace("-", " ").title(),
            "issuer": "",
            "jurisdiction": "",
            "publication_date": "",
            "source_url": "",
            "license": "",
        }
        body = content
        if content.startswith("---\n"):
            parts = content.split("---", 2)
            if len(parts) == 3:
                for line in parts[1].splitlines():
                    if ":" not in line:
                        continue
                    key, value = line.split(":", 1)
                    key = key.strip().lower()
                    if key in metadata:
                        metadata[key] = value.strip().strip('"').strip("'")
                body = parts[2]
        return metadata, body

    def _local_chunks(self) -> list[dict[str, Any]]:
        root = settings.resolved_policy_directory
        if not root.exists():
            return []
        chunks: list[dict[str, Any]] = []
        for path in root.rglob("*.md"):
            if path.name.lower() in {"readme.md", "policy_template.md", "template.md"}:
                continue
            content = path.read_text(encoding="utf-8", errors="ignore")
            metadata, body = self._parse_document(path, content)
            paragraphs = [part.strip() for part in re.split(r"\n\s*\n", body) if len(part.strip()) > 80]
            if not paragraphs and len(body.strip()) > 80:
                paragraphs = [body.strip()]
            for index, paragraph in enumerate(paragraphs):
                chunks.append({
                    "id": hashlib.sha1(f"{path}:{index}:{paragraph[:60]}".encode()).hexdigest(),
                    "text": paragraph[:3500],
                    "source": path.name,
                    "document_id": path.stem,
                    **metadata,
                })
        return chunks

    def search_local(self, query: str, limit: int = 5) -> list[dict[str, Any]]:
        terms = {term for term in re.findall(r"[a-zA-Z0-9]{3,}", query.lower())}
        ranked: list[tuple[int, dict[str, Any]]] = []
        for chunk in self._local_chunks():
            text = chunk["text"].lower()
            score = sum(1 for term in terms if term in text)
            if score:
                ranked.append((score, chunk))
        ranked.sort(key=lambda item: item[0], reverse=True)
        return [{**chunk, "score": score, "retrieval": "local-keyword"} for score, chunk in ranked[:limit]]

    def _vector_search(self, query: str, limit: int = 5) -> list[dict[str, Any]]:
        collection = self._get_collection()
        if collection.count() == 0:
            return []
        vector = self._embed(query)
        result = collection.query(
            query_embeddings=[vector],
            n_results=min(limit, collection.count()),
            include=["documents", "metadatas", "distances"],
        )
        hits: list[dict[str, Any]] = []
        ids = (result.get("ids") or [[]])[0]
        docs = (result.get("documents") or [[]])[0]
        metas = (result.get("metadatas") or [[]])[0]
        distances = (result.get("distances") or [[]])[0]
        for index, doc in enumerate(docs):
            metadata = metas[index] or {}
            hits.append({
                "id": ids[index], "text": doc, "source": metadata.get("source", "Unknown document"),
                "document_id": metadata.get("document_id", ""),
                "title": metadata.get("title", ""),
                "issuer": metadata.get("issuer", ""),
                "jurisdiction": metadata.get("jurisdiction", ""),
                "publication_date": metadata.get("publication_date", ""),
                "source_url": metadata.get("source_url", ""),
                "license": metadata.get("license", ""),
                "score": 1.0 - float(distances[index]) if index < len(distances) else None,
                "retrieval": "chroma-vector",
            })
        return hits

    def _graph_expand(self, hits: list[dict[str, Any]]) -> list[dict[str, Any]]:
        if not settings.neo4j_uri or not settings.neo4j_password or not hits:
            return []
        from neo4j import GraphDatabase

        if self._neo4j is None:
            self._neo4j = GraphDatabase.driver(
                settings.neo4j_uri,
                auth=(settings.neo4j_user, settings.neo4j_password),
            )
        document_ids = list({hit.get("document_id", "") for hit in hits if hit.get("document_id")})
        if not document_ids:
            return []
        query = """
        MATCH (p:Policy)-[:HAS_CHUNK]->(c:PolicyChunk)
        WHERE c.document_id IN $document_ids
        OPTIONAL MATCH (p)-[r]-(related)
        RETURN p.title AS policy, p.issuer AS issuer, p.jurisdiction AS jurisdiction,
               p.publication_date AS publication_date, p.source_url AS source_url,
               type(r) AS relationship, labels(related) AS related_labels,
               related.name AS related_name
        LIMIT 30
        """
        with self._neo4j.session() as session:
            records = session.run(query, document_ids=document_ids)
            return [record.data() for record in records]

    def search(self, query: str, limit: int = 5) -> dict[str, Any]:
        """Run vector retrieval, enrich matching policies through Neo4j, then fall back to local keyword search."""
        hits: list[dict[str, Any]] = []
        warnings: list[str] = []
        if settings.gemini_api_key:
            try:
                hits = self._vector_search(query, limit)
            except Exception as exc:
                warnings.append(f"Vector retrieval unavailable: {type(exc).__name__}")
        if not hits:
            hits = self.search_local(query, limit)
        graph: list[dict[str, Any]] = []
        if hits:
            try:
                graph = self._graph_expand(hits)
            except Exception as exc:
                warnings.append(f"Neo4j graph expansion unavailable: {type(exc).__name__}")
        return {
            "query": query,
            "results": hits,
            "graph_relationships": graph,
            "count": len(hits),
            "retrieval_mode": "hybrid-vector-graph" if graph and any(h.get("retrieval") == "chroma-vector" for h in hits) else (hits[0]["retrieval"] if hits else "no-policy-documents-loaded"),
            "warnings": warnings,
        }

    def ingest_directory(self) -> dict[str, Any]:
        """Ingest markdown policy documents into Chroma and Neo4j. Requires Gemini embeddings."""
        documents = self._local_chunks()
        if not documents:
            return {"ingested_chunks": 0, "message": "No policy markdown documents were found."}
        collection = self._get_collection()
        ids, texts, metadatas, vectors = [], [], [], []
        for item in documents:
            ids.append(item["id"])
            texts.append(item["text"])
            metadatas.append({
                key: str(item.get(key, ""))
                for key in ("source", "document_id", "title", "issuer", "jurisdiction", "publication_date", "source_url", "license")
            })
            vectors.append(self._embed(item["text"]))
        collection.upsert(ids=ids, documents=texts, metadatas=metadatas, embeddings=vectors)

        graph_count = 0
        if settings.neo4j_uri and settings.neo4j_password:
            from neo4j import GraphDatabase
            driver = GraphDatabase.driver(settings.neo4j_uri, auth=(settings.neo4j_user, settings.neo4j_password))
            query = """
            MERGE (p:Policy {document_id: $document_id})
            SET p.title = $title, p.source = $source, p.issuer = $issuer,
                p.jurisdiction = $jurisdiction, p.publication_date = $publication_date,
                p.source_url = $source_url, p.license = $license
            MERGE (c:PolicyChunk {id: $id})
            SET c.text = $text, c.document_id = $document_id
            MERGE (p)-[:HAS_CHUNK]->(c)
            """
            with driver.session() as session:
                for item in documents:
                    session.run(query, **item)
                    graph_count += 1
            driver.close()
        return {"ingested_chunks": len(documents), "neo4j_chunks": graph_count, "message": "Policy documents ingested."}


knowledge_service = KnowledgeService()

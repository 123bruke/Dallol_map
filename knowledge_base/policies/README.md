# Policy knowledge base

Place **authoritative, legally reusable** planning, transport, healthcare, environment, or land-use policy documents in this directory as Markdown (`.md`). Start from `template.md` and fill its front-matter fields: title, issuer, jurisdiction, publication date, source URL, and license/copyright information. The ingestion pipeline carries these fields into Chroma metadata and Neo4j Policy nodes. The template itself is excluded from ingestion.

The project deliberately ships without fabricated policy text. Until verified documents are added and ingested, policy questions should return an empty-retrieval notice rather than presenting invented legal guidance.

After adding Markdown files, run:

```powershell
python -m backend.scripts.ingest_policies
```

Ingestion uses Gemini embeddings and stores vector chunks in ChromaDB. When Neo4j is configured, it also creates `Policy` and `PolicyChunk` nodes connected by `HAS_CHUNK` relationships. This starter does not yet infer a complete legal ontology; extend the ingestion pipeline with reviewed entity extraction before relying on graph reasoning.
# commmaon 
---
name: notes-rag
description: Set up and use a shared notes RAG (retrieval over your markdown notes) backed by Qdrant, so subagents and parallel sessions can all consult the same indexed context. Use when asked to "share notes between subagents", "set up a RAG", "index my notes", "make a vector store of the notes", or when several agents research one topic and need one searchable knowledge base. Needs no embedding model - sparse BM25-style vectors are computed locally.
---

# Shared notes RAG on Qdrant

A tiny local RAG: markdown notes are chunked, tokenized into sparse
BM25-style vectors (FNV-hashed terms, IDF-weighted) and stored in Qdrant.
Any session or subagent on the machine can query the same collection with a
single shell command. No API key, no embedding model, no GPU.

## 1. Check Qdrant

```sh
curl -s http://100.116.152.38:6333/ | head -c 100    # {"title":"qdrant",...} means it's up
```

- If it answers, use it (never delete other collections - only your own).
- If not, start one (pick the first that works):

```sh
# container
podman run -d --name qdrant -p 6333:6333 -v qdrant_storage:/qdrant/storage qdrant/qdrant
# or a local binary
curl -sL https://github.com/qdrant/qdrant/releases/latest/download/qdrant-x86_64-unknown-linux-musl.tar.gz | tar xz -C ~/.local/bin
qdrant --storage-snapshot ~/.local/share/qdrant &
```

Set `QDRANT_URL` if it does not run on the default `http://100.116.152.38:6333`.

## 2. Install the CLI

The script ships with this skill:

```sh
cp ~/.config/opencode/skills/notes-rag/scripts/ragnotes ~/.local/bin/ragnotes
chmod +x ~/.local/bin/ragnotes
```

## 3. Index the shared notes

```sh
cd <project>
ragnotes index notes vault case        # any files or directories (.md/.txt)
ragnotes status
```

One collection (`research-notes` by default) holds the whole corpus. The
index is rebuilt from scratch on every `index` run, so stale chunks are never
left behind.

## 4. Query it - from any session or subagent

```sh
ragnotes query "1754 Förstemann Lenne" --limit 6
```

Output shows score, file path, chunk number and a snippet. Use it to read
more context from the file.

## 5. Share it with subagents

When you spawn subagents, include this line in their prompt:

> Shared notes RAG for this session: `ragnotes query "<text>" [--limit N]`
> searches the indexed research notes (Qdrant collection `research-notes`).
> Use it to consult notes from other branches before writing your dossier.

For agents that are already running, send it as a follow-up message
(`subagent` with their `sessionID`). After they write their outputs, run
`ragnotes index notes` again so their dossiers become searchable for the next round:

```sh
ragnotes index notes
```

## Useful options

- `--collection NAME` (or `RAG_COLLECTION`) - separate corpora per topic.
- `ragnotes drop` - remove this collection (only yours).
- `QDRANT_URL=... ragnotes query ...` - point at another Qdrant.

## Notes

- Sparse lexical retrieval is deliberate: it is deterministic, needs no
  model download, and handles names, years and German umlauts well.
- Living people: do not index documents with private dates you would not
  share - the collection is reachable by every session on the host.

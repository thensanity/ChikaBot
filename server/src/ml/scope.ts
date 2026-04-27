/**
 * Honest scope boundary: what this gateway can ship vs what requires external labs/compute.
 * Exposed at GET /api/ml-scope for transparency (not a substitute for pretraining).
 */
export const ML_SCOPE = {
  implementedInGateway: [
    "OpenAI-compatible chat + tools + optional parallel_tool_calls",
    "Multimodal user messages (vision) when the remote model supports images",
    "Embeddings-based RAG with local JSON index, MMR diversification, optional LLM rerank pass",
    "Model fallbacks on transient API errors",
    "Lightweight eval runner (golden RAG checks) with persisted cases",
    "Audit, permissions, channel adapters — control plane, not foundation training",
  ],
  notFeasibleInsideThisRepo: [
    "Foundation pretraining / continued pretraining at scale (GPU clusters, curated TB-scale corpora)",
    "RLHF / RLAIF preference training and production reward modeling",
    "Proprietary multimodal training (joint image-text pretraining)",
    "Managed vector SaaS integration is optional future work; this stack defaults to local index",
    "SOC2 / enterprise compliance programs — organizational, not a single code change",
  ],
  typicalExternalEnterprisePieces: [
    "Dedicated vector DB (Pinecone, Weaviate, Qdrant) + managed reranker API (Cohere, Voyage)",
    "Offline eval harnesses, human labeling pipelines, A/B routing in a separate MLOps stack",
    "Fine-tuning jobs via provider APIs (OpenAI, etc.) — orchestrated outside ChikaBot",
  ],
} as const;

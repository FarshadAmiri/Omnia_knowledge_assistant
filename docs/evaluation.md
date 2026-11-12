# NEXUS Evaluation Methodology

## Goals

Measure retrieval and answer quality **reproducibly** — deterministic metrics first, LLM-as-judge
only as an optional complement (spec §13 explicitly forbids relying exclusively on the judge).

## Dataset

`evaluation/datasets/aurora_demo_qa.json` — 8 questions over the seeded Aurora corpus. Each item
carries: question, `expected_doc` (filename), `expected_answer`, and `keywords` that must appear
in a relevant passage. The dataset doubles as a regression suite: rerun after any retrieval change.

## Retrieval metrics (deterministic)

Implemented in `nexus_core/evaluation/metrics.py`, unit-tested:

| Metric | Definition | What it catches |
|---|---|---|
| **Recall@K** | fraction of fully-relevant docs found in top K | "did we find it at all?" |
| **Precision@K** | fraction of top-K that are (partially) relevant | noise in the context window |
| **MRR** | 1/rank of the first fully-relevant doc | ordering quality |
| **nDCG@K** | discounted gain vs ideal ordering | graded relevance ordering |

Relevance grading per retrieved chunk: `1.0` if `document_filename == expected_doc`, `0.5` if any
expected keyword appears in the chunk, else `0`.

## Running

```bash
# after seed + successful ingestion
docker compose exec api python /app/evaluation/runners/run_retrieval_eval.py \
  --dataset /app/evaluation/datasets/aurora_demo_qa.json \
  --kb-id <AURORA_DOCS_KB_UUID> \
  --mode hybrid --top-k 10 \
  --out /app/evaluation/results/report.json
```

Compare modes by running three times with `--mode dense|sparse|hybrid` (and
`--top-k 5/10/20`) — the JSON report is the artifact to attach to a PR.

There is also an in-app path: `POST /api/v1/evaluations/runs` (UI: Analytics/Evaluations) which
persists runs into `evaluation_runs` using the same metrics.

## Generation & agent metrics (roadmap, hooks provided)

The execution record already persists everything needed to compute the generation metrics from
spec §13 without extra plumbing:

- **Citation correctness / coverage** — deterministic: every citation id must exist in
  `execution_sources` (enforced at write time) and coverage = cited-docs ÷ docs-in-context.
  Extend `node_validate` to emit these as `validation.completed` payload fields.
- **Faithfulness / answer relevance** — optional LLM-judge pass over (answer, cited chunks);
  wire into the evaluation runner using the same OpenAI-compatible endpoint. Kept out of the
  default path per the "no judge-only" rule.
- **Agent metrics** — task completion, tool success rate, unnecessary-tool-call rate, cost and
  latency are all derivable from `execution_events` + `usage_records` (tool events carry
  `ok`, `duration_ms`; the classifier decision is persisted in `agent_state`).

## Interpreting results

Baseline expectations for the demo corpus (hybrid, top-10): Recall@10 ≥ 0.85, MRR ≥ 0.8. A drop
after a chunking/embedding change is a regression signal; a sparse-mode collapse usually means
the IDF sparse index was recreated without re-indexing documents.

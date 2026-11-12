import re

# --- graph.py: node_tools web loop + generation context block ---
src = open("services/agent-runtime/agent_runtime/graph.py", encoding="utf-8").read()

# context block in node_generate
old = '''    system_parts = [
        state.assistant_system_prompt or "You are NEXUS, a precise knowledge assistant.",'''
new = '''    context_block = ""
    if state.context_summary:
        context_block = "\\n\\nSummary of this conversation so far (older messages):\\n" + state.context_summary[:1200]
    if state.user_memories:
        memory_lines = "\\n".join("- " + m for m in state.user_memories[:10])
        context_block += "\\n\\nKnown facts about this user (long-term memory):\\n" + memory_lines

    system_parts = [
        state.assistant_system_prompt or "You are NEXUS, a precise knowledge assistant.",'''
assert old in src, "system_parts anchor missing"
src = src.replace(old, new)

old2 = '''    system_prompt = "\\n".join(system_parts)

    messages: list[dict[str, Any]] = [{"role": "system", "content": system_prompt}]'''
new2 = '''    system_prompt = "\\n".join(system_parts) + context_block

    messages: list[dict[str, Any]] = [{"role": "system", "content": system_prompt}]'''
assert old2 in src, "system_prompt anchor missing"
src = src.replace(old2, new2)

# web research loop: replace the per-tool loop inside node_tools
start = src.index("    records: list[ToolCallRecord] = list(state.tool_calls)")
end = src.index('    state.tool_calls = records', start)
old_block = src[start:end]

new_block = '''    records: list[ToolCallRecord] = list(state.tool_calls)
    web_evidence: list[dict[str, Any]] = list(state.web_evidence)

    def parse_web_results(content: str) -> None:
        for line in (content or "").splitlines():
            line = line.strip()
            if line.startswith("- ") and "(" in line and line.rstrip().endswith(")"):
                try:
                    body, url = line[2:].rsplit("(", 1)
                    url = url.rstrip(")")
                    title, _, snippet = body.partition(":")
                    web_evidence.append({
                        "url": url.strip(), "title": title.strip()[:200],
                        "snippet": snippet.strip()[:400], "source_engine": "web_search",
                    })
                except Exception:
                    continue

    async def run_tool(tool_name: str, arguments: dict, step_id: str) -> ToolCallRecord:
        tool_call_id = new_tool_call_id()
        await ctx.emitter.emit("tool.started", {"tool_call_id": tool_call_id, "tool": tool_name,
                                                "arguments": arguments})
        started = time.perf_counter()
        result = await mcp_call_tool(tool_name, arguments, capability_token=ctx.capability_token)
        duration_ms = int((time.perf_counter() - started) * 1000)
        summary = summarize_tool_result(tool_name, result)
        await ctx.emitter.emit("tool.completed", {
            "tool_call_id": tool_call_id, "tool": tool_name, "ok": result["ok"],
            "duration_ms": duration_ms, "summary": summary[:400]})
        return ToolCallRecord(tool_call_id=tool_call_id, tool=tool_name, arguments=arguments,
                              ok=result["ok"], summary=summary, duration_ms=duration_ms)

    def style_budget() -> tuple[int, int]:
        """Web-research effort from the response style (smart, bounded).
        Returns (max_searches, max_refinement_rounds). Detailed does NOT mean
        exhaustive — every budget is small and hard-capped."""
        style = cfg.generation.response_style
        if style == "concise":
            return 1, 0
        if style == "detailed":
            return 3, 2
        return 2, 1

    for tool_name, step in planned[: max(0, max_calls - len(records))]:
        arguments = tool_arguments_for(tool_name, state.query, step.query)
        if tool_name == "calculator":
            arguments = {"expression": step.query or state.query}
        record = await run_tool(tool_name, arguments, step.id)
        if tool_name == "web_search" and record.ok:
            parse_web_results(record.summary)

        # ---- iterative web research (tree-like refinement) -----------------
        # After the first search: expand into sub-queries and, when the
        # orchestrator judges the web evidence insufficient, search refined
        # terms. Budget is driven by the response style.
        if tool_name == "web_search" and record.ok and state.intent in ("web_research", "hybrid"):
            max_searches, max_rounds = style_budget()
            queries = [step.query or state.query]
            if cfg.retrieval.query_expansion:
                try:
                    from nexus_core.retrieval.expansion import expand_query

                    variants = (await expand_query(state.query))[:3]
                    queries = [q for q in variants if q] or queries
                except Exception:
                    pass
            searches_done = 1
            for extra_query in queries[1:]:
                if searches_done >= max_searches:
                    break
                record = await run_tool("web_search", {"query": extra_query, "max_results": 5}, step.id)
                searches_done += 1
                if record.ok:
                    parse_web_results(record.summary)

            # refinement rounds: judge web snippets; search refined terms if thin
            for _round in range(max_rounds):
                snippets = [w.get("snippet", "") for w in web_evidence]
                if not snippets:
                    break
                try:
                    verdict = await pai.evaluate_evidence(state.query, snippets, [])
                except Exception:
                    break
                if verdict.sufficient or not verdict.refined_query:
                    break
                if searches_done >= max_searches:
                    break
                record = await run_tool("web_search",
                                        {"query": verdict.refined_query, "max_results": 5}, step.id)
                searches_done += 1
                if record.ok:
                    parse_web_results(record.summary)

        records.append(record)

'''
src = src[:start] + new_block + src[end:]
open("services/agent-runtime/agent_runtime/graph.py", "w", encoding="utf-8", newline="\n").write(src)
print("graph web loop installed")

# --- common.py: fusion implies decomposition ---
src = open("packages/nexus-core/nexus_core/schemas/common.py", encoding="utf-8").read()
old3 = '''        # RAG fusion runs retrieval per expanded sub-query; fusion implies expansion.
        if self.retrieval.rag_fusion:
            self.retrieval.query_expansion = True
        return self'''
new3 = '''        # RAG fusion runs retrieval per expanded sub-query; fusion implies
        # expansion AND decomposition (one user-facing option drives all three).
        if self.retrieval.rag_fusion:
            self.retrieval.query_expansion = True
            self.agents.query_decomposition = True
        return self'''
assert old3 in src, "fusion validator anchor missing"
src = src.replace(old3, new3)
open("packages/nexus-core/nexus_core/schemas/common.py", "w", encoding="utf-8", newline="\n").write(src)
print("fusion implies decomposition")

# --- state.py: context fields ---
src = open("services/agent-runtime/agent_runtime/state.py", encoding="utf-8").read()
old4 = '''    # Semantic cache
    cache_hit: dict[str, Any] | None = None  # {query, similarity, cached_at}'''
new4 = '''    # Semantic cache
    cache_hit: dict[str, Any] | None = None  # {query, similarity, cached_at}

    # Context management
    context_summary: str | None = None      # hierarchical rolling summary (older messages)
    user_memories: list[str] = field(default_factory=list)  # durable facts about the user'''
assert old4 in src, "state anchor missing"
src = src.replace(old4, new4)
open("services/agent-runtime/agent_runtime/state.py", "w", encoding="utf-8", newline="\n").write(src)
print("state fields added")

# --- rabbitmq: per-consumer channel + qos ---
src = open("packages/nexus-core/nexus_core/clients/rabbitmq.py", encoding="utf-8").read()
old5 = '''    if _channel is None:
        raise RuntimeError("RabbitMQ not initialised — call connect() first")
    queue = await _channel.get_queue(queue_name)'''
new5 = '''    if _connection is None:
        raise RuntimeError("RabbitMQ not initialised — call connect() first")
    channel = await _connection.channel()
    await channel.set_qos(prefetch_count=prefetch)
    queue = await channel.get_queue(queue_name)'''
assert old5 in src, "consume anchor missing"
src = src.replace(old5, new5)
old6 = '''    max_retries: int = 3,
) -> None:'''
new6 = '''    max_retries: int = 3,
    prefetch: int = 4,
) -> None:'''
assert old6 in src, "consume signature missing"
src = src.replace(old6, new6, 1)
open("packages/nexus-core/nexus_core/clients/rabbitmq.py", "w", encoding="utf-8", newline="\n").write(src)
print("per-consumer qos")

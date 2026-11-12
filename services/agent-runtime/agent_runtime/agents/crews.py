"""CrewAI deep-research crew — invoked by the LangGraph orchestrator when a
query is classified as complex research AND the conversation config allows it.

Design notes
============
* The crew is a *bounded* delegation: it receives the already-authorized KB
  scope via a capability token, runs a small multi-agent pipeline (research
  analyst → evidence critic → synthesizer), and returns a findings report that
  the orchestrator's generation node uses as additional context.
* Tools are plain Python callables: KB search goes through the NEXUS MCP
  server (capability-token scoped); web search goes through the same server.
* Everything is time-boxed: a hard timeout kills the crew without failing the
  whole execution.
"""

from __future__ import annotations

import asyncio
import time

from nexus_core.config import get_settings
from nexus_core.logging import get_logger

log = get_logger(__name__)

CREW_TIMEOUT_SECONDS = 240


def _crew_llm():
    from crewai import LLM

    settings = get_settings()
    return LLM(
        model=f"openai/{settings.llm_model}",
        base_url=settings.llm_base_url,
        api_key=settings.llm_api_key or "sk-no-key-required",
        temperature=0.2,
    )


def _make_tools(capability_token: str, max_workers: int):
    from crewai.tools import tool

    @tool("knowledge_base_search")
    def knowledge_base_search(query: str) -> str:
        """Search the user's authorized internal knowledge bases and return the most relevant passages with source filenames."""
        from agent_runtime.tools import mcp_call_tool

        result = asyncio.run(mcp_call_tool(
            "kb_search",
            {"query": query, "top_k": 6},
            capability_token=capability_token,
        ))
        return result.get("content") or "No internal results."

    @tool("web_search")
    def web_search(query: str) -> str:
        """Search the public web for current information and return short result summaries."""
        from agent_runtime.tools import mcp_call_tool

        result = asyncio.run(mcp_call_tool("web_search", {"query": query, "max_results": 5}, capability_token=None))
        return result.get("content") or "No web results."

    return [knowledge_base_search, web_search]


def _build_crew(topic: str, tools, llm, max_workers: int):
    from crewai import Agent, Crew, Process, Task

    researcher = Agent(
        role="Research Analyst",
        goal=f"Collect precise, well-sourced evidence to answer: {topic}",
        backstory=(
            "A meticulous research analyst who prioritizes internal knowledge bases "
            "before the public web, and always records where each fact came from."
        ),
        tools=tools,
        llm=llm,
        max_iter=4,
        verbose=False,
    )
    critic = Agent(
        role="Evidence Critic",
        goal="Verify the evidence is sufficient and flag gaps or contradictions",
        backstory=(
            "A skeptical reviewer who rejects unsupported claims and demands concrete "
            "sources for every material statement."
        ),
        llm=llm,
        max_iter=3,
        verbose=False,
    )
    synthesizer = Agent(
        role="Synthesizer",
        goal="Write an integrated findings report with inline source attributions",
        backstory=(
            "A clear technical writer who merges findings into a structured report, "
            "marking each claim with its source and flagging anything unverified as such."
        ),
        llm=llm,
        max_iter=3,
        verbose=False,
    )

    research_task = Task(
        description=(
            f"Research this question thoroughly: {topic}\n"
            "1. Search internal knowledge bases with knowledge_base_search (2-3 focused queries).\n"
            "2. Only if internal evidence is thin, complement with web_search.\n"
            "Return a bulleted evidence list; each bullet ends with its source (filename or URL)."
        ),
        expected_output="Bulleted evidence list with per-item sources",
        agent=researcher,
    )
    critique_task = Task(
        description=(
            "Review the evidence list. Identify missing aspects, contradictions, or unsourced "
            "claims. If something important is missing, request one more targeted search via the researcher's tools."
        ),
        expected_output="Short verdict: evidence gaps (if any) and confidence level",
        agent=critic,
        context=[research_task],
    )
    synthesis_task = Task(
        description=(
            "Write the final findings report answering the question. Structure: Key Findings "
            "(bulleted, each attributed), Details, Open Questions. Mark unverified claims clearly."
        ),
        expected_output="Structured findings report (max 600 words) with inline attributions",
        agent=synthesizer,
        context=[research_task, critique_task],
    )

    crew = Crew(
        agents=[researcher, critic, synthesizer],
        tasks=[research_task, critique_task, synthesis_task],
        process=Process.sequential,
        max_rpm=max_workers * 10,
        verbose=False,
    )
    return crew


async def run_research_crew(
    topic: str,
    capability_token: str,
    emit_progress,
) -> dict:
    """Runs the crew in a worker thread. Returns {report, duration_ms, ok, error}."""
    settings = get_settings()
    if not settings.crew_research_enabled:
        return {"report": None, "duration_ms": 0, "ok": False, "error": "Crew research disabled"}

    started = time.perf_counter()
    try:
        await emit_progress("Spawning deep-research crew", agent="orchestrator")
        tools = _make_tools(capability_token, settings.crew_max_workers)
        llm = _crew_llm()
        crew = _build_crew(topic, tools, llm, settings.crew_max_workers)

        def _run() -> str:
            return str(crew.kickoff())

        report = await asyncio.wait_for(asyncio.to_thread(_run), timeout=CREW_TIMEOUT_SECONDS)
        duration_ms = int((time.perf_counter() - started) * 1000)
        await emit_progress("Deep-research crew finished", agent="orchestrator")
        return {"report": report, "duration_ms": duration_ms, "ok": True, "error": None}
    except asyncio.TimeoutError:
        log.warning("crew timeout", extra={"timeout": CREW_TIMEOUT_SECONDS})
        return {"report": None, "duration_ms": int((time.perf_counter() - started) * 1000),
                "ok": False, "error": f"Crew timed out after {CREW_TIMEOUT_SECONDS}s"}
    except Exception as exc:
        log.exception("crew failed")
        return {"report": None, "duration_ms": int((time.perf_counter() - started) * 1000),
                "ok": False, "error": str(exc)[:300]}

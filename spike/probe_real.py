import json, os, sys, tempfile, time
os.environ["HERMES_HOME"] = tempfile.mkdtemp(prefix="hh_")
work = tempfile.mkdtemp(prefix="work_"); os.environ["TERMINAL_CWD"] = work; os.environ["HERMES_WRITE_SAFE_ROOT"] = work
from run_agent import AIAgent
agent = AIAgent(model=sys.argv[1], provider="openrouter", api_key=os.environ["OPENROUTER_API_KEY"],
                max_iterations=4, quiet_mode=True, skip_context_files=True, skip_background_review=True,
                enabled_toolsets=["file", "terminal"])
t0 = time.time()
res = agent.run_conversation("Create a file named answer.txt containing exactly the number 42, then reply 'done'.", task_id="real1")
print("elapsed %.1fs" % (time.time() - t0), {k: res[k] for k in ("completed","api_calls","turn_exit_reason","input_tokens","output_tokens","estimated_cost_usd","cost_status","cost_source","provider","served_model")})
print("tools called:", [tc["function"]["name"] for m in res["messages"] if m.get("role")=="assistant" for tc in (m.get("tool_calls") or [])])
p = f"{work}/answer.txt"; print("state check answer.txt:", repr(open(p).read()) if os.path.exists(p) else "MISSING")
print("final:", res["final_response"][:100])

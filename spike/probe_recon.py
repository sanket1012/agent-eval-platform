import json, os, sys, tempfile, time, traceback
sys.path.insert(0, "/spike")
os.environ["HERMES_HOME"] = tempfile.mkdtemp(prefix="hh_")
from fake_llm import FakeLLM
out = "/out"; log = f"{out}/recon_requests.jsonl"
open(log, "w").close()
llm = FakeLLM([{"text": "recon done"}], log)
from run_agent import AIAgent
work = tempfile.mkdtemp(prefix="work_")
t0 = time.time()
try:
    agent = AIAgent(base_url=llm.base_url, api_key="fake", model="fake/model", max_iterations=4,
                    quiet_mode=True, skip_context_files=True, skip_background_review=True, cwd=work)
    res = agent.run_conversation("Say hi.", task_id="recon")
    print("RESULT KEYS:", sorted(res.keys()))
    print({k: (v if k not in ("messages",) else f"<{len(v)} msgs>") for k, v in res.items()})
    print("roles:", [m.get("role") for m in res["messages"]])
    print("agent token attrs:", {a: getattr(agent, a) for a in dir(agent) if a.startswith("session_") and not callable(getattr(agent, a))})
    json.dump(res["messages"], open(f"{out}/recon_messages.json", "w"), indent=1, default=str)
except Exception:
    traceback.print_exc()
print("elapsed_s", round(time.time() - t0, 2), "requests_seen", llm.n)
reqs = [r for r in map(json.loads, open(log)) if not r.get("probe")]
print("probes:", [r["path"] for r in map(json.loads, open(log)) if r.get("probe")])
if reqs:
    print("tool names offered:", reqs[0]["tool_names"])
    json.dump(reqs[0]["body"]["tools"], open(f"{out}/recon_tools.json", "w"), indent=1)
print("HERMES_HOME contents:", sorted(os.listdir(os.environ["HERMES_HOME"])))

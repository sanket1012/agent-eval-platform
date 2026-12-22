import json, os, sys, tempfile, time, traceback, shutil
sys.path.insert(0, "/spike")
from fake_llm import FakeLLM
from run_agent import AIAgent
OUT = "/out"
FACT = "Team convention: eval reports must start with the header 'EVAL-REPORT v2'."

def make_home():
    home = tempfile.mkdtemp(prefix="hh_"); os.environ["HERMES_HOME"] = home
    sk = f"{home}/skills/eval-report-format"; os.makedirs(sk, exist_ok=True)
    open(f"{sk}/SKILL.md", "w").write("---\nname: eval-report-format\ndescription: Use when writing an eval report; defines the required header.\n---\n# Eval report format\nAlways start the report with the line `EVAL-REPORT v2`.\n")
    return home

def run_case(name, home, skip_memory, steps, prompt):
    log = f"{OUT}/{name}_requests.jsonl"; open(log, "w").close()
    llm = FakeLLM(steps, log); events = []
    def cb(kind):
        def f(*a, **k): events.append({"cb": kind, "args": [repr(x)[:160] for x in a], "kwargs": {kk: repr(v)[:160] for kk, v in k.items()}})
        return f
    work = tempfile.mkdtemp(prefix="work_")
    os.environ["TERMINAL_CWD"] = work; os.environ["HERMES_WRITE_SAFE_ROOT"] = work
    agent = AIAgent(base_url=llm.base_url, api_key="fake", model="fake/model", max_iterations=10, quiet_mode=True,
                    skip_context_files=True, skip_background_review=True, skip_memory=skip_memory, cwd=work,
                    tool_start_callback=cb("tool_start"), tool_complete_callback=cb("tool_complete"),
                    step_callback=cb("step"), event_callback=cb("event"))
    t0 = time.time(); res = agent.run_conversation(prompt, task_id=name); dt = time.time() - t0
    json.dump(res["messages"], open(f"{OUT}/{name}_messages.json", "w"), indent=1, default=str)
    json.dump(events, open(f"{OUT}/{name}_events.json", "w"), indent=1)
    reqs = [r for r in map(json.loads, open(log)) if not r.get("probe")]
    sysmsg = (reqs[0]["body"]["messages"][0]["content"] or "") if reqs else ""
    mem_dir = f"{home}/memories"
    print(f"--- {name}: skip_memory={skip_memory} elapsed={dt:.2f}s api_calls={res['api_calls']} completed={res['completed']} exit={res['turn_exit_reason']}")
    print("   tokens in/out:", res["input_tokens"], res["output_tokens"], "| cost:", res["estimated_cost_usd"], res["cost_status"])
    print("   tool offered has memory:", "memory" in reqs[0]["tool_names"], "| fact in 1st system prompt:", "EVAL-REPORT v2" in sysmsg)
    print("   memories dir:", {f: open(f"{mem_dir}/{f}").read()[:120] for f in os.listdir(mem_dir)} if os.path.isdir(mem_dir) else None)
    rp = f"{work}/report.txt"; print("   WORKSPACE STATE CHECK report.txt:", repr(open(rp).read()) if os.path.exists(rp) else "MISSING", "| workspace:", work)
    print("   events by kind:", {k: sum(1 for e in events if e["cb"] == k) for k in {e["cb"] for e in events}})
    for m in res["messages"]:
        if m.get("role") == "tool": print("   TOOL RESULT:", repr(m.get("content"))[:200])
    llm.stop(); return res

steps = [
    {"tool": "skills_list", "args": {}},
    {"tool": "skill_view", "args": {"name": "eval-report-format"}},
    {"tool": "write_file", "args": {"path": "report.txt", "content": "EVAL-REPORT v2\nok\n"}},
    {"tool": "terminal", "args": {"command": "pwd && cat report.txt"}},
    {"tool": "memory", "args": {"target": "memory", "operations": [{"action": "add", "content": FACT}]}},
    {"text": "Report written."},
]
try:
    home1 = make_home()
    run_case("A_mem_on", home1, False, steps, "Write the eval report to report.txt following team conventions, then remember the convention.")
    run_case("C_new_session_same_home", home1, False, [{"text": "ok"}], "What header do reports use?")
    home2 = make_home()
    run_case("B_mem_off", home2, True, steps, "Write the eval report to report.txt following team conventions, then remember the convention.")
except Exception:
    traceback.print_exc()

"""Scripted OpenAI-compatible server for tests (zero spend, deterministic, with failure injection).

steps: list of {"text": ...} | {"tool": name, "args": {...}} | {"calls": [{"tool": name, "args": {...}}, ...]}   (the last step repeats forever)
fail_codes: HTTP status codes returned for the first len(fail_codes) chat requests (e.g. [429, 429])
always_fail: a status code returned for every chat request
delay_s: sleep before answering (to trigger timeouts)
"""
from __future__ import annotations

import json
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class FakeLLM:
    def __init__(self, steps, fail_codes=(), always_fail=None, delay_s=0.0, cached_tokens=0):
        self.steps, self.fail_codes, self.always_fail, self.delay_s, self.cached = steps, list(fail_codes), always_fail, delay_s, cached_tokens
        self.requests: list[dict] = []     # chat requests only
        self.probes: list[str] = []
        self._lock = threading.Lock()
        outer = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a): pass

            def _json(self, obj, code=200):
                b = json.dumps(obj).encode()
                self.send_response(code); self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)

            def do_GET(self):
                self._json({"object": "list", "data": [{"id": "fake/scripted", "object": "model"}]})

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
                if "chat/completions" not in self.path:
                    outer.probes.append(self.path)
                    return self._json({"error": "not found"}, 404)
                with outer._lock:
                    idx = len(outer.requests)
                    outer.requests.append(body)
                if outer.delay_s:
                    time.sleep(outer.delay_s)
                code = outer.always_fail or (outer.fail_codes[idx] if idx < len(outer.fail_codes) else None)
                if code:
                    return self._json({"error": {"message": f"injected {code}", "code": code}}, code)
                ok_idx = idx - min(idx, len(outer.fail_codes)) if not outer.always_fail else idx
                step = outer.steps[min(ok_idx, len(outer.steps) - 1)]
                msg = {"role": "assistant", "content": step.get("text")}
                finish = "stop"
                calls = step.get("calls") or ([{"tool": step["tool"], "args": step["args"]}] if "tool" in step else [])   # "calls": several tool calls in one turn
                if calls:
                    msg["content"] = None
                    msg["tool_calls"] = [{"id": "call_" + uuid.uuid4().hex[:8], "type": "function",
                                          "function": {"name": c["tool"], "arguments": json.dumps(c["args"])}} for c in calls]
                    finish = "tool_calls"
                usage = {"prompt_tokens": 100, "completion_tokens": 20, "total_tokens": 120}
                if outer.cached:
                    usage["prompt_tokens_details"] = {"cached_tokens": outer.cached}
                if body.get("stream"):
                    self.send_response(200); self.send_header("Content-Type", "text/event-stream"); self.end_headers()
                    base = {"id": "c", "object": "chat.completion.chunk", "created": int(time.time()), "model": "fake/scripted"}
                    delta = {"role": "assistant"}
                    if msg.get("content"): delta["content"] = msg["content"]
                    if msg.get("tool_calls"): delta["tool_calls"] = [{"index": i, **tc} for i, tc in enumerate(msg["tool_calls"])]
                    for chunk in ({**base, "choices": [{"index": 0, "delta": delta, "finish_reason": None}]},
                                  {**base, "choices": [{"index": 0, "delta": {}, "finish_reason": finish}]},
                                  {**base, "choices": [], "usage": usage}):
                        self.wfile.write(b"data: " + json.dumps(chunk).encode() + b"\n\n"); self.wfile.flush()
                    self.wfile.write(b"data: [DONE]\n\n"); self.wfile.flush()
                else:
                    self._json({"id": "c", "object": "chat.completion", "created": int(time.time()), "model": "fake/scripted",
                                "usage": usage, "choices": [{"index": 0, "message": msg, "finish_reason": finish}]})

        class Quiet(ThreadingHTTPServer):
            def handle_error(self, request, client_address):   # clients that time out and disconnect are expected
                pass
        self.httpd = Quiet(("127.0.0.1", 0), H)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}/v1"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def stop(self):
        self.httpd.shutdown()

    def system_prompts(self) -> list[str]:
        return [next((m["content"] for m in r["messages"] if m["role"] == "system"), "") or "" for r in self.requests]

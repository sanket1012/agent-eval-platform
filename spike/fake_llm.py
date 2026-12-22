"""Scripted OpenAI-compatible chat-completions server for adapter tests (zero spend).

Each run gets a list of steps. A step is {"text": "..."} or {"tool": name, "args": {...}}.
Every request is appended to a log so we can inspect what the harness sent.
"""
import json, threading, time, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class FakeLLM:
    def __init__(self, steps, log_path):
        self.steps, self.log_path, self.n = steps, log_path, 0
        self.lock = threading.Lock()
        outer = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a): pass

            def do_GET(self):  # model listing etc.
                self._json({"object": "list", "data": [{"id": "fake/model", "object": "model"}]})

            def _json(self, obj, code=200):
                b = json.dumps(obj).encode()
                self.send_response(code); self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
                if "chat/completions" not in self.path:   # capability probes (e.g. /api/show): log, 404
                    with outer.lock:
                        with open(outer.log_path, "a") as f:
                            f.write(json.dumps({"path": self.path, "idx": None, "probe": True, "body": body}) + "\n")
                    return self._json({"error": "not found"}, 404)
                with outer.lock:
                    idx = outer.n; outer.n += 1
                    with open(outer.log_path, "a") as f:
                        f.write(json.dumps({"path": self.path, "idx": idx, "stream": body.get("stream"),
                                            "model": body.get("model"), "n_messages": len(body.get("messages", [])),
                                            "tool_names": [t["function"]["name"] for t in body.get("tools", [])],
                                            "body": body if idx == 0 else None}) + "\n")
                step = outer.steps[min(idx, len(outer.steps) - 1)]
                msg = {"role": "assistant", "content": step.get("text")}
                finish = "stop"
                if "tool" in step:
                    msg["content"] = None
                    msg["tool_calls"] = [{"id": "call_" + uuid.uuid4().hex[:8], "type": "function",
                                          "function": {"name": step["tool"], "arguments": json.dumps(step["args"])}}]
                    finish = "tool_calls"
                usage = {"prompt_tokens": 100 + 10 * idx, "completion_tokens": 20, "total_tokens": 120 + 10 * idx}
                if body.get("stream"):
                    self.send_response(200); self.send_header("Content-Type", "text/event-stream"); self.end_headers()
                    base = {"id": "chatcmpl-fake", "object": "chat.completion.chunk", "created": int(time.time()), "model": "fake/model"}
                    delta = {"role": "assistant"}
                    if msg.get("content"): delta["content"] = msg["content"]
                    if msg.get("tool_calls"):
                        delta["tool_calls"] = [{"index": 0, **tc} for tc in msg["tool_calls"]]
                    for chunk in ({**base, "choices": [{"index": 0, "delta": delta, "finish_reason": None}]},
                                  {**base, "choices": [{"index": 0, "delta": {}, "finish_reason": finish}]},
                                  {**base, "choices": [], "usage": usage}):
                        self.wfile.write(b"data: " + json.dumps(chunk).encode() + b"\n\n"); self.wfile.flush()
                    self.wfile.write(b"data: [DONE]\n\n"); self.wfile.flush()
                else:
                    self._json({"id": "chatcmpl-fake", "object": "chat.completion", "created": int(time.time()),
                                "model": "fake/model", "usage": usage,
                                "choices": [{"index": 0, "message": msg, "finish_reason": finish}]})

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    @property
    def base_url(self): return f"http://127.0.0.1:{self.port}/v1"
    def stop(self): self.httpd.shutdown()

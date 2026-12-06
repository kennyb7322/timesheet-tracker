#!/usr/bin/env python3
"""Live smoke test for a deployed RideshareB (stdlib only): python3 tests/smoke_live.py https://host [LOOPS=95 for the full ride lifecycle]."""
import json, sys, time, urllib.request, urllib.error
B = sys.argv[1].rstrip("/")
def call(method, path, body=None, token=None, raw=False):
    h = {"Content-Type": "application/json"}
    if token: h["Authorization"] = "Bearer " + token
    req = urllib.request.Request(B + path, data=(json.dumps(body).encode() if body is not None else None), headers=h, method=method)
    try:
        r = urllib.request.urlopen(req, timeout=25); code = r.status; txt = r.read().decode(); hd = dict(r.headers)
    except urllib.error.HTTPError as e:
        code = e.code; txt = e.read().decode(); hd = dict(e.headers)
    if raw: return code, txt, hd
    try: return code, json.loads(txt)
    except Exception: return code, txt
ok = True
def check(name, cond, extra=""):
    global ok
    print(("PASS " if cond else "FAIL ") + name + (" " + str(extra) if extra and not cond else ""))
    ok = ok and cond
c, h = call("GET", "/api/health"); check("health ok+db+demo", c == 200 and h.get("ok") and h.get("db") and h.get("demo") is True, h)
c, r = call("POST", "/api/demo/login", {"as": "rider"}); check("demo login rider", c == 200 and r.get("token"), r)
rt = r["token"]; pair = r["pair"]
c, d = call("POST", "/api/demo/login", {"as": "driver", "pair": pair}); check("demo login driver (same pair)", c == 200, d)
dt = d["token"]
c, me = call("GET", "/api/auth/me", token=rt); check("auth/me", c == 200 and me.get("is_demo"), me)
c, q = call("POST", "/api/rides/quote", {"kind": "ride", "tier": "standard", "distance_miles": 5}); check("quote ride", c == 200 and q.get("total", 0) > 0, q)
c, q2 = call("POST", "/api/rides/quote", {"kind": "ride", "mode": "hourly", "tier": "xl", "duration_hours": 3, "stops": 2}); check("quote hourly xl 3h 2 stops", c == 200 and q2.get("total", 0) > 100, q2)
c, nb = call("GET", "/api/rides/nearby?lat=37.7749&lng=-122.4194", token=rt); check("nearby drivers listed", c == 200 and isinstance(nb, list) and len(nb) >= 1, nb if c != 200 else len(nb))
c, bad = call("POST", "/api/rides", {"kind": "ride", "pickup_address": "A", "dropoff_address": "B", "distance_miles": 3}, token=rt); check("consent required (422)", c == 422, bad)
c, bad = call("POST", "/api/rides", {"kind": "ride", "pickup_address": "A", "dropoff_address": "B", "distance_miles": 3, "consent": True, "scheduled_time": "2020-01-01T00:00:00Z"}, token=rt); check("past schedule rejected (422)", c == 422, bad)
c, ride = call("POST", "/api/rides", {"kind": "ride", "mode": "hourly", "duration_hours": 2, "tier": "standard", "pickup_address": "Union Square, San Francisco", "stops": [{"address": "Ferry Building"}], "consent": True, "payment_method": "cash", "preferences": []}, token=rt)
check("create hourly ride", c == 201 and ride.get("id"), ride)
rid = ride["id"]
seen = []
import os
for _ in range(int(os.environ.get("LOOPS","40"))):
    time.sleep(1.5)
    c, g = call("GET", f"/api/rides/{rid}", token=rt)
    if c == 200 and (not seen or seen[-1] != g["status"]): seen.append(g["status"])
    if c == 200 and g["status"] == "completed": break
print("status sequence:", seen)
check("demo auto-driver completes the ride", seen and seen[-1] == "completed" and "accepted" in seen, seen)
c, pay = call("POST", f"/api/rides/{rid}/pay", {}, token=rt); print("pay ->", c, {k: pay.get(k) for k in ("payment_status", "demo", "instructions")} if isinstance(pay, dict) else pay)
c, rec = call("GET", f"/api/rides/{rid}/receipt", token=rt); check("receipt", c == 200, rec)
c, rate = call("POST", f"/api/rides/{rid}/rate", {"stars": 5, "tip": 2, "comment": "Smooth"}, token=rt); check("rate + tip", c in (200, 201), rate)
c, pm = call("GET", "/api/payments/methods"); txt = json.dumps(pm)
check("no payment handle leaked", "$UCS" not in txt and "cash.app" not in txt and "venmo.com" not in txt, txt[:200])
c, t, hd = call("GET", "/privacy.html", raw=True); check("privacy page served", c == 200 and "Privacy" in t)
c, t, hd = call("GET", "/", raw=True); check("SPA index served", c == 200 and "RideshareB" in t)
c, t, hd = call("GET", "/manifest.webmanifest", raw=True); check("manifest", c == 200 and "RideshareB" in t)
c, t, hd = call("GET", "/api/nope", raw=True); check("unknown api route -> JSON 404", c == 404, t[:100])
print("\nOVERALL:", "ALL PASS" if ok else "FAILURES")
sys.exit(0 if ok else 1)

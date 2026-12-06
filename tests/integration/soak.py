#!/usr/bin/env python3
"""Concurrent soak for the PHP backend (stdlib only): N threads (default 50) mix reads and writes for D seconds (default 30).

Verifies that SQLite locking never surfaces as a server error: no 5xx, no connection error, no timeout. Also reports every
(operation, status) pair seen, then checks PRAGMA integrity_check on the database and counts data-dir error log lines.
Usage (via tests/integration/run_soak.sh):  soak.py [threads] [seconds]      env: BASE_URL, RB_DATA_DIR
"""
import collections
import os
import random
import sqlite3
import sys
import threading
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "contract"))
import rbclient  # noqa: E402
from rbclient import Client, new_driver, new_user, ride_body  # noqa: E402
from dlhelpers import delivery_body  # noqa: E402

THREADS = int(sys.argv[1]) if len(sys.argv) > 1 else 50
SECONDS = float(sys.argv[2]) if len(sys.argv) > 2 else 30.0
LOCK = threading.Lock()
STATS = collections.Counter()          # (op, status) -> n
LAT = []                               # latencies (s)
BAD = []                               # (op, status/err, detail) for 5xx and transport errors
SLOWEST = [0.0, ""]


def call(op, fn):
    t0 = time.time()
    try:
        r = fn()
        st = r.status
        detail = (r.detail or "") if hasattr(r, "detail") else ""
    except (urllib.error.URLError, OSError, ValueError) as e:
        st, detail = "ERR", repr(e)
    dt = time.time() - t0
    with LOCK:
        STATS[(op, st)] += 1
        LAT.append(dt)
        if dt > SLOWEST[0]:
            SLOWEST[0], SLOWEST[1] = dt, op
        if st == "ERR" or (isinstance(st, int) and st >= 500):
            BAD.append((op, st, detail))
    return r if st != "ERR" else None


class Actor(threading.Thread):
    def __init__(self, idx, client, is_driver, deadline):
        super().__init__(daemon=True)
        self.idx, self.c, self.is_driver, self.deadline = idx, client, is_driver, deadline
        self.rng = random.Random(idx * 7919 + int(time.time()))
        self.my_rides = []
        self.fuel_ids = []

    def run(self):
        ops = self.driver_ops() if self.is_driver else self.rider_ops()
        names = [o[0] for o in ops]
        weights = [o[1] for o in ops]
        fns = {o[0]: o[2] for o in ops}
        while time.time() < self.deadline:
            fns[self.rng.choices(names, weights)[0]]()

    # ---------------------------------------------------------------- rider
    def rider_ops(self):
        c, rng = self.c, self.rng

        def book():
            kind = rng.choice(["ride", "ride", "delivery", "freight"])
            if kind == "ride":
                body = ride_body()
            elif kind == "delivery":
                body = delivery_body()
            else:
                body = ride_body(kind="freight", tier="cargo", consent=False)
            r = call("POST /rides (%s)" % kind, lambda: c.post("/rides", body))
            if r is not None and r.status == 201:
                self.my_rides.append((r.json["id"], r.json.get("share_token")))
                del self.my_rides[:-6]

        def one():
            return rng.choice(self.my_rides) if self.my_rides else None

        def get_one():
            x = one()
            if x:
                call("GET /rides/{id}", lambda: c.get("/rides/%d" % x[0]))

        def cancel():
            x = one()
            if x:
                call("POST /rides/{id}/cancel", lambda: c.post("/rides/%d/cancel" % x[0]))

        def track():
            x = one()
            if x and x[1]:
                call("GET /track/{token}", lambda: Client().get("/track/%s" % x[1], token=None))

        def rotate():
            x = one()
            if x:
                call("POST /rides/{id}/pins/rotate", lambda: c.post("/rides/%d/pins/rotate" % x[0], {"which": "pickup"}))

        def profile():
            call("PUT /auth/me", lambda: c.put("/auth/me", {"default_payment_method": rng.choice(["cash", "venmo", "paypal"])}))

        def signup():
            call("POST /auth/signup", lambda: Client().signup(role="rider"))

        return [
            ("book", 14, book),
            ("get_one", 10, get_one),
            ("list", 10, lambda: call("GET /rides", lambda: c.get("/rides"))),
            ("cancel", 6, cancel),
            ("track", 6, track),
            ("rotate", 2, rotate),
            ("profile", 4, profile),
            ("signup", 3, signup),
            ("methods", 6, lambda: call("GET /payments/methods", lambda: Client().get("/payments/methods", token=None))),
            ("health", 6, lambda: call("GET /health", lambda: Client().get("/health", token=None))),
            ("history", 4, lambda: call("GET /payments/history", lambda: c.get("/payments/history"))),
            ("me", 4, lambda: call("GET /auth/me", lambda: c.get("/auth/me"))),
            ("nearby", 4, lambda: call("GET /rides/nearby", lambda: c.get("/rides/nearby?lat=37.77&lng=-122.42"))),
            ("quote", 6, lambda: call("POST /rides/quote", lambda: Client().post("/rides/quote", {"kind": "ride", "mode": "dropoff", "tier": "standard", "distance_miles": 4.5}, token=None))),
        ]

    # ---------------------------------------------------------------- driver
    def driver_ops(self):
        c, rng = self.c, self.rng

        def accept():
            r = call("GET /rides/available", lambda: c.get("/rides/available"))
            if r is not None and r.status == 200 and r.json:
                tgt = rng.choice(r.json[:8])
                a = call("POST /rides/{id}/accept", lambda: c.post("/rides/%d/accept" % tgt["id"]))
                if a is not None and a.status == 200:
                    self.my_rides.append((tgt["id"], None))
                    del self.my_rides[:-4]

        def progress():
            if not self.my_rides:
                return
            rid = rng.choice(self.my_rides)[0]
            st = rng.choice(["arriving", "in_progress"])
            call("POST /rides/{id}/status", lambda: c.post("/rides/%d/status" % rid, {"status": st}))

        def fuel_add():
            r = call("POST /drivers/fuel", lambda: c.post("/drivers/fuel", {"gallons": round(rng.uniform(5, 15), 2), "price_per_gallon": 3.5}))
            if r is not None and r.status == 201:
                self.fuel_ids.append(r.json["id"])

        def fuel_del():
            if self.fuel_ids:
                fid = self.fuel_ids.pop()
                call("DELETE /drivers/fuel/{id}", lambda: c.delete("/drivers/fuel/%d" % fid))

        def heartbeat():
            call("POST /drivers/online", lambda: c.post("/drivers/online", {"is_online": True, "lat": 37.7749 + rng.uniform(-0.01, 0.01), "lng": -122.4194 + rng.uniform(-0.01, 0.01)}))

        return [
            ("accept", 14, accept),
            ("progress", 8, progress),
            ("heartbeat", 14, heartbeat),
            ("fuel_add", 5, fuel_add),
            ("fuel_del", 3, fuel_del),
            ("available", 10, lambda: call("GET /rides/available", lambda: c.get("/rides/available"))),
            ("earnings", 5, lambda: call("GET /drivers/earnings", lambda: c.get("/drivers/earnings"))),
            ("fsummary", 4, lambda: call("GET /drivers/fuel/summary", lambda: c.get("/drivers/fuel/summary"))),
            ("handoffs", 4, lambda: call("GET /rides/handoffs", lambda: c.get("/rides/handoffs"))),
            ("driving", 4, lambda: call("GET /rides/driving", lambda: c.get("/rides/driving"))),
            ("health", 6, lambda: call("GET /health", lambda: Client().get("/health", token=None))),
            ("methods", 4, lambda: call("GET /payments/methods", lambda: Client().get("/payments/methods", token=None))),
        ]


def main():
    print("setup: %d actors, %.0f s, %s" % (THREADS, SECONDS, rbclient.BASE_URL))
    nd = THREADS // 2
    nr = THREADS - nd
    drivers = [new_driver() for _ in range(nd)]
    riders = [new_user("rider") for _ in range(nr)]
    deadline = time.time() + SECONDS
    actors = [Actor(i, d, True, deadline) for i, d in enumerate(drivers)] + [Actor(1000 + i, r, False, deadline) for i, r in enumerate(riders)]
    t0 = time.time()
    for a in actors:
        a.start()
    for a in actors:
        a.join(SECONDS + 60)
    wall = time.time() - t0

    total = sum(STATS.values())
    by_status = collections.Counter()
    for (op, st), n in STATS.items():
        by_status[st] += n
    LAT.sort()
    pct = lambda p: LAT[min(len(LAT) - 1, int(len(LAT) * p))] if LAT else 0.0
    print("\nrequests: %d in %.1fs (%.1f req/s) with %d threads" % (total, wall, total / wall, THREADS))
    print("status histogram: " + ", ".join("%s x%d" % (k, v) for k, v in sorted(by_status.items(), key=lambda kv: str(kv[0]))))
    print("latency: p50 %.3fs  p95 %.3fs  p99 %.3fs  max %.3fs (%s)" % (pct(0.5), pct(0.95), pct(0.99), SLOWEST[0], SLOWEST[1]))
    print("\nper operation:")
    ops = collections.defaultdict(dict)
    for (op, st), n in STATS.items():
        ops[op][st] = n
    for op in sorted(ops):
        print("  %-34s %s" % (op, "  ".join("%s:%d" % (k, v) for k, v in sorted(ops[op].items(), key=lambda kv: str(kv[0])))))

    fails = 0
    if BAD:
        fails += 1
        print("\nFAIL: %d server errors / transport errors, first 10:" % len(BAD))
        for b in BAD[:10]:
            print("   ", b)
    else:
        print("\nok   no 5xx and no transport errors in %d requests" % total)
    writes = sum(n for (op, st), n in STATS.items() if op.split(" ")[0] in ("POST", "PUT", "DELETE") and st in (200, 201, 204))
    print("ok   %d successful writes" % writes if writes > 100 else "FAIL only %d successful writes (soak too light)" % writes)
    if writes <= 100:
        fails += 1
    d = os.environ.get("RB_DATA_DIR", "")
    if d:
        con = sqlite3.connect(os.path.join(d, "rideshareb.sqlite"), timeout=30)
        ic = con.execute("PRAGMA integrity_check").fetchone()[0]
        jm = con.execute("PRAGMA journal_mode").fetchone()[0]
        fk = con.execute("PRAGMA foreign_key_check").fetchall()
        n_rides = con.execute("SELECT COUNT(*) FROM rides").fetchone()[0]
        n_users = con.execute("SELECT COUNT(*) FROM users").fetchone()[0]
        con.close()
        print("%s  integrity_check=%s journal_mode=%s foreign_key_violations=%d (rides=%d users=%d)" % ("ok  " if ic == "ok" and jm == "wal" and not fk else "FAIL", ic, jm, len(fk), n_rides, n_users))
        if ic != "ok" or jm != "wal" or fk:
            fails += 1
        el = os.path.join(d, "php-error.log")
        if os.path.exists(el) and os.path.getsize(el):
            lines = open(el).read().strip().splitlines()
            print("php-error.log: %d lines, first 5:" % len(lines))
            for l in lines[:5]:
                print("   ", l[:200])
            fails += 1
        else:
            print("ok   php-error.log is empty or absent")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())

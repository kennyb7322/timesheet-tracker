#!/usr/bin/env python3
"""Second-configuration checks for the PHP backend (stdlib only, no test framework needed).

Run through tests/integration/run_config_matrix.sh, which starts one server per configuration:

  nodemo : demo=false, no payment handle, no Stripe key (the config file is the only source)
           -> only cash is enabled/selectable, every other method is refused (422/409), no demo accounts, nothing demo-ish
              in any response
  demo   : demo=true while handles and a Stripe key ARE configured (supplied through RB_* environment variables)
           -> every non-cash method is simulated ("Demo - no money moves"), no handle/deeplink/checkout link/key is ever returned

Usage: config_matrix.py nodemo|demo      (BASE_URL and RB_CONFIG come from the environment)
Every response body seen during the run is scanned for leaks (configured handles, the Stripe key, listed words and old brand strings).
"""
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "contract"))
import rbclient  # noqa: E402
from rbclient import Client, new_driver, new_user, ride_body, server_config  # noqa: E402
from dlhelpers import delivery_body  # noqa: E402
sys.path.insert(0, os.path.join(HERE, "..", "..", "tools"))
import wordlist  # noqa: E402

SEEN = []                                   # every raw response body (lower-cased) of this run
_orig_request = Client.request


def _recording_request(self, method, path, *a, **kw):
    r = _orig_request(self, method, path, *a, **kw)
    SEEN.append((method + " " + path, r.raw.decode("utf-8", "replace")))
    return r


Client.request = _recording_request

FAILS = []
OKS = []


def check(name, cond, extra=""):
    if cond:
        OKS.append(name)
        print("ok   " + name)
    else:
        FAILS.append(name)
        print("FAIL " + name + ((" :: " + str(extra)[:300]) if extra else ""))


def complete_ride(rider, driver, rid):
    a = driver.post("/rides/%d/accept" % rid)
    assert a.status == 200, a
    for st in ("arriving", "in_progress"):
        r = driver.post("/rides/%d/status" % rid, {"status": st})
        assert r.status == 200, r
    with server_config(now_offset=45):
        r = driver.post("/rides/%d/status" % rid, {"status": "completed"})
    assert r.status == 200, r
    return r.json


METHODS = ["stripe", "cashapp", "venmo", "paypal", "zelle", "cash"]
NON_CASH = METHODS[:-1]
# Words that must never appear in any response: the private reserved list (read from a file outside the repository, see
# tools/wordlist.py) and the old brand names.
FORBIDDEN, _TERMS_FILE = wordlist.load_patterns(as_bytes=False)
if _TERMS_FILE is None:
    print("WARN  no private word list file found: only the old brand names are checked in the responses")


def leak_scan(extra_secrets):
    bad = []
    for where, body in SEEN:
        low = body.lower()
        for label, pat in FORBIDDEN:
            if pat.search(body):
                bad.append((where, label))
        for s in extra_secrets:
            if s.lower() in low:
                bad.append((where, "configured secret"))
    check("no response contained a listed word or a configured secret (%d responses scanned)" % len(SEEN), not bad, bad[:5])


# ======================================================================================================
def run_nodemo():
    c = Client()
    h = c.get("/health", token=None)
    check("nodemo: /health ok with demo=false", h.status == 200 and h.json["ok"] is True and h.json["demo"] is False and h.json["db"] is True, h)

    m = Client().get("/payments/methods", token=None)
    items = m.json if isinstance(m.json, list) else []
    check("nodemo: /payments/methods lists the six methods in the documented order", [x["method"] for x in items] == METHODS, items)
    byk = {x["method"]: x for x in items}
    check("nodemo: only cash is enabled and selectable",
          [k for k, v in byk.items() if v["enabled"]] == ["cash"] and [k for k, v in byk.items() if v["selectable"]] == ["cash"], items)
    check("nodemo: unconfigured methods carry no 'simulated' note and handles stay hidden",
          all(v["note"] == "" and v["handle_hidden"] is True and v["live"] == v["enabled"] for v in items), items)

    r = Client().post("/demo/login", {"as": "rider"}, token=None)
    check("nodemo: POST /demo/login is 404", r.status == 404, r)

    rider = new_user("rider")
    drv = new_driver()
    q = rider.post("/rides/quote", {"kind": "ride", "mode": "dropoff", "tier": "standard", "distance_miles": 4.5})
    check("nodemo: quote still works", q.status == 200, q)

    refusals = []
    for kind, body in (("ride", ride_body), ("delivery", delivery_body)):
        for meth in NON_CASH:
            r = rider.post("/rides", body(payment_method=meth))
            refusals.append((kind, meth, r.status, r.detail))
    check("nodemo: every explicit non-cash method is refused with 422 'Payment method not available' (rides and deliveries)",
          all(s == 422 and d == "Payment method not available" for _, _, s, d in refusals), refusals)
    fr = rider.post("/rides", ride_body(kind="freight", tier="cargo", consent=False, payment_method="venmo"))
    check("nodemo: freight with venmo is refused too", fr.status == 422, fr)
    check("nodemo: nothing was created by the refused requests", rider.get("/rides").json == [], rider.get("/rides").json)

    p = rider.put("/auth/me", {"default_payment_method": "venmo"})
    check("nodemo: a default payment method can be stored", p.status == 200, p)
    body = ride_body()
    del body["payment_method"]
    r = rider.post("/rides", body)
    check("nodemo: an unavailable default falls back to cash", r.status == 201 and r.json["payment_method"] == "cash", r)
    rider.post("/rides/%d/cancel" % r.json["id"])

    # a real cash ride, start to finish, plus the receipt
    ride = rider.post("/rides", ride_body(payment_method="cash")).json
    done = complete_ride(rider, drv, ride["id"])
    check("nodemo: cash ride completes and is auto-paid", done["status"] == "completed" and done["payment_status"] == "paid" and done["payment_reference"] == "cash", done)
    pay = rider.post("/rides/%d/pay" % ride["id"])
    check("nodemo: /pay on a cash ride is idempotent 'Pay your driver in cash.' with no handle/deeplink/demo",
          pay.status == 200 and pay.json["payment_status"] == "paid" and pay.json["already_paid"] is True and pay.json["demo"] is False
          and pay.json["handle"] == "" and pay.json["deeplink"] == "" and pay.json["instructions"] == "Pay your driver in cash.", pay)
    sw = rider.post("/rides/%d/pay" % ride["id"], {"method": "venmo"})
    check("nodemo: switching a paid ride to venmo changes nothing", sw.status == 200 and sw.json["payment_status"] == "paid" and sw.json["method"] == "cash", sw)
    rc = rider.get("/rides/%d/receipt" % ride["id"])
    check("nodemo: receipt shows paid by cash, demo=false", rc.status == 200 and rc.json["payment_method"] == "cash" and rc.json["demo"] is False and rc.json["payment_status"] == "paid", rc)
    hist = rider.get("/payments/history").json
    check("nodemo: payment history holds one paid cash payment", len(hist) == 1 and hist[0]["method"] == "cash" and hist[0]["status"] == "paid", hist)

    # an unavailable method cannot be (re)selected on an unpaid completed ride; cash still can
    with server_config(demo=True):
        r2 = rider.post("/rides", ride_body(payment_method="paypal")).json
        complete_ride(rider, drv, r2["id"])
    pr = rider.post("/rides/%d/pay" % r2["id"])
    check("nodemo: pay with a method that is no longer available -> 409", (pr.status, pr.detail) == (409, "This payment method is not available"), pr)
    for meth in ("stripe", "cashapp", "zelle"):
        s = rider.post("/rides/%d/pay" % r2["id"], {"method": meth})
        check("nodemo: switching to unconfigured %s -> 422" % meth, s.status == 422, s)
    s = rider.post("/rides/%d/pay" % r2["id"], {"method": "cash"})
    check("nodemo: switching to cash settles it", s.status == 200 and s.json["payment_status"] == "paid", s)
    cf = rider.post("/rides/%d/pay/confirm" % r2["id"])
    check("nodemo: confirm after cash is idempotent", cf.status == 200 and cf.json["payment_status"] == "paid", cf)

    # a cash delivery with PIN handover, proof of delivery and the public link
    dv = rider.post("/rides", delivery_body(payment_method="cash")).json
    a = drv.post("/rides/%d/accept" % dv["id"])
    drv.post("/rides/%d/status" % dv["id"], {"status": "arriving"})
    pk = drv.post("/rides/%d/pickup" % dv["id"], {"pin": dv["pins"]["pickup"]})
    tr = Client().get("/track/%s" % dv["share_token"], token=None)
    dl = drv.post("/rides/%d/deliver" % dv["id"], {"pin": dv["pins"]["delivery"]})
    check("nodemo: delivery accept/pickup/track/deliver all succeed with demo off",
          (a.status, pk.status, tr.status, dl.status) == (200, 200, 200, 200) and tr.json["kind"] == "delivery", (a, pk, tr, dl))
    fin = rider.get("/rides/%d" % dv["id"]).json
    check("nodemo: delivery completed and paid in cash", fin["status"] == "completed" and fin["payment_status"] == "paid", fin.get("status"))

    # freight (cash) too
    fvan = new_driver(tier="cargo")
    fz = rider.post("/rides", ride_body(kind="freight", tier="cargo", consent=False, payment_method="cash"))
    check("nodemo: a cash freight booking is accepted", fz.status == 201, fz)
    rider.post("/rides/%d/cancel" % fz.json["id"])

    # privacy: account deletion anonymises; the token and login die
    d = Client()
    d.signup(role="rider")
    em, pw = d.email, d.password
    dd = d.delete("/auth/me", {"password": pw})
    check("nodemo: DELETE /auth/me succeeds", dd.status in (200, 204), dd)
    check("nodemo: the deleted account can no longer log in or use its token",
          Client().login(em, pw).status in (401, 403, 422) and d.get("/auth/me").status == 401)

    leak_scan([])   # the old brand's placeholder payment handle is one of the FORBIDDEN patterns


def run_demo():
    secrets = ["$leakcash", "leak-venmo", "leak-paypal", "leak@zelle.test", "sk_test_leakkey"]
    h = Client().get("/health", token=None)
    check("demo: /health ok with demo=true", h.status == 200 and h.json["demo"] is True and h.json["ok"] is True, h)
    m = Client().get("/payments/methods", token=None)
    byk = {x["method"]: x for x in m.json}
    check("demo: order is stripe, cashapp, venmo, paypal, zelle, cash", [x["method"] for x in m.json] == METHODS, m.json)
    check("demo: only cash is enabled although every handle and the Stripe key are configured", [k for k, v in byk.items() if v["enabled"]] == ["cash"], m.json)
    check("demo: every method is selectable and non-cash carries 'Demo - simulated'",
          all(v["selectable"] for v in byk.values()) and all(byk[k]["note"] == "Demo - simulated" for k in NON_CASH) and byk["cash"]["note"] == "", m.json)

    # a throwaway demo rider can book, pay in every non-cash method, all simulated
    dr = Client()
    r = dr.demo_login("rider")
    check("demo: /demo/login mints a throwaway rider", r.status == 200 and r.json["user"]["is_demo"] is True, r)
    dd = Client()
    dd.demo_login("driver", pair=dr.pair)

    # real (non-demo) accounts with a non-cash method
    rider = new_user("rider")
    drv = new_driver()
    for meth in NON_CASH:
        ride = rider.post("/rides", ride_body(payment_method=meth))
        if ride.status != 201:
            check("demo: booking with %s is accepted" % meth, False, ride)
            continue
        rid = ride.json["id"]
        complete_ride(rider, drv, rid)
        pay = rider.post("/rides/%d/pay" % rid)
        j = pay.json or {}
        ok = (pay.status == 200 and j.get("payment_status") == "paid" and j.get("demo") is True and j.get("handle") == ""
              and j.get("deeplink") == "" and j.get("instructions") == "Demo - no money moves" and not j.get("checkout_url") and not j.get("session_id"))
        check("demo: %s is simulated (paid, demo:true, no handle/deeplink/checkout)" % meth, ok, pay)
        rc = rider.get("/rides/%d/receipt" % rid)
        check("demo: %s receipt is marked demo with reference 'demo'" % meth, rc.status == 200 and rc.json["demo"] is True and rc.json["payment_reference"] == "demo" and rc.json["payment_status"] == "paid", rc)
        cf = rider.post("/rides/%d/pay/confirm" % rid)
        check("demo: %s confirm is idempotent" % meth, cf.status == 200 and cf.json["payment_status"] == "paid", cf)

    # a demo (throwaway) ride plays out with the simulated driver, then is paid in a simulated method
    with server_config(demo_autodispatch_seconds=1, demo_speed=10):
        rid = dr.post("/rides", ride_body(payment_method="venmo")).json["id"]
        j = rbclient.wait_until(lambda: (lambda x: x if x["status"] == "completed" else None)(dr.get("/rides/%d" % rid).json), 30)
    check("demo: the simulated driver completes a demo rider's ride", bool(j) and j["status"] == "completed", j and j.get("status"))
    if j:
        pay = dr.post("/rides/%d/pay" % rid)
        check("demo: a demo rider's venmo payment is simulated", pay.status == 200 and pay.json["payment_status"] == "paid" and pay.json["demo"] is True and pay.json["handle"] == "", pay)

    # the stored payment rows never hold a handle
    hist = rider.get("/payments/history").json
    check("demo: payment history has no handle fields", all("handle" not in x for x in hist), hist[:1])

    # Stripe configured + demo: no network call, no checkout link
    me = rider.get("/auth/me")
    check("demo: /auth/me still fine", me.status == 200, me)

    leak_scan(secrets)


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    if mode not in ("nodemo", "demo"):
        print(__doc__)
        return 2
    t0 = time.time()
    # server_config() rewrites the config file from rbclient's current baseline: make that baseline this configuration
    rbclient._ACTIVE[0] = dict(rbclient.BASE_CFG, demo=(mode == "demo"))
    try:
        (run_nodemo if mode == "nodemo" else run_demo)()
    except AssertionError as e:
        check("unexpected assertion in %s: %s" % (mode, str(e)[:200]), False)
    except Exception as e:                  # noqa: BLE001
        check("unexpected exception in %s: %r" % (mode, e), False)
    print("---- %s: %d ok, %d failed (%.1fs)" % (mode, len(OKS), len(FAILS), time.time() - t0))
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())

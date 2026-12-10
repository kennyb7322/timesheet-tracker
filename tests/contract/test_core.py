"""RideshareB backend core contract tests (BE part 1): system, auth, fares, drivers, rides, ratings, payments, demo mode.

Run through tests/run_contract.sh (it starts php -S on 8101 with an isolated RB_DATA_DIR and RB_CONFIG and kills it afterwards).
Environment: BASE_URL, RB_DATA_DIR, RB_CONFIG. Tests that move the server clock or change the config use rbclient.server_config(),
which rewrites the config file the server re-reads on every request. Nothing here spawns a process.
"""
import base64
import hashlib
import hmac
import http.server
import json
import os
import random
import socketserver
import threading
import time
import unittest
import urllib.parse
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

from rbclient import (BASE_CFG, BASE_URL, RB_CONFIG, Client, data_dir, new_driver, new_user, ride_body, secret_key, server_config,
                      wait_until, write_config)

NEEDS_CFG = unittest.skipUnless(RB_CONFIG, "RB_CONFIG not set (run through tests/run_contract.sh)")


def rand_coords():
    """A point far from San Francisco so unrelated tests never share 'nearby' results."""
    return round(random.uniform(-60, 60), 4), round(random.uniform(-170, 170), 4)


def iso_in(seconds):
    return (datetime.now(timezone.utc) + timedelta(seconds=seconds)).strftime("%Y-%m-%dT%H:%M:%S+00:00")


def b64u(b):
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def forge(payload, key=None):
    p = b64u(json.dumps(payload, separators=(",", ":")).encode())
    k = bytes.fromhex(key or secret_key())
    return p + "." + b64u(hmac.new(k, p.encode(), hashlib.sha256).digest())


def start_trip(driver, rid):
    """accepted -> arriving -> in_progress (the driver must already hold the ride)."""
    a = driver.post("/rides/%d/status" % rid, {"status": "arriving"})
    assert a.status == 200, a
    s = driver.post("/rides/%d/status" % rid, {"status": "in_progress"})
    assert s.status == 200, s
    return s


def finish_trip(driver, rid):
    """Complete a started trip; jumps the server clock 45 s so the 30 s minimum is satisfied without waiting."""
    with server_config(now_offset=45):
        r = driver.post("/rides/%d/status" % rid, {"status": "completed"})
    assert r.status == 200, r
    return r


def book(rider, **over):
    r = rider.post("/rides", ride_body(**over))
    assert r.status == 201, r
    return r.json


def book_and_accept(rider, driver, **over):
    ride = book(rider, **over)
    a = driver.post("/rides/%d/accept" % ride["id"])
    assert a.status == 200, a
    return a.json


def completed_ride(rider=None, driver=None, **over):
    rider = rider or new_user()
    driver = driver or new_driver()
    ride = book_and_accept(rider, driver, **over)
    start_trip(driver, ride["id"])
    finish_trip(driver, ride["id"])
    return rider, driver, ride["id"]


# ======================================================================================================
class TestSystem(unittest.TestCase):
    def test_health(self):
        r = Client().get("/health", token=None)
        self.assertEqual(r.status, 200)
        self.assertEqual(set(r.json), {"ok", "status", "service", "version", "db", "demo"})
        self.assertTrue(r.json["ok"] and r.json["db"])
        self.assertEqual(r.json["service"], "rideshareb")
        self.assertEqual(r.json["status"], "ok")
        self.assertTrue(r.json["demo"])
        h = r.headers
        self.assertIn("application/json", h["content-type"])
        self.assertIn("charset=utf-8", h["content-type"])
        self.assertEqual(h["cache-control"], "no-store")
        self.assertEqual(h["x-content-type-options"], "nosniff")
        self.assertFalse([k for k in h if k.startswith("access-control-")])

    def test_unknown_path_and_method(self):
        c = Client()
        r = c.get("/nope", token=None)
        self.assertEqual((r.status, r.json), (404, {"detail": "Not found"}))
        r = c.request("DELETE", "/health", token=None)
        self.assertEqual((r.status, r.json), (405, {"detail": "Method not allowed"}))
        self.assertIn("GET", r.headers["allow"])
        r = c.get("/rides/99999999999999999999", token=None)
        self.assertEqual(r.status, 404)

    def test_options_and_head(self):
        c = Client()
        r = c.request("OPTIONS", "/rides", token=None)
        self.assertEqual(r.status, 204)
        self.assertIn("POST", r.headers["allow"])
        self.assertEqual(r.raw, b"")
        r = c.request("HEAD", "/health", token=None)
        self.assertEqual((r.status, r.raw), (200, b""))

    def test_trailing_slash(self):
        c = Client()
        self.assertEqual(c.get("/health/", token=None).status, 200)
        self.assertEqual(c.get("/rides/", token=None).status, 401)
        self.assertEqual(c.get("/rides", token=None).status, 401)

    def test_bad_bodies(self):
        c = Client()
        self.assertEqual(c.request("POST", "/auth/login", raw_body="not json", token=None).status, 400)
        self.assertEqual(c.request("POST", "/auth/login", raw_body="[1,2]", token=None).status, 400)
        self.assertEqual(c.request("POST", "/auth/login", raw_body=b'{"email":"\xff\xfe"}', token=None).status, 400)
        big = json.dumps({"email": "a@b.co", "password": "x" * 70000})
        r = c.request("POST", "/auth/login", raw_body=big, token=None)
        self.assertEqual(r.status, 413)
        self.assertIsInstance(r.detail, str)

    def test_internals_not_served(self):
        c = Client()
        for p in ("/lib/auth.php", "/config.php", "/config.sample.php", "/../lib/db.php"):
            r = c.get(p, token=None)
            self.assertIn(r.status, (403, 404), p)
            self.assertNotIn(b"<?php", r.raw)

    def test_demo_login_validation(self):
        c = Client()
        self.assertEqual(c.post("/demo/login", {"as": "admin"}, token=None).status, 400)
        self.assertEqual(c.post("/demo/login", {}, token=None).status, 400)
        self.assertEqual(c.post("/demo/login", {"as": "rider", "pair": "XYZ"}, token=None).status, 400)


# ======================================================================================================
class TestAuth(unittest.TestCase):
    def test_signup_login_me_update(self):
        c = Client()
        email = "Dana.%s@Example.com" % uuid.uuid4().hex[:8]
        r = c.signup(name="  Dana Kim  ", email=email, phone="+1 (415) 555-0100", role="both")
        self.assertEqual(r.status, 201, r)
        self.assertEqual(r.json["expires_in"], 604800)
        u = r.json["user"]
        self.assertEqual(u["name"], "Dana Kim")
        self.assertEqual(u["email"], email.lower())
        self.assertEqual((u["role"], u["default_payment_method"], u["rating"], u["rating_count"], u["hourly_rate"], u["is_demo"]),
                         ("both", "cash", 5.0, 0, 45.0, False))
        self.assertNotIn("password", json.dumps(u))
        self.assertEqual(Client().login(email.upper(), "password123").status, 200)
        self.assertEqual(c.get("/auth/me").json["id"], u["id"])
        up = c.put("/auth/me", {"name": "Dana K", "phone": "555-1234", "default_payment_method": "venmo", "hourly_rate": 55})
        self.assertEqual(up.status, 200, up)
        self.assertEqual((up.json["name"], up.json["default_payment_method"], up.json["hourly_rate"]), ("Dana K", "venmo", 55.0))

    def test_signup_validation(self):
        c = Client()
        ok = {"name": "A", "email": "a%s@example.com" % uuid.uuid4().hex[:8], "password": "password123"}
        cases = [
            ({**ok, "password": "short"}, 422), ({**ok, "password": "x" * 73}, 422), ({**ok, "email": "nope"}, 422),
            ({**ok, "name": ""}, 422), ({**ok, "name": "x" * 61}, 422), ({**ok, "phone": "abc"}, 422),
            ({**ok, "email": "x@y.invalid"}, 422), ({**ok, "email": "deleted-1-abcd@deleted.invalid"}, 422),
            ({**ok, "role": "admin"}, 400), ({**ok, "email": "x" * 130 + "@example.com"}, 422),
            ({**ok, "name": "bad\nname"}, 422),
        ]
        for body, want in cases:
            r = c.post("/auth/signup", body, token=None)
            self.assertEqual(r.status, want, (body, r))
            self.assertIsInstance(r.detail, str)

    def test_duplicate_email_and_race(self):
        c = new_user()
        r = Client().signup(email=c.email.upper())
        self.assertEqual((r.status, r.detail), (409, "An account with that email already exists"))
        email = "race-%s@example.com" % uuid.uuid4().hex[:8]
        with ThreadPoolExecutor(4) as ex:
            res = list(ex.map(lambda _: Client().signup(email=email), range(4)))
        self.assertEqual(sorted(x.status for x in res).count(201), 1, res)
        self.assertTrue(all(x.status in (201, 409) for x in res), res)

    def test_login_failures(self):
        c = new_user()
        r = Client().login(c.email, "wrong-password")
        self.assertEqual((r.status, r.detail), (401, "Incorrect email or password"))
        r2 = Client().login("nobody-%s@example.com" % uuid.uuid4().hex[:6], "whatever12")
        self.assertEqual((r2.status, r2.detail), (401, "Incorrect email or password"))

    def test_update_validation(self):
        c = new_user()
        self.assertEqual(c.put("/auth/me", {"role": "admin"}).status, 400)
        self.assertEqual(c.put("/auth/me", {"default_payment_method": "bitcoin"}).status, 400)
        self.assertEqual(c.put("/auth/me", {"hourly_rate": 29}).status, 422)
        self.assertEqual(c.put("/auth/me", {"hourly_rate": 101}).status, 422)
        self.assertEqual(c.put("/auth/me", {"name": ""}).status, 422)
        self.assertEqual(c.put("/auth/me", {"phone": "x"}).status, 422)
        self.assertEqual(c.put("/auth/me", {"role": "both"}).json["role"], "both")

    def test_authentication_required(self):
        c = Client()
        for m, p in [("GET", "/auth/me"), ("GET", "/rides"), ("POST", "/rides"), ("GET", "/rides/available"), ("GET", "/rides/driving"),
                     ("GET", "/rides/1"), ("POST", "/rides/1/accept"), ("POST", "/rides/1/status"), ("POST", "/rides/1/cancel"),
                     ("POST", "/rides/1/pay"), ("GET", "/rides/1/receipt"), ("POST", "/rides/1/rate"), ("GET", "/payments/history"),
                     ("POST", "/drivers/online"), ("GET", "/drivers/vehicles"), ("GET", "/drivers/earnings"), ("GET", "/rides/nearby"),
                     ("POST", "/auth/logout-all"), ("PUT", "/auth/password"), ("DELETE", "/auth/me")]:
            r = c.request(m, p, {} if m != "GET" else None, token=None)
            self.assertEqual(r.status, 401, (m, p, r))
            self.assertEqual(r.detail, "Not authenticated")

    def test_header_selection(self):
        c = new_user()
        # a Basic Authorization (host/WAF injected) plus a valid X-RB-Authorization works
        r = c.get("/auth/me", token=None, headers={"Authorization": "Basic dXNlcjpwYXNz", "X-RB-Authorization": "Bearer " + c.token})
        self.assertEqual(r.status, 200, r)
        # first Bearer source wins, even when it is bad
        r = c.get("/auth/me", token=None, headers={"Authorization": "Bearer garbage", "X-RB-Authorization": "Bearer " + c.token})
        self.assertEqual(r.status, 401)
        r = c.get("/auth/me", token=None, headers={"X-RB-Authorization": "Bearer " + c.token})
        self.assertEqual(r.status, 200)
        r = c.get("/auth/me", token=None, headers={"Authorization": "Token " + c.token})
        self.assertEqual((r.status, r.detail), (401, "Not authenticated"))

    def test_strict_tokens(self):
        c = new_user()
        uid = c.user["id"]
        now = int(time.time())
        good = forge({"uid": uid, "exp": now + 3600 + 604800 - 3600})
        self.assertEqual(c.get("/auth/me", token=good).status, 200, "a token forged with secret.key must work")
        bad = {
            "uid as string": forge({"uid": str(uid), "exp": now + 604800}),
            "float exp": forge({"uid": uid, "exp": float(now + 604800)}),
            "extra key": forge({"uid": uid, "exp": now + 604800, "admin": 1}),
            "expired": forge({"uid": uid, "exp": now - 10}),
            "other user missing": forge({"uid": 99999999, "exp": now + 604800}),
            "wrong key": forge({"uid": uid, "exp": now + 604800}, key="00" * 32),
            "tampered": good[:-3] + ("AAA" if not good.endswith("AAA") else "BBB"),
            "two dots": good + ".x",
            "no dot": good.replace(".", ""),
            "too long": good + "A" * 400,
            "bad alphabet": good.replace(".", "+."),
            "padding": good + "=",
        }
        for name, tok in bad.items():
            r = c.get("/auth/me", token=tok)
            self.assertEqual(r.status, 401, name)
            self.assertEqual(r.detail, "Invalid or expired token", name)

    def test_logout_all_revokes(self):
        c = new_user()
        old = c.token
        time.sleep(1.1)
        self.assertEqual(c.post("/auth/logout-all").status, 200)
        self.assertEqual(c.get("/auth/me", token=old).status, 401)
        r = Client().login(c.email, c.password)       # same second as the revocation: still gets a usable token
        self.assertEqual(r.status, 200)
        self.assertEqual(Client(token=r.json["token"]).get("/auth/me").status, 200)

    def test_change_password(self):
        c = new_user()
        old = c.token
        time.sleep(1.1)
        r = c.put("/auth/password", {"current_password": "nope-nope", "new_password": "another-pass1"})
        self.assertEqual((r.status, r.detail), (403, "Incorrect password"))
        self.assertEqual(c.put("/auth/password", {"current_password": c.password, "new_password": "short"}).status, 422)
        self.assertEqual(c.put("/auth/password", {"current_password": c.password, "new_password": c.password}).status, 422)
        r = c.put("/auth/password", {"current_password": c.password, "new_password": "another-pass1"})
        self.assertEqual(r.status, 200, r)
        self.assertEqual(c.get("/auth/me", token=old).status, 401)
        self.assertEqual(c.get("/auth/me", token=r.json["token"]).status, 200)
        self.assertEqual(Client().login(c.email, c.password).status, 401)
        self.assertEqual(Client().login(c.email, "another-pass1").status, 200)

    def test_delete_account(self):
        c = new_user("both", phone="+14155550100")
        ride = book(c, notes="gate code 1234", pickup_address="12 Secret Lane, Springfield, IL", preferences=["quiet"])
        # wrong password
        r = c.delete("/auth/me", {"password": "wrong-wrong"})
        self.assertEqual((r.status, r.detail), (403, "Incorrect password"))
        self.assertEqual(c.get("/auth/me").status, 200, "a wrong password must not end the session")
        # active ride blocks
        r = c.delete("/auth/me", {"password": c.password})
        self.assertEqual((r.status, r.detail), (409, "Finish or cancel your active rides first"))
        r = c.delete("/auth/me", {"password": c.password, "cancel_active": True})
        self.assertEqual(r.status, 200, r)
        self.assertEqual(c.get("/auth/me").status, 401)
        self.assertEqual(Client().login(c.email, c.password).status, 401)
        # the ride is cancelled and anonymised; the driver (who never had it) cannot see it
        row = self._db_ride(ride["id"])
        self.assertEqual(row["status"], "cancelled")
        self.assertEqual((row["notes"], row["preferences_json"], row["pickup_address"]), ("", "[]", "Springfield, IL"))
        u = self._db_user(c.user["id"])
        self.assertEqual((u["name"], u["phone"], u["password_hash"]), ("Deleted user", "", "!"))
        self.assertTrue(u["email"].endswith("@deleted.invalid"))
        self.assertEqual(Client().signup(email=u["email"]).status, 422)

    def test_delete_anonymises_legs_and_vehicle_snapshots(self):
        rider, d = new_user("both"), new_driver()
        r1 = book_and_accept(rider, d, pickup_address="9 Hidden Rd, Springfield, IL", dropoff_address="3 Private Ln, Shelbyville, IL")
        start_trip(d, r1["id"])
        finish_trip(d, r1["id"])
        self.assertEqual(rider.get("/rides/%d" % r1["id"]).json["driver"]["vehicle"]["plate"], "ABC123")
        r = d.delete("/auth/me", {"password": d.password})
        self.assertEqual(r.status, 200, r)
        j = rider.get("/rides/%d" % r1["id"]).json
        self.assertEqual(j["driver"]["name"], "Deleted user")
        self.assertEqual(j["driver"]["vehicle"]["plate"], "", "plate blanked in the leg snapshot")
        self.assertEqual(j["custody_events"][1]["actor_name"], "Deleted user")
        self.assertEqual(rider.get("/rides/%d" % r1["id"]).json["pickup_address"], "9 Hidden Rd, Springfield, IL", "the rider's own data is untouched")
        # now the rider leaves: addresses on the rider's rides (incl. legs) become areas
        r2, d2 = new_user(), new_driver()
        ride = book_and_accept(rider, d2, pickup_address="9 Hidden Rd, Springfield, IL", dropoff_address="3 Private Ln, Shelbyville, IL")
        self.assertEqual(rider.delete("/auth/me", {"password": rider.password, "cancel_active": True}).status, 200)
        row = self._db_ride(r1["id"])
        self.assertEqual((row["pickup_address"], row["dropoff_address"]), ("Springfield, IL", "Shelbyville, IL"))
        legs = self._db().execute("SELECT from_address, to_address FROM ride_legs WHERE ride_id IN (?,?)", (r1["id"], ride["id"])).fetchall()
        self.assertTrue(legs and all(l[0] == "Springfield, IL" and l[1] == "Shelbyville, IL" for l in legs), [tuple(l) for l in legs])
        self.assertEqual(self._db_ride(ride["id"])["status"], "cancelled")
        self.assertEqual(d2.get("/rides/%d" % ride["id"]).json["pickup_address"], "Springfield, IL")

    def test_delete_account_demo_forbidden(self):
        d = Client()
        d.demo_login("rider")
        r = d.delete("/auth/me", {"password": "whatever12"})
        self.assertEqual((r.status, r.detail), (403, "Demo accounts cannot be deleted"))
        self.assertEqual(d.get("/auth/me").status, 200)

    # sqlite helpers (read only)
    def _db(self):
        import sqlite3
        con = sqlite3.connect(os.path.join(data_dir(), "rideshareb.sqlite"), timeout=10)
        con.row_factory = sqlite3.Row
        return con

    def _db_ride(self, rid):
        return dict(self._db().execute("SELECT * FROM rides WHERE id=?", (rid,)).fetchone())

    def _db_user(self, uid):
        return dict(self._db().execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone())


# ======================================================================================================
class TestFares(unittest.TestCase):
    def q(self, **body):
        r = Client().post("/rides/quote", body, token=None)
        self.assertEqual(r.status, 200, (body, r))
        return r.json

    def assertLinesSum(self, q):
        self.assertAlmostEqual(sum(l["amount"] for l in q["lines"]), q["total"], delta=0.011)
        self.assertEqual(q["lines"][-1]["key"], "booking_fee")

    def test_vectors(self):
        vec = [
            (dict(tier="standard", distance_miles=4.5), 14.98, dict(est_minutes=12, distance_charge=6.3, time_charge=3.68)),
            (dict(tier="xl", distance_miles=10), 39.77, dict(est_minutes=27, distance_charge=21.0, time_charge=12.27)),
            (dict(tier="lux", distance_miles=12.5), 75.86, dict(est_minutes=34, distance_charge=42.5, time_charge=23.86)),
            (dict(tier="standard", distance_miles=0.5), 7.0, dict(min_fare_adjustment=0.4)),
            (dict(tier="standard", distance_miles=4.5, stops=2), 17.98, dict(stop_charge=3.0)),
            (dict(kind="freight", distance_miles=20), 69.32, dict(est_minutes=55, distance_charge=40.0, time_charge=21.82, tier="cargo")),
            (dict(kind="delivery", tier="cargo", distance_miles=8, item_size="medium"), 35.23, dict(distance_charge=16.0, time_charge=8.73, size_charge=3.0)),
            (dict(kind="delivery", distance_miles=6, item_size="small", relay=True), 20.31, dict(distance_charge=8.4, time_charge=4.91, relay_charge=2.0)),
            (dict(kind="delivery", distance_miles=3.2, item_size="large", relay=True), 22.10, dict(distance_charge=4.48, time_charge=2.62, size_charge=8.0, relay_charge=2.0)),
            (dict(mode="hourly", tier="standard", duration_hours=2), 92.5, dict(hourly_rate=45.0, time_charge=90.0, hours=2.0)),
            (dict(mode="hourly", tier="xl", duration_hours=3, stops=2), 187.75, dict(hourly_rate=60.75, time_charge=182.25, stop_charge=3.0)),
            (dict(kind="freight", mode="hourly", duration_hours=2.5, stops=1), 172.75, dict(hourly_rate=67.5, time_charge=168.75, stop_charge=1.5)),
            (dict(mode="hourly", tier="lux", duration_hours=1.5), 124.0, dict(hourly_rate=81.0, time_charge=121.5)),
        ]
        for body, total, extra in vec:
            q = self.q(**body)
            self.assertAlmostEqual(q["total"], total, places=2, msg=body)
            for k, v in extra.items():
                self.assertAlmostEqual(q[k], v, places=2, msg=(body, k)) if isinstance(v, float) else self.assertEqual(q[k], v, (body, k))
            self.assertLinesSum(q)

    def test_coordinates_vector(self):
        q = self.q(tier="standard", pickup_lat=37.7955, pickup_lng=-122.3937, dropoff_lat=37.6213, dropoff_lng=-122.3790, distance_miles=1)
        self.assertEqual((q["distance_miles"], q["distance_source"], q["est_minutes"], q["total"]), (15.1, "coordinates", 41, 38.49))
        self.assertAlmostEqual(q["distance_charge"], 21.14, places=2)
        self.assertAlmostEqual(q["time_charge"], 12.35, places=2)
        self.assertEqual(self.q(distance_miles=4.5)["distance_source"], "estimate")

    def test_quote_shape(self):
        q = self.q(distance_miles=4.5)
        self.assertEqual(set(q), {"kind", "mode", "tier", "base", "distance_miles", "distance_source", "distance_charge", "est_minutes", "time_charge",
                                  "stop_charge", "size_charge", "relay_charge", "booking_fee", "min_fare_adjustment", "total", "lines"})
        self.assertEqual([l["key"] for l in q["lines"]], ["base", "distance", "time", "booking_fee"])
        self.assertEqual(q["lines"][1]["label"], "Distance (4.5 mi)")
        h = self.q(mode="hourly", duration_hours=2)
        self.assertEqual([l["key"] for l in h["lines"]], ["hourly", "booking_fee"])
        self.assertEqual(set(h) - {"hourly_rate", "hours"}, {"kind", "mode", "tier", "time_charge", "stop_charge", "size_charge", "relay_charge",
                                                              "booking_fee", "min_fare_adjustment", "total", "lines"})

    def test_validation_matrix_quote_equals_create(self):
        """Quote validates exactly what create validates: a price is never shown for a request that create would reject."""
        far = dict(pickup_lat=37.7, pickup_lng=-122.4, dropoff_lat=-33.8, dropoff_lng=151.2)
        bad = [
            (dict(kind="plane"), 400), (dict(mode="weekly"), 400), (dict(tier="gold"), 400), (dict(item_size="huge"), 400),
            (dict(kind="delivery", mode="hourly", duration_hours=2), 422), (dict(kind="freight", tier="standard"), 422),
            (dict(kind="ride", tier="cargo"), 422), (dict(stops=9), 422), (dict(stops=-1), 422), (dict(kind="delivery", stops=1), 422),
            (dict(mode="hourly", duration_hours=0.5), 422), (dict(mode="hourly", duration_hours=24.5), 422), (dict(mode="hourly", duration_hours=2.25), 422),
            (dict(mode="hourly", duration_hours=None), 422), (dict(distance_miles=0.2), 422), (dict(distance_miles=501), 422),
            (dict(distance_miles=None), 422), (dict(distance_miles="far"), 422), (dict(far, distance_miles=4.5), 422),
        ]
        rider = new_user()
        for over, want in bad:
            body = {"kind": "ride", "mode": "dropoff", "tier": "standard", "distance_miles": 4.5}
            body.update(over)
            body = {k: v for k, v in body.items() if v is not None}
            qr = Client().post("/rides/quote", body, token=None)
            create = {**body, "pickup_address": "A St, SF", "dropoff_address": "B St, SF", "consent": True, "item_desc": "x", "recipient_name": "R"}
            cr = rider.post("/rides", create)
            self.assertEqual(qr.status, want, (over, qr))
            self.assertEqual(cr.status, want, (over, cr))
        self.assertEqual(Client().post("/rides/quote", {"distance_miles": 4.5, "total": 1, "fare_estimate": 1}, token=None).json["total"], 14.98)
        q = Client().post("/rides/quote", {"mode": "hourly", "duration_hours": 2, "hourly_rate": 1}, token=None)
        self.assertEqual(q.json["total"], 92.5, "the client never sends an hourly rate")
        r = Client().post("/rides/quote", far, token=None)
        self.assertEqual((r.status, r.detail, r.json.get("field")), (422, "Trip is too long", "dropoff_address"))

    def test_hourly_billing_by_time_used(self):
        """xl 3 h booked, 0 stops: 80 min used -> 93.63; 5 min -> 63.25; 3 h 10 min -> capped at 184.75 (via the server clock)."""
        for used, final in ((80 * 60, 93.63), (5 * 60, 63.25), (190 * 60, 184.75)):
            rider, driver = new_user(), new_driver(tier="xl")
            ride = book_and_accept(rider, driver, kind="ride", mode="hourly", tier="xl", duration_hours=3)
            self.assertEqual(ride["fare_estimate"], 184.75)
            start_trip(driver, ride["id"])
            with server_config(now_offset=used):
                r = driver.post("/rides/%d/status" % ride["id"], {"status": "completed"})
            self.assertEqual(r.status, 200, r)
            self.assertAlmostEqual(r.json["final_fare"], final, places=2, msg=used)
            rc = rider.get("/rides/%d/receipt" % ride["id"]).json
            self.assertAlmostEqual(rc["fare_total"], final, places=2)
            self.assertAlmostEqual(sum(l["amount"] for l in rc["lines"]), rc["fare_total"], delta=0.011)
            self.assertIn("hourly_actual", [l["key"] for l in rc["lines"]])


# ======================================================================================================
class TestDrivers(unittest.TestCase):
    def test_role_gate(self):
        r = new_user("rider")
        for m, p in (("POST", "/drivers/online"), ("GET", "/drivers/vehicles"), ("POST", "/drivers/vehicles"), ("GET", "/drivers/earnings"),
                     ("GET", "/rides/available")):
            x = r.request(m, p, {"is_online": True} if m == "POST" else None)
            self.assertEqual((x.status, x.detail), (403, "Switch your account to driver mode first"), (m, p))

    def test_online_needs_vehicle_and_heartbeat(self):
        d = new_user("driver")
        r = d.post("/drivers/online", {"is_online": True})
        self.assertEqual((r.status, r.detail), (409, "Add a vehicle first"))
        self.assertEqual(d.post("/drivers/vehicles", {"make": "Honda", "model": "Fit"}).status, 201)
        lat, lng = rand_coords()
        r = d.post("/drivers/online", {"is_online": True, "lat": lat, "lng": lng})
        self.assertEqual(r.json, {"is_online": True, "lat": lat, "lng": lng, "heartbeat_seconds": 60})
        r = d.post("/drivers/online", {"is_online": True})
        self.assertEqual((r.json["lat"], r.json["lng"]), (lat, lng), "heartbeat without coordinates keeps the previous ones")
        self.assertEqual(d.post("/drivers/online", {"is_online": "yes"}).status, 422)
        self.assertEqual(d.post("/drivers/online", {"is_online": True, "lat": 95, "lng": 0}).status, 422)
        r = d.post("/drivers/online", {"is_online": False})
        self.assertEqual(r.json, {"is_online": False, "lat": None, "lng": None, "heartbeat_seconds": 60})

    def test_staleness_after_five_minutes(self):
        rider = new_user()
        d = new_driver()
        ride = book(rider)
        self.assertEqual(d.get("/rides/%d" % ride["id"]).status, 200)
        with server_config(now_offset=310):
            self.assertEqual(d.get("/rides/available").json, [], "a driver without a heartbeat is not live")
            r = d.post("/rides/%d/accept" % ride["id"])
            self.assertEqual((r.status, r.detail), (409, "Go online to accept jobs"))
            self.assertEqual(d.get("/rides/%d" % ride["id"]).status, 404)
        self.assertEqual(d.post("/rides/%d/accept" % ride["id"]).status, 200)

    def test_vehicles_crud(self):
        d = new_user("driver")
        v1 = d.post("/drivers/vehicles", {"make": "Ford", "model": "Transit", "tier": "cargo"})
        self.assertEqual(v1.status, 201)
        self.assertEqual((v1.json["is_default"], v1.json["seats"], v1.json["tier"], v1.json["year"]), (True, 2, "cargo", 2020))
        v2 = d.post("/drivers/vehicles", {"make": "Kia", "model": "Soul", "year": 2021, "color": "Red", "plate": "XYZ789", "seats": 4})
        self.assertEqual((v2.status, v2.json["is_default"], v2.json["tier"]), (201, False, "standard"))
        for body, want in (({"make": "", "model": "x"}, 422), ({"make": "x", "model": "y", "year": 1900}, 422), ({"make": "x", "model": "y", "seats": 16}, 422),
                           ({"make": "x", "model": "y", "tier": "boat"}, 400), ({"make": "x", "model": "y", "plate": "x" * 13}, 422)):
            self.assertEqual(d.post("/drivers/vehicles", body).status, want, body)
        self.assertEqual(len(d.get("/drivers/vehicles").json), 2)
        self.assertEqual(d.delete("/drivers/vehicles/%d" % v1.json["id"]).status, 200)
        left = d.get("/drivers/vehicles").json
        self.assertEqual((len(left), left[0]["is_default"]), (1, True), "removing the default promotes the lowest remaining id")
        self.assertEqual(d.delete("/drivers/vehicles/%d" % v1.json["id"]).status, 404)
        self.assertEqual(new_user("driver").delete("/drivers/vehicles/%d" % v2.json["id"]).status, 404, "not yours")
        for i in range(4):
            self.assertEqual(d.post("/drivers/vehicles", {"make": "M", "model": "N%d" % i}).status, 201)
        r = d.post("/drivers/vehicles", {"make": "M", "model": "one too many"})
        self.assertEqual((r.status, r.detail), (409, "Vehicle limit reached"))

    def test_last_vehicle_removal_goes_offline_and_in_use_blocks(self):
        d = new_driver()
        rider = new_user()
        ride = book_and_accept(rider, d)
        r = d.delete("/drivers/vehicles/%d" % d.vehicle["id"])
        self.assertEqual((r.status, r.detail), (409, "Vehicle is in use by an active job"))
        d.post("/rides/%d/cancel" % ride["id"])
        self.assertEqual(d.delete("/drivers/vehicles/%d" % d.vehicle["id"]).status, 200)
        self.assertFalse(d.get("/auth/me").json["is_online"])

    def test_nearby(self):
        lat, lng = rand_coords()
        near = new_driver(lat=lat + 0.01, lng=lng + 0.01, name="Marta Gonzalez")
        far = new_driver(lat=lat + 0.1, lng=lng + 0.1, tier="cargo", name="Carlo Vanderbilt")
        rider = new_user()
        r = rider.get("/rides/nearby?lat=%s&lng=%s" % (lat, lng))
        self.assertEqual(r.status, 200, r)
        mine = {x["name"]: x for x in r.json}
        self.assertIn("Marta G.", mine)
        d = mine["Marta G."]
        self.assertEqual(d["vehicle"]["plate"], "")
        self.assertEqual(set(d), {"id", "name", "rating", "rating_count", "avatar_color", "lat", "lng", "hourly_rate", "eta_min", "distance_mi", "vehicle", "is_demo"})
        self.assertRegex(d["id"], r"^h[0-9a-f]{20}$", "an opaque handle, never the account id")
        self.assertNotEqual(d["id"], near.user["id"])
        self.assertEqual(round(d["lat"], 2), d["lat"], "positions snap to a grid of about a kilometre")
        self.assertEqual(round(d["lng"], 2), d["lng"])
        self.assertEqual(d["eta_min"], max(2, int(d["distance_mi"] / 0.4 + 0.5)), "half-up rounding like PHP round()")
        self.assertNotIn("Test U.", mine)
        cargo = [x["name"] for x in rider.get("/rides/nearby?lat=%s&lng=%s&tier=cargo" % (lat, lng)).json]
        self.assertIn("Carlo V.", cargo)
        self.assertNotIn("Marta G.", cargo)
        # nearest first; at most 20; simulated demo drivers are anchored around the query point
        dist = [x["distance_mi"] for x in r.json]
        self.assertEqual(dist, sorted(dist))
        self.assertTrue(any(x["is_demo"] for x in r.json))
        self.assertTrue(all(x["distance_mi"] < 10 for x in r.json if x["is_demo"]))
        self.assertEqual(rider.get("/rides/nearby?tier=boat").status, 400)
        self.assertEqual(rider.get("/rides/nearby?lat=abc").status, 422)
        self.assertEqual(rider.get("/rides/nearby?lat=95&lng=0").status, 422)
        # stale drivers are omitted
        with server_config(now_offset=400):
            names = [x["name"] for x in rider.get("/rides/nearby?lat=%s&lng=%s" % (lat, lng)).json]
        self.assertNotIn("Marta G.", names)

    def test_nearby_partition(self):
        a, b = Client(), Client()
        a.demo_login("driver")
        b.demo_login("rider")        # different pair
        a.post("/drivers/online", {"is_online": True, "lat": 11.0, "lng": 22.0})
        names = [x["name"] for x in b.get("/rides/nearby?lat=11.0&lng=22.0").json]
        self.assertNotIn("Demo D.", names, "other demo pairs never see each other")
        real = new_user().get("/rides/nearby?lat=11.0&lng=22.0").json
        self.assertNotIn("Demo D.", [x["name"] for x in real], "real users never see throwaway demo drivers")
        c = Client()
        c.demo_login("rider", pair=a.pair)
        self.assertIn("Demo D.", [x["name"] for x in c.get("/rides/nearby?lat=11.0&lng=22.0").json], "same pair sees each other")


# ======================================================================================================
class TestPaymentMethods(unittest.TestCase):
    ORDER = ["stripe", "cashapp", "venmo", "paypal", "zelle", "cash"]

    def methods(self):
        r = Client().get("/payments/methods", token=None)
        self.assertEqual(r.status, 200)
        self.assertEqual([m["method"] for m in r.json], self.ORDER)
        return {m["method"]: m for m in r.json}

    def test_demo_default(self):
        m = self.methods()
        self.assertEqual([k for k, v in m.items() if v["enabled"]], ["cash"])
        for k, v in m.items():
            self.assertEqual(v["live"], v["enabled"])
            self.assertTrue(v["selectable"])
            self.assertTrue(v["handle_hidden"])
            self.assertEqual(v["note"], "" if k == "cash" else "Demo - simulated")
        self.assertEqual(m["stripe"]["label"], "Credit / Debit Card")

    @NEEDS_CFG
    def test_configured_while_demo_on_stays_simulated(self):
        with server_config(demo=True, handles={"cashapp": "$secretcash", "venmo": "secret-venmo", "paypal": "sp", "zelle": "z@example.com"}, stripe_secret="sk_test_abc"):
            r = Client().get("/payments/methods", token=None)
            self.assertEqual([x["method"] for x in r.json if x["enabled"]], ["cash"])
            self.assertNotIn(b"secret", r.raw.lower().replace(b"handle_hidden", b""))

    @NEEDS_CFG
    def test_real_rails_only_when_demo_off(self):
        with server_config(demo=False):
            m = self.methods()
            self.assertEqual([k for k, v in m.items() if v["enabled"]], ["cash"])
            self.assertEqual([k for k, v in m.items() if v["selectable"]], ["cash"])
            self.assertTrue(all(v["note"] == "" for v in m.values()))
        with server_config(demo=False, handles={"cashapp": "$rbhandle", "venmo": "", "paypal": "bad handle!", "zelle": "pay@example.com"}):
            m = self.methods()
            self.assertEqual([k for k, v in m.items() if v["enabled"]], ["cashapp", "zelle", "cash"])
            self.assertNotIn(b"rbhandle", json.dumps(m).encode())
        with server_config(demo=False, stripe_secret="sk_live_x"):
            self.assertTrue(self.methods()["stripe"]["enabled"])
        with server_config(demo=False, stripe_secret="not-a-key"):
            self.assertFalse(self.methods()["stripe"]["enabled"])


# ======================================================================================================
class TestRideCreate(unittest.TestCase):
    def setUp(self):
        self.rider = new_user(phone="+14155550123")

    def test_create_plain_ride(self):
        r = self.rider.post("/rides", ride_body(notes="Back door please", preferences=["quiet", "no_music"], passengers=2))
        self.assertEqual(r.status, 201, r)
        j = r.json
        self.assertEqual((j["kind"], j["mode"], j["tier"], j["status"], j["milestone"]), ("ride", "dropoff", "standard", "requested", "planned"))
        self.assertEqual((j["fare_estimate"], j["final_fare"], j["tip"], j["distance_source"], j["est_minutes"]), (14.98, 0.0, 0.0, "estimate", 12))
        self.assertEqual((j["passengers"], j["notes"], j["preferences"], j["scheduled_time"], j["scheduled_at"]), (2, "Back door please", ["quiet", "no_music"], "", None))
        self.assertEqual([m["key"] for m in j["milestones"]], ["planned", "authorized", "in_transit", "delivered"])
        self.assertEqual(j["milestones"][3]["label"], "Arrived")
        self.assertRegex(j["share_token"], r"^[0-9a-f]{16}$")
        self.assertIsNone(j["pins"])
        self.assertIsNone(j["driver"])
        self.assertNotIn("rider", j)
        self.assertEqual((j["item_size"], j["leave_with"], j["relay"], j["share_phone"]), ("", "", False, True))
        self.assertTrue(j["expires_at"] and j["expires_at"].endswith("Z"))
        self.assertEqual(j["custody_events"][0]["type"], "created")
        self.assertEqual(self.rider.get("/rides/%d" % j["id"]).json["id"], j["id"])

    def test_required_fields_and_consent(self):
        c = self.rider
        for over, want, field in (({"consent": False}, 422, "consent"), ({"pickup_address": ""}, 422, "pickup_address"),
                                  ({"dropoff_address": ""}, 422, "dropoff_address"), ({"payment_method": "gold"}, 400, None),
                                  ({"passengers": 4}, 422, "passengers"), ({"passengers": 0}, 422, "passengers"),
                                  ({"notes": "x" * 301}, 422, "notes"), ({"pickup_address": "x" * 201}, 422, None),
                                  ({"pickup_lat": 100, "pickup_lng": 0}, 422, None), ({"share_contact_phone": "abc"}, 422, None)):
            r = c.post("/rides", ride_body(**over))
            self.assertEqual(r.status, want, (over, r))
            if field:
                self.assertEqual(r.json.get("field"), field, r)
        body = ride_body()
        del body["consent"]
        self.assertEqual(c.post("/rides", body).status, 422)
        self.assertEqual(c.post("/rides", ride_body(tier="xl", passengers=5)).status, 201)

    def test_hourly_ride(self):
        r = self.rider.post("/rides", ride_body(mode="hourly", dropoff_address="", duration_hours=2.5, stops=[{"address": "A"}, {"address": "B"}]))
        self.assertEqual(r.status, 201, r)
        j = r.json
        self.assertEqual((j["duration_hours"], j["fare_estimate"], j["stops_count"], j["distance_source"]), (2.5, 2.5 * 45 + 3.0 + 2.5, 2, ""))
        self.assertEqual(self.rider.post("/rides", ride_body(mode="hourly", duration_hours=1.2)).status, 422)

    def test_freight_has_no_passengers(self):
        r = self.rider.post("/rides", {"kind": "freight", "pickup_address": "A St", "dropoff_address": "B St", "distance_miles": 20,
                                       "item_desc": "Two sofas", "item_size": "medium", "passengers": 3, "payment_method": "cash"})
        self.assertEqual(r.status, 201, r)
        j = r.json
        self.assertEqual((j["kind"], j["tier"], j["passengers"], j["fare_estimate"], j["item_size"], j["share_phone"]), ("freight", "cargo", 0, 69.32, "medium", True))
        self.assertEqual(self.rider.post("/rides", {"kind": "freight", "tier": "xl", "pickup_address": "A", "dropoff_address": "B", "distance_miles": 3}).status, 422)

    def test_delivery_fields_and_pins(self):
        base = {"kind": "delivery", "pickup_address": "A St, SF", "dropoff_address": "B St, Oakland, CA", "distance_miles": 6,
                "item_desc": "Box of ceramics", "recipient_name": "Sam Lee", "recipient_phone": "+14155550123", "relay": True, "payment_method": "cash"}
        r = self.rider.post("/rides", base)
        self.assertEqual(r.status, 201, r)
        j = r.json
        self.assertEqual((j["fare_estimate"], j["relay"], j["leave_with"], j["item_size"], j["passengers"], j["share_phone"]), (20.31, True, "recipient", "small", 0, False))
        self.assertRegex(j["pins"]["pickup"], r"^\d{4}$")
        self.assertRegex(j["pins"]["delivery"], r"^\d{4}$")
        self.assertNotEqual(j["pins"]["pickup"], j["pins"]["delivery"])
        door = self.rider.post("/rides", {**base, "leave_with": "door", "relay": False}).json
        self.assertIsNone(door["pins"]["delivery"])
        self.assertIsNotNone(door["pins"]["pickup"])
        for over, want in (({"item_desc": ""}, 422), ({"recipient_name": ""}, 422), ({"leave_with": "porch"}, 400), ({"item_size": "xxl"}, 400),
                           ({"mode": "hourly", "duration_hours": 2}, 422), ({"stops": [{"address": "x"}]}, 422), ({"preferences": ["quiet"]}, 422),
                           ({"relay": "yes"}, 422), ({"handoff_instructions": "x" * 201}, 422)):
            self.assertEqual(self.rider.post("/rides", {**base, **over}).status, want, over)
        self.assertEqual(self.rider.post("/rides", {**base, "preferences": ["fragile", "keep_upright"]}).status, 201)

    def test_preferences_catalogue(self):
        c = self.rider
        self.assertEqual(c.post("/rides", ride_body(preferences=["unicorn"])).status, 422)
        self.assertEqual(c.post("/rides", ride_body(preferences=["chat", "quiet"])).status, 422, "exclusive group")
        self.assertEqual(c.post("/rides", ride_body(preferences=["music_ok", "no_music"])).status, 422)
        self.assertEqual(c.post("/rides", ride_body(preferences=["pet", "service_animal", "luggage"])).status, 201)
        self.assertEqual(c.post("/rides", ride_body(preferences="quiet")).status, 422)
        r = c.post("/rides", ride_body(kind="freight", tier="cargo", preferences=["help_load"], consent=False))
        self.assertEqual(r.status, 201, r)
        self.assertEqual(c.post("/rides", ride_body(preferences=["help_load"])).status, 422)

    def test_schedule_window(self):
        c = self.rider
        for when, want in ((iso_in(14 * 60), 422), (iso_in(31 * 86400), 422), ("2026-12-07T09:30:00", 422), ("tomorrow", 422), ("2030-02-30T10:00:00Z", 422),
                           (iso_in(20 * 60), 201), (iso_in(29 * 86400), 201)):
            r = c.post("/rides", ride_body(scheduled_time=when))
            self.assertEqual(r.status, want, (when, r))
            if want == 201:
                self.assertEqual(r.json["scheduled_time"], when, "echoed exactly as sent")
                self.assertTrue(r.json["scheduled_at"].endswith("Z"))
                self.assertFalse(r.json["upcoming"])
        self.assertEqual(c.post("/rides", ride_body(scheduled_time="")).json["scheduled_at"], None)

    def test_open_ride_cap_and_race(self):
        c = new_user()
        for _ in range(5):
            book(c)
        r = c.post("/rides", ride_body())
        self.assertEqual((r.status, r.detail), (409, "You have too many open requests"))
        c2 = new_user()
        with ThreadPoolExecutor(8) as ex:
            res = list(ex.map(lambda _: c2.post("/rides", ride_body()), range(8)))
        self.assertEqual(sorted(x.status for x in res), [201] * 5 + [409] * 3, [x.status for x in res])

    def test_cancel_cooldown(self):
        c = new_user()
        for _ in range(4):
            r = book(c)
            self.assertEqual(c.post("/rides/%d/cancel" % r["id"]).status, 200)
        r = c.post("/rides", ride_body())
        self.assertEqual(r.status, 429, r)
        self.assertTrue(1 <= int(r.headers["retry-after"]) <= 60)

    def test_payment_method_default_and_explicit(self):
        c = new_user()
        self.assertEqual(book(c)["payment_method"], "cash")
        c.put("/auth/me", {"default_payment_method": "venmo"})
        body = ride_body()
        del body["payment_method"]
        self.assertEqual(c.post("/rides", body).json["payment_method"], "venmo", "demo mode: every method is selectable")
        with server_config(demo=False):
            self.assertEqual(c.post("/rides", body).json["payment_method"], "cash", "an unavailable default falls back to cash")
            r = c.post("/rides", ride_body(payment_method="venmo"))
            self.assertEqual((r.status, r.detail), (422, "Payment method not available"))
            self.assertEqual(c.post("/rides", ride_body(payment_method="cash")).status, 201)

    def test_list_filters(self):
        c = new_user()
        a = book(c)
        b = book(c, kind="freight", tier="cargo", consent=False)
        c.post("/rides/%d/cancel" % a["id"])
        ids = [x["id"] for x in c.get("/rides").json]
        self.assertEqual(ids, [b["id"], a["id"]], "newest first")
        self.assertEqual([x["id"] for x in c.get("/rides?status=cancelled").json], [a["id"]])
        self.assertEqual([x["id"] for x in c.get("/rides?kind=freight").json], [b["id"]])
        self.assertEqual(len(c.get("/rides?limit=1").json), 1)
        for q in ("status=bogus", "kind=bogus"):
            self.assertEqual(c.get("/rides?" + q).status, 400)
        self.assertEqual(c.get("/rides?limit=0").status, 422)
        self.assertEqual(c.get("/rides?limit=101").status, 422)
        self.assertEqual(new_user().get("/rides").json, [])


# ======================================================================================================
class TestAcceptAndVisibility(unittest.TestCase):
    def test_accept_gates(self):
        rider = new_user()
        ride = book(rider)
        rid = ride["id"]
        offline = new_user("driver")
        r = offline.post("/rides/%d/accept" % rid)
        self.assertEqual((r.status, r.detail), (409, "Go online to accept jobs"))
        offline.post("/drivers/vehicles", {"make": "A", "model": "B"})
        offline.post("/drivers/online", {"is_online": True})
        offline.post("/drivers/vehicles", {"make": "Van", "model": "Cargo", "tier": "cargo"})
        # rider own ride / not a driver
        self.assertEqual(rider.post("/rides/%d/accept" % rid).status, 403)
        self.assertEqual(new_user().post("/rides/%d/accept" % rid).status, 403)
        # no vehicle at all
        nov = new_user("driver")
        self.assertEqual(nov.post("/rides/%d/accept" % rid).status, 409)
        # tier mismatch
        lux = book(rider, tier="lux")
        std = new_driver()
        r = std.post("/rides/%d/accept" % lux["id"])
        self.assertEqual((r.status, r.detail), (409, "Your vehicle does not match this job"))
        # seats: standard needs seats >= passengers + 1
        small = new_user("driver")
        small.post("/drivers/vehicles", {"make": "Smart", "model": "Two", "seats": 2})
        small.post("/drivers/online", {"is_online": True})
        many = book(rider, passengers=3)
        r = small.post("/rides/%d/accept" % many["id"])
        self.assertEqual((r.status, r.detail), (409, "Your vehicle does not match this job"))
        # a cargo van never serves passengers
        van = new_driver(tier="cargo")
        self.assertEqual(van.post("/rides/%d/accept" % rid).status, 409)
        # unknown / unsuitable vehicle_id
        d = new_driver()
        self.assertEqual(d.post("/rides/%d/accept" % rid, {"vehicle_id": 99999999}).status, 409)
        ok = d.post("/rides/%d/accept" % rid, {"vehicle_id": d.vehicle["id"]})
        self.assertEqual(ok.status, 200, ok)
        j = ok.json
        self.assertEqual((j["status"], j["driver_id"], j["custodian_id"], j["milestone"]), ("accepted", d.user["id"], d.user["id"], "authorized"))
        self.assertEqual(j["driver"]["vehicle"]["plate"], "ABC123", "the accepted driver sees their own vehicle snapshot")
        self.assertEqual([l["status"] for l in j["legs"]], ["active"])
        self.assertEqual(j["rider"]["name"], "Test", "a first name only until the driver has arrived")
        self.assertEqual(j["driver"]["current_lat"], 0.0, "involved view never exposes a position")
        # second accept loses with 409
        r = new_driver().post("/rides/%d/accept" % rid)
        self.assertEqual((r.status, r.detail), (409, "Ride is no longer available"))
        # one live job at a time
        r2 = book(rider)
        r = d.post("/rides/%d/accept" % r2["id"])
        self.assertEqual((r.status, r.detail), (409, "Finish your current job first"))
        # owner view of the accepted ride shows the driver's live position
        o = rider.get("/rides/%d" % rid).json
        self.assertEqual(o["driver"]["name"], "Test User")
        self.assertNotEqual((o["driver"]["current_lat"], o["driver"]["current_lng"]), (0.0, 0.0))

    def test_accept_race_one_winner(self):
        rider = new_user()
        ride = book(rider)
        drivers = [new_driver() for _ in range(4)]
        with ThreadPoolExecutor(4) as ex:
            res = list(ex.map(lambda d: d.post("/rides/%d/accept" % ride["id"]), drivers))
        self.assertEqual(sorted(r.status for r in res), [200, 409, 409, 409], res)
        j = rider.get("/rides/%d" % ride["id"]).json
        self.assertEqual(len(j["legs"]), 1)
        self.assertEqual([e["type"] for e in j["custody_events"]].count("accepted"), 1)

    def test_browse_view_is_coarse(self):
        rider = new_user(phone="+14155550199", name="Dana Kim")
        lat, lng = 37.7955123, -122.3937456
        ride = book(rider, notes="Gate code 1234", pickup_address="500 Mission St, Apt 4, San Francisco, CA", dropoff_address="1 Hacker Way, Menlo Park, CA",
                    pickup_lat=lat, pickup_lng=lng, dropoff_lat=37.4845123, dropoff_lng=-122.1477456, stops=[{"address": "Secret Stop 9, SF", "lat": 37.78, "lng": -122.41}],
                    share_contact_name="Mom", share_contact_phone="+14155550000")
        d = new_driver()
        d2 = new_driver()
        listing = d.get("/rides/available").json
        b = next(x for x in listing if x["id"] == ride["id"])
        self.assertEqual((b["pickup_address"], b["dropoff_address"]), ("San Francisco, CA", "Menlo Park, CA"))
        self.assertEqual((b["pickup_lat"], b["pickup_lng"]), (round(lat, 2), round(lng, 2)))
        self.assertEqual((b["notes"], b["item_desc"], b["recipient_phone"], b["share_contact_phone"], b["consent"]), ("", "", "", "", False))
        self.assertEqual(b["stops"], [])
        self.assertEqual(b["stops_count"], 1)
        self.assertEqual(b["rider"]["name"], "Dana")
        self.assertNotIn("phone", b["rider"])
        for k in ("pins", "share_token"):
            self.assertNotIn(k, b)
        self.assertIsNone(b["driver"])
        self.assertIsNone(b["preferred_driver_id"])
        self.assertIsNone(b["reserved_until"])
        self.assertEqual((b["legs"], b["custody_events"]), ([], []))
        self.assertGreater(b["pickup_distance_mi"], 0)
        self.assertGreaterEqual(b["pickup_eta_min"], 2)
        nopos = new_driver(online=False)
        nopos.post("/drivers/online", {"is_online": True})
        nb = next(x for x in nopos.get("/rides/available").json if x["id"] == ride["id"])
        self.assertIsNone(nb["pickup_distance_mi"], "unknown driver position")
        self.assertIsNone(nb["pickup_eta_min"])
        g = d.get("/rides/%d" % ride["id"])
        self.assertEqual((g.status, g.json["pickup_address"]), (200, "San Francisco, CA"), "GET gives the same browse view")
        self.assertEqual(rider.get("/rides/%d" % ride["id"]).json["pickup_address"], "500 Mission St, Apt 4, San Francisco, CA")
        # after accept: exact pickup and drop-off and contact only for the custodian
        acc = d.post("/rides/%d/accept" % ride["id"]).json
        # on the way: the exact pickup (to get there), the drop-off as an area, no notes, no stops, no phone numbers
        self.assertEqual((acc["pickup_address"], acc["dropoff_address"], acc["notes"]), ("500 Mission St, Apt 4, San Francisco, CA", "Menlo Park, CA", ""))
        self.assertEqual((acc["rider"]["phone"], acc["share_contact_phone"], acc["share_contact_name"], acc["stops"]), ("", "", "", []))
        # once the driver has arrived: everything the trip needs
        arr = d.post("/rides/%d/status" % ride["id"], {"status": "arriving"}).json
        self.assertEqual((arr["pickup_address"], arr["dropoff_address"], arr["notes"]), ("500 Mission St, Apt 4, San Francisco, CA", "1 Hacker Way, Menlo Park, CA", "Gate code 1234"))
        self.assertEqual(arr["rider"]["phone"], "+14155550199")
        self.assertEqual(arr["rider"]["name"], "Dana Kim")
        self.assertEqual(arr["share_contact_phone"], "+14155550000")
        # other drivers can no longer see it
        self.assertEqual(d2.get("/rides/%d" % ride["id"]).status, 404)
        self.assertEqual(new_user().get("/rides/%d" % ride["id"]).status, 404)
        self.assertEqual(new_user().get("/rides/99999999").status, 404)

    def test_share_phone_false_hides_rider_phone(self):
        rider = new_user(phone="+14155550177")
        ride = book(rider, share_phone=False)
        d = new_driver()
        acc = d.post("/rides/%d/accept" % ride["id"]).json
        self.assertEqual(acc["rider"]["phone"], "")
        self.assertEqual(acc["notes"], "")

    def test_contact_data_ends_with_the_job(self):
        rider = new_user(phone="+14155550166")
        ride = book(rider, notes="secret note")
        d = new_driver()
        d.post("/rides/%d/accept" % ride["id"])
        start_trip(d, ride["id"])
        done = finish_trip(d, ride["id"]).json
        self.assertEqual((done["notes"], done["rider"]["phone"]), ("", ""), "contact data is hidden once the job is over")

    def test_browse_requires_live_vehicle_driver_and_hides_own(self):
        rider = new_user("both")
        rider.post("/drivers/vehicles", {"make": "A", "model": "B"})
        rider.post("/drivers/online", {"is_online": True})
        ride = book(rider)
        self.assertNotIn(ride["id"], [x["id"] for x in rider.get("/rides/available").json])
        nov = new_user("driver")
        self.assertEqual(nov.get("/rides/available").json, [])
        off = new_user("driver")
        off.post("/drivers/vehicles", {"make": "A", "model": "B"})
        self.assertEqual(off.get("/rides/available").json, [])
        self.assertEqual(off.get("/rides/%d" % ride["id"]).status, 404)
        d = new_driver()
        self.assertEqual(d.get("/rides/available?kind=bogus").status, 400)
        self.assertEqual(d.get("/rides/available?tier=bogus").status, 400)
        self.assertNotIn(ride["id"], [x["id"] for x in d.get("/rides/available?kind=freight").json])
        self.assertIn(ride["id"], [x["id"] for x in d.get("/rides/available?kind=ride&tier=standard").json])
        self.assertEqual(len(d.get("/rides/available?limit=1").json), 1)

    def test_preferred_driver_window(self):
        rider = new_user()
        pref = new_driver()
        other = new_driver()
        r = rider.post("/rides", ride_body(preferred_driver_id=pref.user["id"]))
        self.assertEqual(r.status, 201, r)
        ride = r.json
        self.assertEqual(ride["preferred_driver_id"], pref.user["id"])
        self.assertTrue(ride["reserved_until"])
        rid = ride["id"]
        self.assertNotIn(rid, [x["id"] for x in other.get("/rides/available").json])
        self.assertEqual(other.get("/rides/%d" % rid).status, 404)
        self.assertEqual(other.post("/rides/%d/accept" % rid).status, 404)
        mine = next(x for x in pref.get("/rides/available").json if x["id"] == rid)
        self.assertTrue(mine["reserved_for_me"])
        self.assertIsNone(mine["preferred_driver_id"])
        with server_config(now_offset=125):
            self.assertIn(rid, [x["id"] for x in other.get("/rides/available").json], "after 120 s every eligible driver sees it")
            self.assertIsNone(rider.get("/rides/%d" % rid).json["reserved_until"])
        # generic 422 for every failure
        for pid in (99999999, rider.user["id"], new_user("rider").user["id"], new_user("driver").user["id"], "x", True, 1.5):
            r = rider.post("/rides", ride_body(preferred_driver_id=pid))
            self.assertEqual((r.status, r.detail), (422, "Driver unavailable"), pid)
        cargo = new_driver(tier="cargo")
        self.assertEqual(rider.post("/rides", ride_body(preferred_driver_id=cargo.user["id"])).detail, "Driver unavailable")
        # quote with preferred driver needs a token and uses the driver's rate
        pref.put("/auth/me", {"hourly_rate": 60})
        body = {"mode": "hourly", "duration_hours": 2, "preferred_driver_id": pref.user["id"]}
        self.assertEqual(Client().post("/rides/quote", body, token=None).status, 401)
        q = rider.post("/rides/quote", body)
        self.assertEqual((q.status, q.json["hourly_rate"], q.json["total"]), (200, 60.0, 122.5))
        self.assertEqual(rider.post("/rides/quote", {**body, "preferred_driver_id": 99999999}).detail, "Driver unavailable")
        hr = rider.post("/rides", ride_body(mode="hourly", duration_hours=2, preferred_driver_id=pref.user["id"])).json
        self.assertEqual(hr["fare_estimate"], 122.5)
        pref.post("/drivers/online", {"is_online": False})
        self.assertEqual(rider.post("/rides", ride_body(preferred_driver_id=pref.user["id"])).detail, "Driver unavailable")

    def test_vehicle_snapshot_survives_default_change(self):
        rider = new_user()
        d = new_driver()
        ride = book_and_accept(rider, d)
        v2 = d.post("/drivers/vehicles", {"make": "Tesla", "model": "3"}).json
        self.assertEqual(d.delete("/drivers/vehicles/%d" % d.vehicle["id"]).status, 409)
        j = rider.get("/rides/%d" % ride["id"]).json
        self.assertEqual(j["driver"]["vehicle"]["id"], d.vehicle["id"])
        self.assertEqual(j["legs"][0]["vehicle"]["model"], "Camry")
        self.assertEqual(v2["is_default"], False)

    def test_driving_lists_and_scopes(self):
        rider = new_user()
        d = new_driver()
        ride = book_and_accept(rider, d)
        live = d.get("/rides/driving?scope=live").json
        self.assertEqual([x["id"] for x in live], [ride["id"]])
        self.assertEqual(d.get("/rides/driving?scope=upcoming").json, [])
        self.assertEqual(d.get("/rides/driving?scope=past").json, [])
        self.assertEqual(d.get("/rides/driving?scope=nope").status, 400)
        d.post("/rides/%d/cancel" % ride["id"])
        self.assertEqual(d.get("/rides/driving").json, [], "a re-queued job leaves the driver's list")
        up = book(rider, scheduled_time=iso_in(5 * 3600))
        d.post("/rides/%d/accept" % up["id"])
        self.assertEqual([x["id"] for x in d.get("/rides/driving?scope=upcoming").json], [up["id"]])
        self.assertTrue(d.get("/rides/driving?scope=upcoming").json[0]["upcoming"])
        self.assertEqual(d.get("/rides/driving?scope=live").json, [])


# ======================================================================================================
class TestStateMachine(unittest.TestCase):
    def setUp(self):
        self.rider = new_user()
        self.driver = new_driver()

    def st(self, who, rid, status):
        return who.post("/rides/%d/status" % rid, {"status": status})

    def test_full_lifecycle_and_events(self):
        ride = book_and_accept(self.rider, self.driver)
        rid = ride["id"]
        self.assertEqual(self.st(self.driver, rid, "arriving").json["milestone"], "authorized")
        s = self.st(self.driver, rid, "in_progress")
        self.assertEqual((s.json["status"], s.json["milestone"]), ("in_progress", "in_transit"))
        self.assertTrue(s.json["started_at"])
        early = self.st(self.driver, rid, "completed")
        self.assertEqual((early.status, early.detail), (409, "The trip has only just started"))
        done = finish_trip(self.driver, rid).json
        self.assertEqual((done["status"], done["milestone"], done["final_fare"], done["payment_status"], done["payment_reference"]),
                         ("completed", "delivered", 14.98, "paid", "cash"))
        self.assertTrue(all(m["done"] for m in done["milestones"]))
        self.assertEqual([l["status"] for l in done["legs"]], ["completed"])
        types = [e["type"] for e in done["custody_events"]]
        self.assertEqual(types, ["created", "accepted", "arriving", "started", "completed"])
        self.assertEqual(self.rider.get("/rides/%d" % rid).json["driver"]["current_lat"], 0.0, "no position for finished rides")
        again = self.st(self.driver, rid, "completed")
        self.assertEqual(again.status, 409)

    def test_illegal_edges(self):
        ride = book_and_accept(self.rider, self.driver)
        rid = ride["id"]
        d = self.driver
        for to in ("accepted", "in_progress", "completed"):
            r = self.st(d, rid, to)
            self.assertEqual(r.status, 409, to)
            self.assertIn("Invalid status transition: accepted -> " + to, r.detail)
        self.assertEqual(self.st(d, rid, "teleport").status, 400)
        self.assertEqual(d.post("/rides/%d/status" % rid, {}).status, 400)
        r = self.st(self.rider, rid, "arriving")
        self.assertEqual((r.status, r.detail), (403, "Riders can only cancel"))
        self.assertEqual(self.st(new_user(), rid, "arriving").status, 404)
        self.assertEqual(self.st(new_driver(), rid, "arriving").status, 404)
        self.st(d, rid, "arriving")
        self.assertEqual(self.st(d, rid, "completed").status, 409)
        self.assertEqual(self.st(d, rid, "accepted").status, 409)
        self.st(d, rid, "in_progress")
        finish_trip(d, rid)
        for to in ("arriving", "in_progress", "completed", "accepted"):
            self.assertEqual(self.st(d, rid, to).status, 409, to)
        self.assertEqual(self.rider.post("/rides/%d/cancel" % rid).status, 409)
        self.assertEqual(self.rider.post("/rides/%d/cancel" % rid).detail, "Ride already finished")
        self.assertEqual(self.st(self.rider, rid, "cancelled").status, 409)

    def test_rider_cancel_rules(self):
        rider, d = self.rider, self.driver
        r1 = book(rider)
        c = rider.post("/rides/%d/cancel" % r1["id"], {"reason": "changed my mind"})
        self.assertEqual((c.status, c.json["status"], c.json["final_fare"], c.json["milestone"]), (200, "cancelled", 0.0, "cancelled"))
        self.assertEqual(c.json["custody_events"][-1]["type"], "cancelled")
        self.assertEqual(c.json["custody_events"][-1]["note"], "changed my mind")
        r2 = book_and_accept(rider, d)
        self.assertEqual(rider.post("/rides/%d/cancel" % r2["id"]).json["status"], "cancelled", "accepted: cancelled, not re-queued")
        self.assertEqual(d.get("/rides/%d" % r2["id"]).json["legs"][0]["status"], "cancelled")
        r3 = book_and_accept(rider, d)
        start_trip(d, r3["id"])
        x = rider.post("/rides/%d/cancel" % r3["id"])
        self.assertEqual((x.status, x.detail), (409, "Trip in progress. Report a problem if your driver is not responding."))
        self.assertEqual(self.st(rider, r3["id"], "cancelled").status, 409)
        # stale: no driver activity for 60 min and no heartbeat for 15 min
        with server_config(now_offset=3700):
            y = rider.post("/rides/%d/cancel" % r3["id"])
        self.assertEqual((y.status, y.json["status"]), (200, "cancelled"), y)
        # a cancelled ride is never charged
        self.assertEqual(rider.post("/rides/%d/pay" % r3["id"]).status, 409)
        self.assertEqual(rider.get("/rides/%d/receipt" % r3["id"]).json["total"], 0.0)

    def test_flagged_in_progress_can_be_cancelled_by_rider(self):
        # an exception logged by the custodian unlocks rider cancel; here via the DB because the exception endpoint belongs to part 2
        import sqlite3
        ride = book_and_accept(self.rider, self.driver)
        start_trip(self.driver, ride["id"])
        con = sqlite3.connect(os.path.join(data_dir(), "rideshareb.sqlite"), timeout=10)
        con.execute("INSERT INTO custody_events(ride_id,ts,type,actor_id,actor_name,actor_role,note,verified) VALUES(?,?,?,?,?,?,?,0)",
                    (ride["id"], int(time.time()), "exception", self.driver.user["id"], "D", "driver", "flat tyre"))
        con.commit()
        con.close()
        self.assertEqual(self.rider.post("/rides/%d/cancel" % ride["id"]).json["status"], "cancelled")

    def test_driver_cancel_requeues(self):
        rider, d = self.rider, self.driver
        ride = book_and_accept(rider, d)
        rid = ride["id"]
        r = d.post("/rides/%d/cancel" % rid, {"reason": "car trouble"})
        self.assertEqual((r.status, r.json), (200, {"ok": True, "requeued": True, "ride_id": rid}))
        j = rider.get("/rides/%d" % rid).json
        self.assertEqual((j["status"], j["driver_id"], j["milestone"], j["legs"], j["driver"], j["accepted_at"]), ("requested", None, "planned", [], None, None))
        self.assertIn("driver_cancelled", [e["type"] for e in j["custody_events"]])
        a = d.post("/rides/%d/accept" % rid)
        self.assertEqual((a.status, a.detail), (409, "You cancelled this ride earlier"))
        other = new_driver()
        self.assertEqual(other.post("/rides/%d/accept" % rid).status, 200)
        # in_progress: a driver cancel is terminal
        r2 = book_and_accept(rider, d)
        start_trip(d, r2["id"])
        c = d.post("/rides/%d/status" % r2["id"], {"status": "cancelled"})
        self.assertEqual((c.status, c.json["status"], c.json["final_fare"]), (200, "cancelled", 0.0))

    def test_status_cancelled_for_driver_requeues(self):
        ride = book_and_accept(self.rider, self.driver)
        r = self.st(self.driver, ride["id"], "cancelled")
        self.assertEqual((r.status, r.json["requeued"]), (200, True))

    def test_driver_cancel_quota(self):
        d = self.driver
        for i in range(3):
            rd = book_and_accept(new_user(), d)
            self.assertEqual(d.post("/rides/%d/cancel" % rd["id"]).json["requeued"], True)
        rd = book(new_user())
        r = d.post("/rides/%d/accept" % rd["id"])
        self.assertEqual(r.status, 429, r)
        self.assertGreater(int(r.headers["retry-after"]), 0)

    def test_cancel_vs_complete_race(self):
        for _ in range(3):
            rider, d = new_user(), new_driver()
            ride = book_and_accept(rider, d)
            start_trip(d, ride["id"])
            with server_config(now_offset=45):
                with ThreadPoolExecutor(2) as ex:
                    f1 = ex.submit(lambda: d.post("/rides/%d/status" % ride["id"], {"status": "completed"}))
                    f2 = ex.submit(lambda: d.post("/rides/%d/status" % ride["id"], {"status": "cancelled"}))
                    a, b = f1.result(), f2.result()
            codes = sorted([a.status, b.status])
            self.assertEqual(codes, [200, 409], (a, b))
            ev = [e["type"] for e in rider.get("/rides/%d" % ride["id"]).json["custody_events"]]
            self.assertEqual(sum(t in ("completed", "cancelled") for t in ev), 1, ev)

    def test_scheduled_gates_and_demo_advance_lifts_them(self):
        ride = book_and_accept(self.rider, self.driver, scheduled_time=iso_in(2 * 3600))
        rid = ride["id"]
        self.assertTrue(ride["upcoming"], "2 h away is more than 60 minutes: an upcoming job")
        j = self.rider.get("/rides/%d" % rid).json
        self.assertTrue(j["upcoming"])
        r = self.st(self.driver, rid, "arriving")
        self.assertEqual((r.status, r.detail), (409, "Too early for this scheduled trip"))
        with server_config(now_offset=2 * 3600 - 50 * 60):     # 50 min before the start
            self.assertEqual(self.st(self.driver, rid, "arriving").status, 200)
            r = self.st(self.driver, rid, "in_progress")
            self.assertEqual((r.status, r.detail), (409, "Too early for this scheduled trip"))
        with server_config(now_offset=2 * 3600 - 10 * 60):     # 10 min before the start
            self.assertEqual(self.st(self.driver, rid, "in_progress").status, 200)
        # demo/advance lifts the gates of an accepted ride
        rider2, d2 = new_user(), new_driver()
        r2 = book_and_accept(rider2, d2, scheduled_time=iso_in(3 * 3600))
        self.assertEqual(self.st(d2, r2["id"], "arriving").status, 409)
        adv = rider2.post("/rides/%d/demo/advance" % r2["id"])
        self.assertEqual(adv.status, 200, adv)
        self.assertEqual(self.st(d2, r2["id"], "arriving").status, 200)
        self.assertEqual(self.st(d2, r2["id"], "in_progress").status, 200)
        self.assertEqual(rider2.post("/rides/%d/demo/advance" % r2["id"]).status, 409, "an in-progress trip has nothing to fast-forward")
        finish_trip(d2, r2["id"])
        self.assertEqual(rider2.post("/rides/%d/demo/advance" % r2["id"]).detail, "Nothing to fast-forward")

    def test_upcoming_jobs_do_not_block_and_role_switch_releases_them(self):
        d = new_driver()
        d.put("/auth/me", {"role": "both"})
        rider = new_user()
        up = book_and_accept(rider, d, scheduled_time=iso_in(5 * 3600))
        live = book_and_accept(new_user(), d)           # a live job is allowed while an upcoming one exists
        r = d.put("/auth/me", {"role": "rider"})
        self.assertEqual((r.status, r.detail), (409, "Finish your current job first"))
        d.post("/rides/%d/cancel" % live["id"])
        self.assertEqual(d.put("/auth/me", {"role": "rider"}).json["role"], "rider")
        j = rider.get("/rides/%d" % up["id"]).json
        self.assertEqual((j["status"], j["driver_id"]), ("requested", None), "upcoming job released back to the queue")
        self.assertFalse(d.get("/auth/me").json["is_online"])


# ======================================================================================================
class TestHourlyAndStops(unittest.TestCase):
    def test_extend_stops_report_end(self):
        rider, d = new_user(), new_driver()
        ride = book_and_accept(rider, d, mode="hourly", dropoff_address="", duration_hours=2, tier="standard")
        rid = ride["id"]
        self.assertEqual(ride["fare_estimate"], 92.5)
        e = rider.post("/rides/%d/extend" % rid, {"hours": 1})
        self.assertEqual((e.status, e.json["duration_hours"], e.json["fare_estimate"]), (200, 3.0, 137.5))
        for bad in ({"hours": 0.25}, {"hours": 13}, {"hours": 22}, {"hours": 1.3}, {}):
            self.assertEqual(rider.post("/rides/%d/extend" % rid, bad).status, 422, bad)
        self.assertEqual(d.post("/rides/%d/extend" % rid, {"hours": 1}).status, 403)
        s = rider.post("/rides/%d/stops" % rid, {"address": "9 Stop St, Oakland, CA"})
        self.assertEqual((s.status, s.json["stops_count"], s.json["fare_estimate"]), (200, 1, 139.0))
        self.assertEqual(s.json["stops"][0]["address"], "9 Stop St, Oakland, CA")
        for i in range(7):
            last = rider.post("/rides/%d/stops" % rid, {"address": "Stop %d" % i})
        self.assertEqual(last.json["stops_count"], 8)
        r = rider.post("/rides/%d/stops" % rid, {"address": "One too many"})
        self.assertEqual((r.status, r.detail), (409, "Stop limit reached"))
        self.assertEqual(rider.post("/rides/%d/stops" % rid, {"address": ""}).status, 422)
        # stops/next and end
        self.assertEqual(d.post("/rides/%d/stops/next" % rid).status, 409)       # not in progress yet
        start_trip(d, rid)
        n = d.post("/rides/%d/stops/next" % rid)
        self.assertEqual((n.status, n.json["stops_done"]), (200, 1))
        self.assertIn("stop_reached", [x["type"] for x in n.json["custody_events"]])
        self.assertEqual(rider.post("/rides/%d/stops/next" % rid).status, 403)
        self.assertEqual(rider.post("/rides/%d/report" % rid, {"reason": "bogus"}).status, 400)
        end = rider.post("/rides/%d/report" % rid, {"reason": "ended", "note": "done early"})
        self.assertEqual(end.status, 200, end)
        self.assertTrue(end.json["end_requested_at"])
        first = end.json["end_requested_at"]
        self.assertEqual(rider.post("/rides/%d/report" % rid, {"reason": "ended"}).json["end_requested_at"], first, "second call is a no-op")
        self.assertEqual(d.post("/rides/%d/report" % rid, {"reason": "problem"}).status, 403)
        # driver stays silent: after 30 min the server completes it as of the end request, billed by time used
        with server_config(now_offset=1900):
            j = rider.get("/rides/%d" % rid).json
        self.assertEqual(j["status"], "completed")
        self.assertEqual(j["final_fare"], 45.0 + 8 * 1.5 + 2.5, "billed by time used: the 1 h minimum plus 8 stops and the booking fee")
        self.assertLessEqual(j["final_fare"], j["fare_estimate"])
        self.assertEqual(j["custody_events"][-1]["actor_role"], "system")
        self.assertEqual(j["payment_status"], "paid")

    def test_report_rules(self):
        rider, d = new_user(), new_driver()
        ride = book(rider)
        rid = ride["id"]
        self.assertEqual(rider.post("/rides/%d/report" % rid, {"reason": "problem"}).status, 409, "nothing to report while requested")
        d.post("/rides/%d/accept" % rid)
        self.assertEqual(rider.post("/rides/%d/report" % rid, {"reason": "ended"}).status, 409, "not an hourly hire")
        self.assertEqual(rider.post("/rides/%d/report" % rid, {"reason": "not_completed"}).status, 409)
        p = rider.post("/rides/%d/report" % rid, {"reason": "problem", "note": "Driver is going the wrong way"})
        self.assertEqual(p.status, 200)
        self.assertEqual(p.json["flag"], "Driver is going the wrong way")
        self.assertEqual(p.json["custody_events"][-1]["type"], "reported")
        start_trip(d, rid)
        nc = rider.post("/rides/%d/report" % rid, {"reason": "not_completed"})
        self.assertEqual((nc.status, nc.json["flag"], nc.json["status"]), (200, "Rider reports the trip was not completed", "in_progress"))
        for _ in range(5):
            r = rider.post("/rides/%d/report" % rid, {"reason": "problem"})
        self.assertEqual(r.status, 409, "at most 5 reports")


# ======================================================================================================
class TestRatingsReceipt(unittest.TestCase):
    def test_rate_tip_receipt(self):
        rider = new_user()
        d = new_driver(name="Marcus Lee")
        ride = book_and_accept(rider, d, payment_method="venmo")
        rid = ride["id"]
        self.assertEqual(rider.post("/rides/%d/rate" % rid, {"stars": 5}).status, 409, "only completed rides can be rated")
        start_trip(d, rid)
        finish_trip(d, rid)
        for body in ({}, {"stars": 0}, {"stars": 6}, {"stars": 4.5}, {"stars": 5, "tip": -1}, {"stars": 5, "tip": 101}, {"stars": 5, "comment": "x" * 201}):
            self.assertEqual(rider.post("/rides/%d/rate" % rid, body).status, 422, body)
        r = rider.post("/rides/%d/rate" % rid, {"stars": 4, "tip": 2.5, "comment": "Nice ride"})
        self.assertEqual(r.status, 200, r)
        self.assertEqual((r.json["tip"], r.json["tip_charged"], r.json["stars"], r.json["ratee"]["id"], r.json["ratee"]["rating"], r.json["ratee"]["rating_count"]),
                         (2.5, True, 4, d.user["id"], 4.0, 1))
        again = rider.post("/rides/%d/rate" % rid, {"stars": 5})
        self.assertEqual((again.status, again.detail), (409, "You already rated this ride"))
        j = rider.get("/rides/%d" % rid).json
        self.assertEqual((j["tip"], j["my_rating"]["stars"], j["my_rating"]["tip"]), (2.5, 4, 2.5))
        # driver rates the rider; drivers cannot tip; strangers get 404
        self.assertEqual(d.post("/rides/%d/rate" % rid, {"stars": 5, "tip": 1}).detail, "Only riders can tip")
        dr = d.post("/rides/%d/rate" % rid, {"stars": 3, "comment": "Slow to arrive"})
        self.assertEqual((dr.status, dr.json["ratee"]["id"], dr.json["tip_charged"]), (200, rider.user["id"], False))
        self.assertEqual(new_user().post("/rides/%d/rate" % rid, {"stars": 5}).status, 404)
        self.assertEqual(rider.get("/auth/me").json["rating"], 3.0)
        # receipt: tip rolled into the amount
        rc = rider.get("/rides/%d/receipt" % rid).json
        self.assertEqual((rc["receipt_no"], rc["final"], rc["fare_total"], rc["tip"], rc["total"], rc["payment_label"], rc["leg_count"], rc["driver_name"]),
                         ("RB-%06d" % rid, True, 14.98, 2.5, 17.48, "Venmo", 1, "Marcus Lee"))
        self.assertAlmostEqual(sum(l["amount"] for l in rc["lines"]), rc["fare_total"], delta=0.011)
        self.assertEqual(d.get("/rides/%d/receipt" % rid).status, 200)
        self.assertEqual(new_user().get("/rides/%d/receipt" % rid).status, 404)
        # a tip after the payment exists is recorded, not charged
        pay = rider.post("/rides/%d/pay" % rid).json
        self.assertEqual(pay["amount"], 17.48)

    def test_tip_after_payment_not_charged_and_race(self):
        rider, d = new_user(), new_driver()
        ride = book_and_accept(rider, d, payment_method="venmo")
        start_trip(d, ride["id"])
        finish_trip(d, ride["id"])
        pay = rider.post("/rides/%d/pay" % ride["id"])
        self.assertEqual((pay.status, pay.json["amount"]), (200, 14.98))
        r = rider.post("/rides/%d/rate" % ride["id"], {"stars": 5, "tip": 5})
        self.assertEqual((r.json["tip_charged"], r.json["tip"]), (False, 5.0))
        self.assertEqual(rider.get("/rides/%d" % ride["id"]).json["tip"], 0.0)
        self.assertEqual(rider.post("/rides/%d/pay" % ride["id"]).json["amount"], 14.98, "the amount never changes after payment")
        e = d.get("/drivers/earnings").json
        self.assertEqual((e["tips"], e["unsettled_tips"], e["gross"], e["paid_trips"]), (0.0, 5.0, 14.98, 1))
        # double rating race
        r2, d2 = new_user(), new_driver()
        ride2 = book_and_accept(r2, d2)
        start_trip(d2, ride2["id"])
        finish_trip(d2, ride2["id"])
        with ThreadPoolExecutor(3) as ex:
            res = list(ex.map(lambda _: r2.post("/rides/%d/rate" % ride2["id"], {"stars": 5}), range(3)))
        self.assertEqual(sorted(x.status for x in res), [200, 409, 409])

    def test_receipt_before_completion_is_not_final(self):
        rider = new_user()
        ride = book(rider)
        rc = rider.get("/rides/%d/receipt" % ride["id"]).json
        self.assertEqual((rc["final"], rc["fare_total"], rc["status"], rc["completed_at"]), (False, 14.98, "requested", None))


# ======================================================================================================
class FakeStripe:
    """A minimal Stripe Checkout look-alike on an ephemeral localhost port (in-process thread; nothing is spawned)."""

    def __init__(self):
        self.sessions = {}
        self.requests = []
        self.fail = False
        outer = self

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _send(self, code, obj):
                b = json.dumps(obj).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(b)))
                self.end_headers()
                self.wfile.write(b)

            def do_POST(self):
                n = int(self.headers.get("Content-Length", 0))
                body = self.rfile.read(n).decode()
                outer.requests.append(("POST", self.path, dict(self.headers), body))
                if outer.fail:
                    return self._send(500, {"error": {"message": "boom"}})
                if self.path == "/v1/checkout/sessions":
                    f = {k: v[0] for k, v in urllib.parse.parse_qs(body, keep_blank_values=True).items()}
                    sid = "cs_test_%d" % (len(outer.sessions) + 1)
                    outer.sessions[sid] = {"id": sid, "url": "https://checkout.stripe.test/c/pay/" + sid, "payment_status": "unpaid",
                                           "client_reference_id": f.get("client_reference_id"), "currency": f.get("line_items[0][price_data][currency]"),
                                           "amount_total": int(f.get("line_items[0][price_data][unit_amount]", 0)), "status": "open"}
                    return self._send(200, outer.sessions[sid])
                if self.path.endswith("/expire"):
                    sid = self.path.split("/")[-2]
                    if sid in outer.sessions:
                        outer.sessions[sid]["status"] = "expired"
                    return self._send(200, {"id": sid})
                self._send(404, {})

            def do_GET(self):
                outer.requests.append(("GET", self.path, dict(self.headers), ""))
                sid = self.path.rsplit("/", 1)[-1]
                if outer.fail or sid not in outer.sessions:
                    return self._send(404 if not outer.fail else 500, {"error": {}})
                self._send(200, outer.sessions[sid])

        self.srv = socketserver.ThreadingTCPServer(("127.0.0.1", 0), H)
        self.srv.daemon_threads = True
        self.port = self.srv.server_address[1]
        self.thread = threading.Thread(target=self.srv.serve_forever, daemon=True)
        self.thread.start()

    @property
    def base(self):
        return "http://127.0.0.1:%d" % self.port

    def close(self):
        self.srv.shutdown()
        self.srv.server_close()


class TestPaymentFlow(unittest.TestCase):
    def test_demo_is_simulated_and_idempotent(self):
        rider, d = new_user(), new_driver()
        ride = book_and_accept(rider, d, payment_method="venmo")
        self.assertEqual(rider.post("/rides/%d/pay" % ride["id"]).status, 409, "payment only after completion")
        start_trip(d, ride["id"])
        finish_trip(d, ride["id"])
        done = rider.get("/rides/%d" % ride["id"]).json
        self.assertEqual((done["payment_status"], done["payment_reference"]), ("pending", ""))
        with server_config(handles={"cashapp": "$realhandle", "venmo": "real-venmo", "paypal": "rp", "zelle": "z@example.com"}):
            r = rider.post("/rides/%d/pay" % ride["id"])
        self.assertEqual(r.status, 200, r)
        self.assertEqual((r.json["payment_status"], r.json["demo"], r.json["handle"], r.json["deeplink"], r.json["instructions"], r.json["amount"], r.json["method"]),
                         ("paid", True, "", "", "Demo - no money moves", 14.98, "venmo"))
        self.assertNotIn(b"realhandle", r.raw)
        self.assertNotIn(b"real-venmo", r.raw)
        again = rider.post("/rides/%d/pay" % ride["id"])
        self.assertEqual((again.status, again.json["payment_status"], again.json["already_paid"]), (200, "paid", True))
        h = rider.get("/payments/history").json
        mine = [p for p in h if p["ride_id"] == ride["id"]]
        self.assertEqual(len(mine), 1)
        self.assertEqual(set(mine[0]), {"id", "ride_id", "amount", "method", "status", "reference", "created_at"})
        self.assertEqual((mine[0]["status"], mine[0]["reference"], mine[0]["method"]), ("paid", "demo", "venmo"))
        c = rider.post("/rides/%d/pay/confirm" % ride["id"])
        self.assertEqual((c.status, c.json["payment_status"]), (200, "paid"))
        j = rider.get("/rides/%d" % ride["id"]).json
        self.assertEqual((j["payment_status"], j["payment_reference"]), ("paid", "demo"))
        self.assertEqual(rider.get("/rides/%d/receipt" % ride["id"]).json["demo"], True)
        # only the rider pays; drivers get 403, strangers 404
        self.assertEqual(d.post("/rides/%d/pay" % ride["id"]).status, 403)
        self.assertEqual(new_user().post("/rides/%d/pay" % ride["id"]).status, 404)
        self.assertEqual(new_user().get("/payments/history").json, [])

    def test_cash_is_paid_at_completion(self):
        rider, d, rid = completed_ride()
        self.assertEqual(rider.get("/rides/%d" % rid).json["payment_status"], "paid")
        r = rider.post("/rides/%d/pay" % rid)
        self.assertEqual((r.json["payment_status"], r.json["already_paid"], r.json["instructions"], r.json["method"]), ("paid", True, "Pay your driver in cash.", "cash"))
        self.assertEqual(rider.post("/rides/%d/pay" % rid, {"method": "bogus"}).status, 400)

    def test_double_pay_race_creates_one_payment(self):
        rider, d = new_user(), new_driver()
        ride = book_and_accept(rider, d, payment_method="paypal")
        start_trip(d, ride["id"])
        finish_trip(d, ride["id"])
        with ThreadPoolExecutor(4) as ex:
            res = list(ex.map(lambda _: rider.post("/rides/%d/pay" % ride["id"]), range(4)))
        self.assertTrue(all(x.status == 200 for x in res), res)
        self.assertEqual(len([p for p in rider.get("/payments/history").json if p["ride_id"] == ride["id"] and p["status"] in ("paid", "pending")]), 1)

    def test_handles_with_demo_off(self):
        handles = {"cashapp": "$rb-cash", "venmo": "rb-venmo", "paypal": "rb-paypal", "zelle": "pay@example.com"}
        with server_config(demo=False, handles=handles):
            rider, d = new_user(), new_driver()
            ride = book_and_accept(rider, d, payment_method="cashapp")
            start_trip(d, ride["id"])
            finish_trip(d, ride["id"])
            r = rider.post("/rides/%d/pay" % ride["id"]).json
            self.assertEqual((r["payment_status"], r["demo"], r["handle"], r["confirm_required"], r["amount"]), ("pending", False, "$rb-cash", True, 14.98))
            self.assertEqual(r["deeplink"], "https://cash.app/$rb-cash/14.98")
            self.assertIn("I paid", r["instructions"])
            self.assertEqual(rider.post("/rides/%d/pay" % ride["id"]).json["payment_status"], "pending", "same pending payment returned")
            # switch the method: the pending payment is replaced
            v = rider.post("/rides/%d/pay" % ride["id"], {"method": "venmo"}).json
            self.assertEqual(v["deeplink"], "https://venmo.com/rb-venmo?txn=pay&amount=14.98&note=RideshareB%%20%%23%d" % ride["id"])
            z = rider.post("/rides/%d/pay" % ride["id"], {"method": "zelle"}).json
            self.assertEqual((z["handle"], z["deeplink"]), ("pay@example.com", ""))
            p = rider.post("/rides/%d/pay" % ride["id"], {"method": "paypal"}).json
            self.assertEqual(p["deeplink"], "https://paypal.me/rb-paypal/14.98")
            hist = [(x["method"], x["status"]) for x in rider.get("/payments/history").json if x["ride_id"] == ride["id"]]
            self.assertEqual(sorted(hist), sorted([("cashapp", "failed"), ("venmo", "failed"), ("zelle", "failed"), ("paypal", "pending")]))
            self.assertEqual(rider.post("/rides/%d/pay" % ride["id"], {"method": "stripe"}).status, 422)
            c = rider.post("/rides/%d/pay/confirm" % ride["id"])
            self.assertEqual((c.status, c.json["payment_status"], c.json["method"], c.json["reported"]), (200, "pending", "paypal", True),
                             "the rider's 'I paid' is only a report: the money cannot be verified")
            j = rider.get("/rides/%d" % ride["id"]).json
            self.assertEqual((j["payment_status"], j["payment_reference"], j["payment_method"]), ("pending", "reported", "paypal"))
            self.assertEqual(d.get("/drivers/earnings").json["paid_trips"], 0, "an unverified report is not earnings")
            self.assertEqual(rider.post("/rides/%d/pay/received" % ride["id"]).status, 404, "only a driver of the trip can confirm receipt")
            rec = d.post("/rides/%d/pay/received" % ride["id"])
            self.assertEqual((rec.status, rec.json["payment_status"]), (200, "paid"))
            j = rider.get("/rides/%d" % ride["id"]).json
            self.assertEqual((j["payment_status"], j["payment_reference"]), ("paid", "driver-confirmed"))
            self.assertEqual(d.get("/drivers/earnings").json["paid_trips"], 1)
            self.assertEqual(rider.post("/rides/%d/pay/confirm" % ride["id"]).status, 200)
            self.assertEqual(rider.post("/rides/%d/pay" % ride["id"], {"method": "cash"}).json["payment_status"], "paid", "already paid: nothing changes")
            # confirm without starting
            ride2 = book_and_accept(rider, d, payment_method="venmo")
            start_trip(d, ride2["id"])
            finish_trip(d, ride2["id"])
            nc = rider.post("/rides/%d/pay/confirm" % ride2["id"])
            self.assertEqual((nc.status, nc.detail), (409, "Start payment first"))

    def test_method_unavailable_after_config_change_can_switch_to_cash(self):
        rider, d = new_user(), new_driver()
        ride = book_and_accept(rider, d, payment_method="venmo")           # demo: selectable
        start_trip(d, ride["id"])
        finish_trip(d, ride["id"])
        with server_config(demo=False):
            r = rider.post("/rides/%d/pay" % ride["id"])
            self.assertEqual((r.status, r.detail), (409, "This payment method is not available"))
            c = rider.post("/rides/%d/pay" % ride["id"], {"method": "cash"})
            self.assertEqual((c.status, c.json["payment_status"]), (200, "paid"))
            self.assertEqual(rider.get("/rides/%d" % ride["id"]).json["payment_reference"], "cash")

    def test_stripe_checkout_against_fake_server(self):
        fake = FakeStripe()
        try:
            cfg = dict(demo=False, stripe_secret="sk_test_abc123", stripe_api_base=fake.base, public_url="https://rideshareb.example.test")
            with server_config(**cfg):
                rider, d = new_user(), new_driver()
                ride = book_and_accept(rider, d, payment_method="stripe")
                rid = ride["id"]
                start_trip(d, rid)
                finish_trip(d, rid)
                p = rider.post("/rides/%d/pay" % rid)
                self.assertEqual(p.status, 200, p)
                self.assertEqual((p.json["payment_status"], p.json["confirm_required"], p.json["handle"], p.json["deeplink"]), ("pending", True, "", ""))
                sid = p.json["session_id"]
                self.assertEqual(p.json["checkout_url"], "https://checkout.stripe.test/c/pay/" + sid)
                method, path, hdrs, body = fake.requests[0]
                self.assertEqual((method, path), ("POST", "/v1/checkout/sessions"))
                hl = {k.lower(): v for k, v in hdrs.items()}
                self.assertEqual(hl["authorization"], "Bearer sk_test_abc123")
                self.assertEqual(hl["idempotency-key"], "rb-ride-%d-1498" % rid)
                self.assertIn("application/x-www-form-urlencoded", hl["content-type"])
                f = {k: v[0] for k, v in urllib.parse.parse_qs(body).items()}
                self.assertEqual((f["mode"], f["line_items[0][price_data][currency]"], f["line_items[0][price_data][unit_amount]"], f["line_items[0][quantity]"]),
                                 ("payment", "usd", "1498", "1"))
                self.assertEqual((f["client_reference_id"], f["metadata[ride_id]"], f["line_items[0][price_data][product_data][name]"]), (str(rid), str(rid), "RideshareB trip #%d" % rid))
                self.assertEqual(f["success_url"], "https://rideshareb.example.test/?paid=%d&session_id={CHECKOUT_SESSION_ID}" % rid)
                self.assertEqual(f["cancel_url"], "https://rideshareb.example.test/?pay_cancelled=%d" % rid)
                # pending is returned unchanged (no second Stripe session)
                n_posts = len([x for x in fake.requests if x[0] == "POST"])
                self.assertEqual(rider.post("/rides/%d/pay" % rid).json["session_id"], sid)
                self.assertEqual(len([x for x in fake.requests if x[0] == "POST"]), n_posts)
                # a tip after the payment started is recorded, not charged; the stored cents are used at confirm
                t = rider.post("/rides/%d/rate" % rid, {"stars": 5, "tip": 3})
                self.assertEqual(t.json["tip_charged"], False)
                # confirm: wrong session id, unpaid, wrong amount, wrong ride, then ok
                self.assertEqual(rider.post("/rides/%d/pay/confirm" % rid, {"session_id": "cs_test_999"}).status, 422)
                self.assertEqual(rider.post("/rides/%d/pay/confirm" % rid, {}).status, 422)
                u = rider.post("/rides/%d/pay/confirm" % rid, {"session_id": sid})
                self.assertEqual((u.status, u.detail), (409, "Payment not completed yet"))
                fake.sessions[sid]["payment_status"] = "paid"
                fake.sessions[sid]["amount_total"] = 1999
                self.assertEqual(rider.post("/rides/%d/pay/confirm" % rid, {"session_id": sid}).status, 409)
                fake.sessions[sid]["amount_total"] = 1498
                fake.sessions[sid]["client_reference_id"] = "999"
                self.assertEqual(rider.post("/rides/%d/pay/confirm" % rid, {"session_id": sid}).status, 409)
                fake.sessions[sid]["client_reference_id"] = str(rid)
                ok = rider.post("/rides/%d/pay/confirm" % rid, {"session_id": sid})
                self.assertEqual((ok.status, ok.json["payment_status"], ok.json["amount"]), (200, "paid", 14.98))
                self.assertEqual(rider.get("/rides/%d" % rid).json["payment_reference"], "stripe")
                # unreachable processor -> 502 and the payment can be retried
                fake.fail = True
                r2, d2 = new_user(), new_driver()
                ride2 = book_and_accept(r2, d2, payment_method="stripe")
                start_trip(d2, ride2["id"])
                finish_trip(d2, ride2["id"])
                bad = r2.post("/rides/%d/pay" % ride2["id"])
                self.assertEqual(bad.status, 502, bad)
                fake.fail = False
                self.assertEqual(r2.post("/rides/%d/pay" % ride2["id"]).status, 200)
        finally:
            fake.close()
        with server_config(demo=False, stripe_secret="sk_test_abc123", stripe_api_base="http://127.0.0.1:1"):
            r3, d3 = new_user(), new_driver()
            ride3 = book_and_accept(r3, d3, payment_method="stripe")
            start_trip(d3, ride3["id"])
            finish_trip(d3, ride3["id"])
            self.assertEqual(r3.post("/rides/%d/pay" % ride3["id"]).status, 502, "Stripe unreachable")
            self.assertTrue(all(p["status"] == "failed" for p in r3.get("/payments/history").json if p["ride_id"] == ride3["id"]))


# ======================================================================================================
@NEEDS_CFG
class TestRateLimits(unittest.TestCase):
    """Run with scale 1 inside a fresh time window (server clock shifted, tokens stay valid) and a unique client address each."""
    counter = [0]

    def window(self):
        TestRateLimits.counter[0] += 1
        return 100000 + TestRateLimits.counter[0] * 7200 + random.randint(0, 3000)

    def ip(self):
        return "203.0.113.%d" % random.randint(1, 254) if random.random() < 0.5 else "198.51.100.%d" % random.randint(1, 254)

    def test_login_limit_per_client(self):
        with server_config(rate_limit_scale=1, trust_proxy=True, now_offset=self.window()):
            c = Client(xff=self.ip())
            codes = [c.login("nobody-%d@example.com" % i, "wrong-wrong").status for i in range(10)]
            self.assertEqual(codes, [401] * 10)
            r = c.login("nobody-x@example.com", "wrong-wrong")
            self.assertEqual(r.status, 429)
            self.assertTrue(0 < int(r.headers["retry-after"]) <= 600)
            self.assertEqual(Client(xff=self.ip()).login("nobody-y@example.com", "wrong-wrong").status, 401, "another client address is unaffected")

    def test_email_lockout_is_per_address_not_per_email(self):
        with server_config(rate_limit_scale=1, trust_proxy=True, now_offset=self.window()):
            victim = new_user()
            attacker = "192.0.2.50"
            for i in range(10):
                self.assertEqual(Client(xff=attacker).login(victim.email, "wrong-wrong-%d" % i).status, 401, i)
            r = Client(xff=attacker).login(victim.email, victim.password)
            self.assertEqual(r.status, 429, "the source of the failures is locked, even with the right password")
            self.assertIn("retry-after", r.headers)
            ok = Client(xff="192.0.2.200").login(victim.email, victim.password)
            self.assertEqual(ok.status, 200, "the owner, from another address, is not locked out by someone else's failures")

    def test_failures_spread_over_many_addresses_never_block_a_familiar_one(self):
        with server_config(rate_limit_scale=1, trust_proxy=True, now_offset=self.window()):
            victim = new_user()
            home = "198.51.100.7"
            self.assertEqual(Client(xff=home).login(victim.email, victim.password).status, 200)
            for i in range(60):
                self.assertEqual(Client(xff="203.0.113.%d" % (i + 1)).login(victim.email, "wrong-wrong-%d" % i).status, 401, i)
            stranger = Client(xff="203.0.113.200").login(victim.email, victim.password)
            self.assertEqual(stranger.status, 429, "an unfamiliar address is slowed once 60 failures came in within the hour")
            self.assertEqual(Client(xff=home).login(victim.email, victim.password).status, 200, "an address that has logged in before is never refused for others' failures")

    def test_untrusted_forwarded_header_cannot_dodge_limits(self):
        with server_config(rate_limit_scale=1, trust_proxy=False, now_offset=self.window()):
            codes = []
            for i in range(12):
                c = Client(xff="10.9.8.%d" % (i + 1))
                codes.append(c.login("spoof-%d@example.com" % i, "wrong-wrong").status)
            self.assertEqual(codes[:10], [401] * 10)
            self.assertEqual(codes[10:], [429, 429], "all requests share the real peer address")

    def test_trust_proxy_hops_use_entry_from_the_right(self):
        with server_config(rate_limit_scale=1, trust_proxy=True, trust_proxy_hops=2, now_offset=self.window()):
            real = "203.0.113.77"
            codes = [Client(xff="1.2.3.%d, %s, 10.0.0.9" % (i + 1, real)).login("hop-%d@example.com" % i, "wrong-wrong").status for i in range(11)]
            self.assertEqual(codes, [401] * 10 + [429], "the second entry from the right is the client; the left part is attacker controlled")
            # a different middle entry is a different client
            self.assertEqual(Client(xff="1.2.3.1, 203.0.113.78, 10.0.0.9").login("hop-z@example.com", "wrong-wrong").status, 401)
            # invalid entries fall back to the peer address
            ok = Client(xff="not-an-ip, also-bad").login("hop-q@example.com", "wrong-wrong")
            self.assertIn(ok.status, (401, 429))

    def test_ipv6_clients_share_their_slash_64(self):
        with server_config(rate_limit_scale=1, trust_proxy=True, now_offset=self.window()):
            codes = [Client(xff="2001:db8:abcd:12::%x" % (i + 1)).login("v6-%d@example.com" % i, "wrong-wrong").status for i in range(11)]
            self.assertEqual(codes, [401] * 10 + [429])
            self.assertEqual(Client(xff="2001:db8:abcd:13::1").login("v6-z@example.com", "wrong-wrong").status, 401)

    def test_signup_limit(self):
        with server_config(rate_limit_scale=1, trust_proxy=True, now_offset=self.window()):
            ip = self.ip()
            codes = [Client(xff=ip).signup().status for _ in range(6)]
            self.assertEqual(codes, [201] * 5 + [429])

    def test_write_and_browse_limits(self):
        with server_config(rate_limit_scale=1, trust_proxy=True, now_offset=self.window()):
            c = Client(xff=self.ip())
            c.signup()
            codes = [c.put("/auth/me", {}).status for _ in range(121)]
            self.assertEqual(codes[:120], [200] * 120)
            self.assertEqual(codes[120], 429)
            n = Client(xff=self.ip())
            n.signup()
            codes = [n.get("/rides/nearby").status for _ in range(11)]
            self.assertEqual((codes[9], codes[10]), (200, 429), "a sweep of the map is slow: 10 a minute")

    def test_password_check_failures_are_limited(self):
        with server_config(rate_limit_scale=1, trust_proxy=True, now_offset=self.window()):
            c = Client(xff=self.ip())
            c.signup()
            for i in range(5):
                self.assertEqual(c.delete("/auth/me", {"password": "bad-password-%d" % i}).status, 403)
            r = c.delete("/auth/me", {"password": "bad-password-x"})
            self.assertEqual(r.status, 429)
            self.assertIn("retry-after", r.headers)
            r = c.put("/auth/password", {"current_password": "bad-password-y", "new_password": "something-new1"})
            self.assertEqual(r.status, 429, "PUT /auth/password shares the same limiter")
            self.assertEqual(c.get("/auth/me").status, 200, "limited, but the session stays valid")

    def test_daily_ride_request_quota(self):
        with server_config(rate_limit_scale=0.1, trust_proxy=True, now_offset=self.window()):      # 30 per day becomes 3
            c = Client(xff=self.ip())
            self.assertEqual(c.signup().status, 201)
            codes = [c.post("/rides", ride_body()).status for _ in range(4)]
            self.assertEqual(codes, [201, 201, 201, 429])

    def test_scale_zero_disables_limits(self):
        with server_config(rate_limit_scale=0, trust_proxy=True, now_offset=self.window()):
            c = Client(xff=self.ip())
            self.assertEqual([c.login("nobody@example.com", "wrong-wrong").status for _ in range(15)], [401] * 15)

    def test_demo_login_has_its_own_bucket(self):
        with server_config(rate_limit_scale=1, trust_proxy=True, now_offset=self.window()):
            c = Client(xff=self.ip())
            codes = [c.demo_login("rider").status for _ in range(21)]
            self.assertEqual(codes, [200] * 20 + [429])
            self.assertEqual(Client(xff=c.xff).login("nobody@example.com", "wrong-wrong").status, 401, "demo logins do not count as login attempts")


# ======================================================================================================
class TestDemoAccounts(unittest.TestCase):
    def test_throwaway_account_shape_and_restrictions(self):
        c = Client()
        r = c.demo_login("rider")
        self.assertEqual(r.status, 200, r)
        self.assertEqual(set(r.json), {"token", "user", "expires_in", "pair"})
        self.assertEqual(r.json["expires_in"], 86400)
        self.assertRegex(r.json["pair"], r"^[0-9a-f]{16}$")
        u = r.json["user"]
        self.assertEqual((u["name"], u["role"], u["is_demo"], u["is_online"]), ("Demo Rider", "both", True, False))
        self.assertRegex(u["email"], r"^demo-[0-9a-f]+@demo\.invalid$")
        self.assertEqual(Client().demo_login("driver").json["user"]["name"], "Demo Driver")
        veh = c.get("/drivers/vehicles").json
        self.assertEqual([(v["make"], v["model"], v["color"], v["plate"], v["tier"], v["seats"]) for v in veh], [("Kia", "Telluride", "Green", "DEMO-200", "xl", 6)])
        self.assertEqual(Client().login(u["email"], "anything-at-all").status, 401, "no password login")
        self.assertEqual(c.demo_login("rider").json["user"]["id"] != u["id"], True, "every call mints a fresh account")
        c2 = Client(token=r.json["token"])
        for k, v in (("name", "Hacker"), ("phone", "555-1111"), ("role", "rider")):
            x = c2.put("/auth/me", {k: v})
            self.assertEqual((x.status, x.detail), (403, "Demo accounts cannot change that"), k)
        self.assertEqual(c2.put("/auth/me", {"default_payment_method": "venmo", "hourly_rate": 50}).status, 200)
        self.assertEqual(c2.post("/auth/logout-all").status, 403)
        self.assertEqual(c2.put("/auth/password", {"current_password": "x", "new_password": "yyyyyyyy"}).status, 403)
        self.assertEqual(c2.get("/auth/me").status, 200)

    def test_pair_is_reused_and_demo_off_hides_everything(self):
        a = Client()
        a.demo_login("rider")
        b = Client()
        rb = b.demo_login("driver", pair=a.pair)
        self.assertEqual(rb.json["pair"], a.pair)
        with server_config(demo=False):
            self.assertEqual(Client().post("/demo/login", {"as": "rider"}, token=None).status, 404)
            self.assertEqual(a.get("/auth/me").status, 401, "throwaway accounts cannot authenticate with demo off")
            self.assertFalse(Client().get("/health", token=None).json["demo"])
        self.assertEqual(a.get("/auth/me").status, 200)

    def test_limits_for_throwaways(self):
        c = Client()
        c.demo_login("driver")
        c.post("/drivers/vehicles", {"make": "A", "model": "B"})
        c.post("/drivers/vehicles", {"make": "A", "model": "C"})
        self.assertEqual(c.post("/drivers/vehicles", {"make": "A", "model": "D"}).status, 409, "demo accounts may keep 3 vehicles")
        r = Client()
        r.demo_login("rider")
        for _ in range(3):
            book(r)
        x = r.post("/rides", ride_body())
        self.assertEqual((x.status, x.detail), (409, "You have too many open requests"))

    def test_partitions_are_isolated(self):
        a_rider, a_driver, b_driver = Client(), Client(), Client()
        a_rider.demo_login("rider")
        a_driver.demo_login("driver", pair=a_rider.pair)
        b_driver.demo_login("driver")
        for d in (a_driver, b_driver):
            d.post("/drivers/online", {"is_online": True, "lat": 37.7749, "lng": -122.4194})
        real_driver = new_driver()
        ride = book(a_rider)
        rid = ride["id"]
        self.assertIn(rid, [x["id"] for x in a_driver.get("/rides/available").json], "same pair sees it")
        self.assertNotIn(rid, [x["id"] for x in b_driver.get("/rides/available").json], "another demo pair never does")
        self.assertNotIn(rid, [x["id"] for x in real_driver.get("/rides/available").json], "real drivers never see demo rides")
        self.assertEqual(b_driver.get("/rides/%d" % rid).status, 404)
        self.assertEqual(real_driver.get("/rides/%d" % rid).status, 404)
        self.assertEqual(b_driver.post("/rides/%d/accept" % rid).status, 404)
        self.assertEqual(real_driver.post("/rides/%d/accept" % rid).status, 404)
        # and the other way round
        real_ride = book(new_user())
        self.assertNotIn(real_ride["id"], [x["id"] for x in a_driver.get("/rides/available").json])
        self.assertEqual(a_driver.get("/rides/%d" % real_ride["id"]).status, 404)
        # preferred drivers must be in the caller's partition
        r = a_rider.post("/rides", ride_body(preferred_driver_id=b_driver.user["id"]))
        self.assertEqual((r.status, r.detail), (422, "Driver unavailable"))
        r = a_rider.post("/rides", ride_body(preferred_driver_id=a_driver.user["id"]))
        self.assertEqual(r.status, 201, r)
        # the driver of the pair accepts; payments simulated
        acc = a_driver.post("/rides/%d/accept" % rid)
        self.assertEqual(acc.status, 200, acc)

    def test_demo_market_fills_the_driver_view(self):
        d = Client()
        d.demo_login("driver")
        d.post("/drivers/online", {"is_online": True, "lat": 37.78, "lng": -122.41})
        items = d.get("/rides/available").json
        self.assertTrue(1 <= len(items) <= 3, len(items))
        self.assertTrue(all(i["rider"]["is_demo"] and i["rider"]["name"] == "Demo" for i in items))
        self.assertEqual(len(d.get("/rides/available").json), len(items), "no refill while 3 are open")
        kinds = {i["kind"] for i in items}
        self.assertTrue(kinds <= {"ride", "delivery", "freight"})
        dl = next((i for i in items if i["kind"] == "delivery"), None)
        self.assertIsNotNone(dl)
        self.assertEqual(dl["handoff_instructions"], "", "PINs hint only visible after accepting")
        acc = d.post("/rides/%d/accept" % dl["id"])
        self.assertEqual(acc.status, 200, acc)
        self.assertEqual(acc.json["handoff_instructions"], "", "released once the driver has arrived at the pickup")
        arr = d.post("/rides/%d/status" % dl["id"], {"status": "arriving"})
        self.assertRegex(arr.json["handoff_instructions"], r"^Demo - pickup PIN \d{4}, delivery PIN \d{4}$")
        sched = next((i for i in items if i["kind"] == "ride"), None)
        if sched:
            self.assertTrue(sched["scheduled_time"].endswith("Z") and sched["scheduled_at"])


# ======================================================================================================
@NEEDS_CFG
class TestDemoDispatch(unittest.TestCase):
    """Auto-dispatch of plain rides: a simulated driver takes the request and plays the trip out lazily (speed 10)."""

    def fast(self, **kw):
        return server_config(demo_autodispatch_seconds=1, demo_speed=10, **kw)

    def rider(self):
        c = Client()
        c.demo_login("rider")
        return c

    def wait_status(self, c, rid, status, timeout=30):
        return wait_until(lambda: (lambda j: j if j["status"] == status else None)(c.get("/rides/%d" % rid).json), timeout)

    def test_plain_ride_completes_by_itself(self):
        with self.fast():
            c = self.rider()
            ride = book(c)
            j = self.wait_status(c, ride["id"], "completed")
        self.assertIsNotNone(j, "the simulated driver should have finished the ride")
        self.assertEqual((j["final_fare"], j["payment_status"], j["payment_reference"]), (14.98, "paid", "cash"))
        self.assertTrue(j["driver"]["is_demo"])
        self.assertIn(j["driver"]["name"], ("Marcus Lee", "Aisha Khan"))
        self.assertEqual(j["driver"]["vehicle"]["tier"], "standard")
        types = [e["type"] for e in j["custody_events"]]
        self.assertEqual(types, ["created", "accepted", "arriving", "started", "completed"])
        notes = [e["note"] for e in j["custody_events"] if e["type"] != "created"]
        self.assertEqual(notes, ["(demo driver)"] * 4)
        ts = [e["ts"] for e in j["custody_events"]]
        self.assertEqual(ts, sorted(ts))
        self.assertEqual([l["status"] for l in j["legs"]], ["completed"])
        self.assertEqual(j["driver"]["current_lat"], 0.0)
        # the receipt and rating work against the simulated driver; its aggregates stay frozen
        before = j["driver"]["rating"]
        r = c.post("/rides/%d/rate" % ride["id"], {"stars": 1})
        self.assertEqual((r.status, r.json["ratee"]["rating"]), (200, before))

    def test_live_position_moves_for_the_owner(self):
        with server_config(demo_autodispatch_seconds=1, demo_speed=2):
            c = self.rider()
            ride = book(c, pickup_lat=37.78, pickup_lng=-122.41, dropoff_lat=37.80, dropoff_lng=-122.39)
            j = self.wait_status(c, ride["id"], "in_progress", 40)
        self.assertIsNotNone(j)
        self.assertNotEqual((j["driver"]["current_lat"], j["driver"]["current_lng"]), (0.0, 0.0))

    def test_hourly_bills_the_one_hour_minimum_and_freight_uses_the_van(self):
        with self.fast():
            c = self.rider()
            h = book(c, mode="hourly", dropoff_address="", duration_hours=3, tier="standard")
            f = book(c, kind="freight", tier="cargo", consent=False, distance_miles=20)
            jh = self.wait_status(c, h["id"], "completed")
            jf = self.wait_status(c, f["id"], "completed")
        self.assertEqual(jh["final_fare"], 47.5)
        self.assertLess(jh["final_fare"], jh["fare_estimate"])
        self.assertEqual((jf["driver"]["name"], jf["driver"]["vehicle"]["tier"], jf["final_fare"]), ("Tom Becker", "cargo", 69.32))

    def test_tiers_map_to_simulated_drivers(self):
        with self.fast():
            c = self.rider()
            rides = {t: book(c, tier=t) for t in ("xl", "lux")}
            got = {t: self.wait_status(c, r["id"], "completed") for t, r in rides.items()}
        self.assertEqual((got["xl"]["driver"]["name"], got["lux"]["driver"]["name"]), ("Priya Nair", "Diego Ramos"))

    def test_human_driver_in_the_pair_delays_dispatch_and_wins(self):
        with self.fast():
            c = self.rider()
            d = Client()
            d.demo_login("driver", pair=c.pair)
            d.post("/drivers/online", {"is_online": True, "lat": 37.77, "lng": -122.42})
            ride = book(c)
            time.sleep(4)
            self.assertEqual(c.get("/rides/%d" % ride["id"]).json["status"], "requested", "a live human driver gets 60 s to accept")
            acc = d.post("/rides/%d/accept" % ride["id"])
            self.assertEqual(acc.status, 200)
            time.sleep(14)
            j = c.get("/rides/%d" % ride["id"]).json
            self.assertEqual((j["status"], j["driver_id"]), ("accepted", d.user["id"]), "a ride accepted by a person is never touched")
            self.assertNotIn("(demo driver)", [e["note"] for e in j["custody_events"]])

    def test_advance_sends_a_simulated_driver_now(self):
        with server_config(demo_speed=10):          # auto-dispatch off (0); the button still works
            c = self.rider()
            d = Client()
            d.demo_login("driver", pair=c.pair)
            d.post("/drivers/online", {"is_online": True})
            ride = book(c)
            time.sleep(1.5)
            self.assertEqual(c.get("/rides/%d" % ride["id"]).json["status"], "requested")
            adv = c.post("/rides/%d/demo/advance" % ride["id"])
            self.assertEqual(adv.status, 200, adv)
            self.assertEqual(adv.json["status"], "accepted")
            self.assertTrue(adv.json["driver"]["is_demo"])
            self.assertIsNotNone(self.wait_status(c, ride["id"], "completed"))

    def test_real_visitor_can_see_a_full_flow(self):
        with server_config(demo_speed=10):
            rider = new_user()
            ride = book(rider)
            adv = rider.post("/rides/%d/demo/advance" % ride["id"])
            self.assertEqual((adv.status, adv.json["status"]), (200, "accepted"))
            self.assertIsNotNone(self.wait_status(rider, ride["id"], "completed"))

    def test_cancel_mid_timeline_stops_it(self):
        with self.fast():
            c = self.rider()
            ride = book(c)
            j = self.wait_status(c, ride["id"], "arriving", 20)
            self.assertIsNotNone(j)
            x = c.post("/rides/%d/cancel" % ride["id"])
            self.assertEqual((x.status, x.json["status"]), (200, "cancelled"))
            time.sleep(10)
            j = c.get("/rides/%d" % ride["id"]).json
            self.assertEqual((j["status"], j["final_fare"]), ("cancelled", 0.0))
            self.assertNotIn("completed", [e["type"] for e in j["custody_events"]])

    def test_rider_cancel_of_simulated_in_progress_ride_is_refused(self):
        with server_config(demo_autodispatch_seconds=1, demo_speed=4):
            c = self.rider()
            ride = book(c)
            self.assertIsNotNone(self.wait_status(c, ride["id"], "in_progress", 30))
            x = c.post("/rides/%d/cancel" % ride["id"])
            self.assertIn(x.status, (409, 200))     # 409 while it runs; 200 is impossible once completed -> then 409 'finished'
            self.assertNotEqual(x.status, 200)

    def test_scheduled_ride_waits_for_its_time_but_advance_starts_it(self):
        with self.fast():
            c = self.rider()
            ride = book(c, scheduled_time=iso_in(3 * 3600))
            j = self.wait_status(c, ride["id"], "accepted", 15)
            self.assertIsNotNone(j, "the simulated driver accepts, the trip itself waits for the schedule")
            self.assertTrue(j["upcoming"])
            time.sleep(3)
            self.assertEqual(c.get("/rides/%d" % ride["id"]).json["status"], "accepted")
            adv = c.post("/rides/%d/demo/advance" % ride["id"])
            self.assertEqual(adv.status, 200)
            self.assertIsNotNone(self.wait_status(c, ride["id"], "completed", 30))

    def test_driver_cancel_requeues_and_recomputes_dispatch(self):
        with self.fast():
            c = self.rider()
            d = Client()
            d.demo_login("driver", pair=c.pair)
            d.post("/drivers/online", {"is_online": True})
            ride = book(c)
            d.post("/rides/%d/accept" % ride["id"])
            x = d.post("/rides/%d/cancel" % ride["id"])
            self.assertEqual(x.json["requeued"], True)
            self.assertEqual(c.get("/rides/%d" % ride["id"]).json["status"], "requested")


# ======================================================================================================
@NEEDS_CFG
class TestExpiry(unittest.TestCase):
    def test_requested_expires_after_30_minutes(self):
        rider = new_user()
        ride = book(rider)
        self.assertTrue(ride["expires_at"])
        with server_config(now_offset=1700):
            self.assertEqual(rider.get("/rides/%d" % ride["id"]).json["status"], "requested")
        with server_config(now_offset=1900):
            j = rider.get("/rides/%d" % ride["id"]).json
        self.assertEqual((j["status"], j["final_fare"], j["expires_at"]), ("cancelled", 0.0, None))
        last = j["custody_events"][-1]
        self.assertEqual((last["type"], last["actor_role"], last["actor_id"], last["note"]), ("cancelled", "system", None, "No driver found"))
        self.assertEqual(rider.post("/rides/%d/pay" % ride["id"]).status, 409)
        # list endpoints expire due rides too
        r2 = book(rider)
        with server_config(now_offset=1900):
            self.assertEqual([x["status"] for x in rider.get("/rides?limit=1").json], ["cancelled"])
        self.assertIsNotNone(r2)

    def test_scheduled_request_expires_30_minutes_after_the_pickup_time(self):
        rider = new_user()
        ride = book(rider, scheduled_time=iso_in(2 * 3600))
        with server_config(now_offset=2 * 3600 + 25 * 60):
            self.assertEqual(rider.get("/rides/%d" % ride["id"]).json["status"], "requested")
        with server_config(now_offset=2 * 3600 + 31 * 60):
            self.assertEqual(rider.get("/rides/%d" % ride["id"]).json["status"], "cancelled")

    def test_accepted_idle_for_three_hours_is_closed_and_flagged(self):
        rider, d = new_user(), new_driver()
        ride = book_and_accept(rider, d)
        with server_config(now_offset=3 * 3600 + 120):
            j = rider.get("/rides/%d" % ride["id"]).json
        self.assertEqual((j["status"], j["flag"]), ("cancelled", "Driver did not start the trip"))
        self.assertEqual(j["legs"][0]["status"], "cancelled")

    def test_in_progress_idle_is_closed(self):
        rider, d = new_user(), new_driver()
        ride = book_and_accept(rider, d)
        start_trip(d, ride["id"])
        with server_config(now_offset=12 * 3600 + 120):
            j = rider.get("/rides/%d" % ride["id"]).json
        self.assertEqual((j["status"], j["flag"]), ("cancelled", "Auto-closed: no activity"))

    def test_hourly_overrun_completes_at_the_booked_time(self):
        rider, d = new_user(), new_driver()
        ride = book_and_accept(rider, d, mode="hourly", dropoff_address="", duration_hours=1, tier="standard")
        start_trip(d, ride["id"])
        with server_config(now_offset=3600 + 3 * 3600 + 120):
            j = rider.get("/rides/%d" % ride["id"]).json
        self.assertEqual((j["status"], j["final_fare"], j["payment_status"]), ("completed", 47.5, "paid"))
        last = j["custody_events"][-1]
        self.assertEqual((last["type"], last["actor_role"], last["note"]), ("completed", "system", "Auto-completed after the booked time"))

    def test_account_deletion_is_unblocked_after_expiry(self):
        rider = new_user()
        book(rider)
        self.assertEqual(rider.delete("/auth/me", {"password": rider.password}).status, 409)
        with server_config(now_offset=1900):
            r = rider.delete("/auth/me", {"password": rider.password})
        self.assertEqual(r.status, 200, r)

    def test_housekeeping_runs_hourly_not_per_request(self):
        import sqlite3
        db = os.path.join(data_dir(), "rideshareb.sqlite")

        def last():
            con = sqlite3.connect(db, timeout=10)
            v = con.execute("SELECT v FROM meta WHERE k='last_housekeeping'").fetchone()[0]
            con.close()
            return v

        Client().get("/health", token=None)
        time.sleep(0.3)
        before = last()
        time.sleep(1.1)
        for _ in range(3):
            Client().get("/health", token=None)
        time.sleep(0.3)
        self.assertEqual(last(), before, "the hourly guard must not fire on every request")

    def test_zz_housekeeping_sweep_runs_without_any_reads(self):
        import sqlite3
        rider = new_user()
        ride = book(rider)
        with server_config(now_offset=432000):            # five days: older than every other test's shift
            Client().get("/health", token=None)           # the request that wins the hourly guard sweeps after responding
            time.sleep(1.0)
        con = sqlite3.connect(os.path.join(data_dir(), "rideshareb.sqlite"), timeout=10)
        status = con.execute("SELECT status FROM rides WHERE id=?", (ride["id"],)).fetchone()[0]
        con.close()
        self.assertEqual(status, "cancelled")


if __name__ == "__main__":
    unittest.main(verbosity=2)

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

from rbclient import (BASE_CFG, BASE_URL, RB_CONFIG, Client, new_driver, new_user, ride_body, secret_key, server_config,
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


@NEEDS_CFG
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
        d = new_driver()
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

    def test_delete_account_demo_forbidden_and_rate(self):
        d = Client()
        d.demo_login("rider")
        r = d.delete("/auth/me", {"password": "whatever12"})
        self.assertEqual((r.status, r.detail), (403, "Demo accounts cannot be deleted"))
        c = new_user()
        for i in range(5):
            self.assertEqual(c.delete("/auth/me", {"password": "bad-password-%d" % i}).status, 403)
        self.assertEqual(c.delete("/auth/me", {"password": "bad-password-x"}).status, 429)

    # sqlite helpers (read only)
    def _db(self):
        import sqlite3
        con = sqlite3.connect(os.path.join(os.environ["RB_DATA_DIR"], "rideshareb.sqlite"), timeout=10)
        con.row_factory = sqlite3.Row
        return con

    def _db_ride(self, rid):
        return dict(self._db().execute("SELECT * FROM rides WHERE id=?", (rid,)).fetchone())

    def _db_user(self, uid):
        return dict(self._db().execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone())

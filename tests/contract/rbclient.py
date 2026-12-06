"""Tiny stdlib HTTP client for the RideshareB contract tests (no third-party packages)."""
import json
import os
import time
import urllib.error
import urllib.request
import uuid

BASE_URL = os.environ.get("BASE_URL", "http://127.0.0.1:8102").rstrip("/")


class Resp:
    """status, parsed JSON body (or raw bytes), headers (lower-cased keys)."""

    def __init__(self, status, raw, headers):
        self.status = status
        self.raw = raw
        self.headers = {k.lower(): v for k, v in headers.items()}
        try:
            self.json = json.loads(raw.decode("utf-8")) if raw else None
        except (ValueError, UnicodeDecodeError):
            self.json = None

    def __repr__(self):
        return "Resp(%s, %s)" % (self.status, self.json if self.json is not None else self.raw[:120])

    @property
    def detail(self):
        return (self.json or {}).get("detail") if isinstance(self.json, dict) else None


class Client:
    """A client with an optional bearer token. Methods return Resp and never raise on HTTP errors."""

    def __init__(self, base=None, token=None, xff=None):
        self.base = (base or BASE_URL).rstrip("/")
        self.token = token
        self.xff = xff
        self.user = None

    def request(self, method, path, body=None, token="__self__", headers=None, raw_body=None):
        url = self.base + "/api" + path
        hdrs = {"Accept": "application/json"}
        tok = self.token if token == "__self__" else token
        if tok:
            hdrs["Authorization"] = "Bearer " + tok
            hdrs["X-RB-Authorization"] = "Bearer " + tok
        if self.xff:
            hdrs["X-Forwarded-For"] = self.xff
        data = None
        if raw_body is not None:
            data = raw_body if isinstance(raw_body, bytes) else raw_body.encode("utf-8")
            hdrs["Content-Type"] = "application/json"
        elif body is not None:
            data = json.dumps(body).encode("utf-8")
            hdrs["Content-Type"] = "application/json"
        if headers:
            hdrs.update(headers)
        req = urllib.request.Request(url, data=data, method=method, headers=hdrs)
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return Resp(r.status, r.read(), dict(r.headers))
        except urllib.error.HTTPError as e:
            return Resp(e.code, e.read(), dict(e.headers))

    def get(self, path, **kw):
        return self.request("GET", path, **kw)

    def post(self, path, body=None, **kw):
        return self.request("POST", path, body if body is not None else {}, **kw)

    def put(self, path, body=None, **kw):
        return self.request("PUT", path, body if body is not None else {}, **kw)

    def delete(self, path, body=None, **kw):
        return self.request("DELETE", path, body, **kw)

    # ----- accounts -----
    def signup(self, name="Test User", email=None, password="password123", role="rider", phone="", **extra):
        email = email or ("t-%s@example.com" % uuid.uuid4().hex[:12])
        body = {"name": name, "email": email, "password": password, "role": role}
        if phone:
            body["phone"] = phone
        body.update(extra)
        r = self.post("/auth/signup", body, token=None)
        if r.status == 201:
            self.token = r.json["token"]
            self.user = r.json["user"]
            self.email = email
            self.password = password
        return r

    def login(self, email, password):
        r = self.post("/auth/login", {"email": email, "password": password}, token=None)
        if r.status == 200:
            self.token = r.json["token"]
            self.user = r.json["user"]
        return r

    def demo_login(self, as_="rider", pair=None):
        body = {"as": as_}
        if pair:
            body["pair"] = pair
        r = self.post("/demo/login", body, token=None)
        if r.status == 200:
            self.token = r.json["token"]
            self.user = r.json["user"]
            self.pair = r.json["pair"]
        return r


def new_user(role="rider", **kw):
    c = Client()
    r = c.signup(role=role, **kw)
    assert r.status == 201, r
    return c


def new_driver(online=True, tier="standard", lat=37.7749, lng=-122.4194, **kw):
    """A driver account with one vehicle, optionally online with a position."""
    c = new_user("driver", **kw)
    v = c.post("/drivers/vehicles", {"make": "Toyota", "model": "Camry", "year": 2022, "color": "Silver", "plate": "ABC123",
                                     "seats": 2 if tier == "cargo" else 4, "tier": tier})
    assert v.status == 201, v
    c.vehicle = v.json
    if online:
        r = c.post("/drivers/online", {"is_online": True, "lat": lat, "lng": lng})
        assert r.status == 200, r
    return c


def ride_body(**over):
    """A valid POST /rides body for a plain ride."""
    b = {"kind": "ride", "mode": "dropoff", "tier": "standard", "pickup_address": "500 Mission St, San Francisco, CA",
         "dropoff_address": "1 Market St, San Francisco, CA", "distance_miles": 4.5, "consent": True, "payment_method": "cash"}
    b.update(over)
    return b


def wait_until(fn, timeout=20.0, step=0.4):
    """Poll fn() until it returns something truthy; returns it or the last value."""
    end = time.time() + timeout
    last = None
    while time.time() < end:
        last = fn()
        if last:
            return last
        time.sleep(step)
    return last


# --------------------------------------------------------------------------------------------------
# Server configuration helpers. The PHP side re-reads its config file on every request, so tests can
# change `now_offset`, `rate_limit_scale`, the demo knobs and the payment settings between calls.
# tests/run_contract.sh writes BASE_CFG with `python3 tests/contract/rbclient.py write-config <path>`.
# --------------------------------------------------------------------------------------------------
import contextlib
import sys

RB_CONFIG = os.environ.get("RB_CONFIG", "")
RB_DATA_DIR = os.environ.get("RB_DATA_DIR", "")

BASE_CFG = {
    "demo": os.environ.get("RB_TEST_DEMO", "1") != "0",       # RB_TEST_DEMO=0: run the suite against a demo=false baseline (exploratory)
    "rate_limit_scale": 100,
    "demo_autodispatch_seconds": 0,
    "demo_handoff_accept_seconds": 30,
    "demo_speed": 1.0,
    "now_offset": 0,
    "trust_proxy": False,
    "trust_proxy_hops": 1,
    "handles": {"cashapp": "", "venmo": "", "paypal": "", "zelle": ""},
    "stripe_secret": "",
}


def _php_single(s):
    return "'" + s.replace("\\", "\\\\").replace("'", "\\'") + "'"


def write_config(cfg, path=None):
    path = path or RB_CONFIG
    if not path:
        import unittest
        raise unittest.SkipTest("RB_CONFIG is not set (run through tests/run_contract.sh)")
    body = "<?php\nif (!defined('RB_APP')) { http_response_code(404); exit; }\nreturn json_decode(%s, true);\n" % _php_single(json.dumps(cfg))
    tmp = path + ".tmp%d" % os.getpid()
    with open(tmp, "w") as f:
        f.write(body)
    os.replace(tmp, path)


_ACTIVE = [dict(BASE_CFG)]


@contextlib.contextmanager
def server_config(**over):
    """Temporarily override server config keys; contexts nest (an inner override keeps the outer ones) and restore on exit."""
    prev = _ACTIVE[0]
    cfg = dict(prev)
    cfg.update(over)
    _ACTIVE[0] = cfg
    write_config(cfg)
    try:
        yield
    finally:
        _ACTIVE[0] = prev
        write_config(prev)


def data_dir():
    if not RB_DATA_DIR:
        import unittest
        raise unittest.SkipTest("RB_DATA_DIR is not set (run through tests/run_contract.sh)")
    return RB_DATA_DIR


def secret_key():
    """The HMAC key (hex string) from the isolated data dir, to forge tokens in tests."""
    with open(os.path.join(data_dir(), "secret.key")) as f:
        return f.read().strip()


if __name__ == "__main__" and len(sys.argv) == 3 and sys.argv[1] == "write-config":
    write_config(BASE_CFG, sys.argv[2])

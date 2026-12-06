"""RideshareB fuel logs, driver earnings with fuel, and the freight kind (BE part 2).

Run through tests/run_contract.sh (php -S on 8102 with an isolated RB_DATA_DIR and RB_CONFIG).
"""
import time
import unittest
from datetime import datetime, timedelta, timezone

from dlhelpers import arriving, in_transit_delivery, sql, sql_many
from rbclient import RB_CONFIG, Client, new_driver, new_user, ride_body, server_config, wait_until

NEEDS_CFG = unittest.skipUnless(RB_CONFIG, "RB_CONFIG not set (run through tests/run_contract.sh)")


def today(delta_days=0):
    return (datetime.now(timezone.utc) + timedelta(days=delta_days)).strftime("%Y-%m-%d")


def fuel(d, **over):
    b = {"gallons": 10.5, "price_per_gallon": 3.499}
    b.update(over)
    return d.post("/drivers/fuel", b)


def ride_of(c, rid):
    r = c.get("/rides/%d" % rid)
    assert r.status == 200, r
    return r.json


def finish(driver, rid):
    with server_config(now_offset=45):
        r = driver.post("/rides/%d/status" % rid, {"status": "completed"})
    assert r.status == 200, r
    return r.json


def run_trip(rider, driver, **over):
    """Book a plain/freight/hourly trip, take it through accept -> arriving -> in_progress -> completed. Returns the completed ride."""
    r = rider.post("/rides", ride_body(**over))
    assert r.status == 201, r
    rid = r.json["id"]
    a = driver.post("/rides/%d/accept" % rid)
    assert a.status == 200, a
    arriving(driver, rid)
    s = driver.post("/rides/%d/status" % rid, {"status": "in_progress"})
    assert s.status == 200, s
    return finish(driver, rid)


# ======================================================================================================
@NEEDS_CFG
class TestFuel(unittest.TestCase):
    def test_add_list_delete_and_shape(self):
        d = new_driver()
        r = fuel(d, odometer=12345, station="Shell on 3rd")
        self.assertEqual(r.status, 201, r)
        j = r.json
        self.assertEqual(set(j), {"id", "driver_id", "date", "gallons", "price_per_gallon", "total", "odometer", "station", "created_at"})
        self.assertEqual((j["driver_id"], j["date"], j["gallons"], j["price_per_gallon"], j["total"], j["odometer"], j["station"]),
                         (d.user["id"], today(), 10.5, 3.499, 36.74, 12345, "Shell on 3rd"))
        self.assertRegex(j["created_at"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")
        # odometer and station are optional: null and ""
        k = fuel(d, gallons=2, price_per_gallon=4.0).json
        self.assertEqual((k["odometer"], k["station"], k["total"]), (None, "", 8.0))
        ls = d.get("/drivers/fuel")
        self.assertEqual(ls.status, 200)
        self.assertEqual([x["id"] for x in ls.json], [k["id"], j["id"]], "newest first")
        dl = d.delete("/drivers/fuel/%d" % j["id"])
        self.assertEqual((dl.status, dl.json), (200, {"ok": True}))
        self.assertEqual(d.delete("/drivers/fuel/%d" % j["id"]).status, 404)
        self.assertEqual([x["id"] for x in d.get("/drivers/fuel").json], [k["id"]])

    def test_validation(self):
        d = new_driver()
        bad = [
            ({"gallons": 0}, "gallons"), ({"gallons": -1}, "gallons"), ({"gallons": 200.01}, "gallons"), ({"gallons": "5"}, "gallons"),
            ({"gallons": None}, "gallons"), ({"gallons": True}, "gallons"),
            ({"price_per_gallon": 0}, "price_per_gallon"), ({"price_per_gallon": 20.01}, "price_per_gallon"), ({"price_per_gallon": "x"}, "price_per_gallon"),
            ({"price_per_gallon": None}, "price_per_gallon"),
            ({"total": 100}, "total"), ({"total": 37.75}, "total"), ({"total": 35.73}, "total"), ({"total": -1}, "total"), ({"total": "36"}, "total"),
            ({"odometer": -1}, "odometer"), ({"odometer": 2000001}, "odometer"), ({"odometer": 12.5}, "odometer"), ({"odometer": "10"}, "odometer"),
            ({"station": "s" * 61}, "station"), ({"station": 5}, "station"), ({"station": "bad\x07name"}, "station"),
            ({"date": "yesterday"}, "date"), ({"date": "2026-02-30"}, "date"), ({"date": "2026-13-01"}, "date"), ({"date": 20261206}, "date"),
            ({"date": "1999-12-31"}, "date"), ({"date": today(2)}, "date"), ({"date": "2026-1-1"}, "date"),
        ]
        for over, field in bad:
            body = {"gallons": 10.5, "price_per_gallon": 3.499}
            body.update(over)
            if over.get("gallons", 1) is None:
                body.pop("gallons")
            if over.get("price_per_gallon", 1) is None:
                body.pop("price_per_gallon")
            x = d.post("/drivers/fuel", body)
            self.assertEqual((x.status, x.json.get("field")), (422, field), "%s -> %s" % (over, x))
        self.assertEqual(d.post("/drivers/fuel", {"price_per_gallon": 3}).status, 422)
        self.assertEqual(d.post("/drivers/fuel", {"gallons": 3}).status, 422)
        self.assertEqual(d.post("/drivers/fuel", raw_body="[1,2]").status, 400)
        self.assertEqual(d.get("/drivers/fuel").json, [], "nothing was stored by the failures")
        # accepted edges
        for over in ({"total": 37.7}, {"total": 35.74}, {"gallons": 200, "price_per_gallon": 20}, {"gallons": 0.01, "price_per_gallon": 0.01},
                     {"odometer": 0}, {"odometer": 2000000}, {"station": "s" * 60}, {"date": today(1)}, {"date": "2000-01-01"}):
            body = {"gallons": 10.5, "price_per_gallon": 3.499}
            body.update(over)
            x = d.post("/drivers/fuel", body)
            self.assertEqual(x.status, 201, "%s -> %s" % (over, x))
        self.assertEqual(fuel(d, gallons=3, price_per_gallon=3.333).json["total"], 10.0)

    def test_total_defaults_and_tolerance(self):
        d = new_driver()
        self.assertEqual(fuel(d, gallons=12.345, price_per_gallon=3.999).json["total"], 49.37)
        self.assertEqual(fuel(d, gallons=10, price_per_gallon=3, total=30.99).json["total"], 30.99)
        self.assertEqual(fuel(d, gallons=10, price_per_gallon=3, total=31).json["total"], 31.0)

    def test_order_and_limit(self):
        d = new_driver()
        ids = []
        for dt in (today(-3), today(-1), today(-1), today(-5)):
            ids.append(fuel(d, date=dt).json["id"])
        got = [(x["date"], x["id"]) for x in d.get("/drivers/fuel").json]
        self.assertEqual(got, [(today(-1), ids[2]), (today(-1), ids[1]), (today(-3), ids[0]), (today(-5), ids[3])], "date, then id, newest first")
        self.assertEqual([x["id"] for x in d.get("/drivers/fuel?limit=2").json], [ids[2], ids[1]])
        for bad in ("0", "201", "abc", "-1", "1.5", ""):
            if bad == "":
                self.assertEqual(d.get("/drivers/fuel?limit=").status, 200)
                continue
            self.assertEqual(d.get("/drivers/fuel?limit=%s" % bad).status, 422, bad)
        self.assertEqual(len(d.get("/drivers/fuel?limit=200").json), 4)

    def test_roles_and_ownership(self):
        a, b = new_driver(), new_driver()
        rider = new_user()
        log = fuel(a).json
        for method, path, body in (("GET", "/drivers/fuel", None), ("POST", "/drivers/fuel", {"gallons": 1, "price_per_gallon": 1}),
                                   ("DELETE", "/drivers/fuel/%d" % log["id"], None), ("GET", "/drivers/fuel/summary", None)):
            self.assertEqual(Client().request(method, path, body).status, 401, path)
            x = rider.request(method, path, body)
            self.assertEqual((x.status, x.detail), (403, "Switch your account to driver mode first"), path)
        # another driver sees nothing and deletes nothing
        self.assertEqual(b.get("/drivers/fuel").json, [])
        self.assertEqual(b.delete("/drivers/fuel/%d" % log["id"]).status, 404)
        self.assertEqual([x["id"] for x in a.get("/drivers/fuel").json], [log["id"]])
        self.assertEqual(b.get("/drivers/fuel/summary").json["logs_count"], 0)
        self.assertEqual(b.delete("/drivers/fuel/99999999").status, 404)
        self.assertEqual(b.delete("/drivers/fuel/abc").status, 404)
        self.assertEqual(a.put("/drivers/fuel/%d" % log["id"], {}).status, 405)

    def test_summary(self):
        d = new_driver()
        self.assertEqual(d.get("/drivers/fuel/summary").json, {"spend": 0.0, "gallons": 0.0, "avg_price": 0.0, "logs_count": 0})
        fuel(d, gallons=10, price_per_gallon=3.5)
        fuel(d, gallons=5.5, price_per_gallon=4.0)
        s = d.get("/drivers/fuel/summary").json
        self.assertEqual(s, {"spend": 57.0, "gallons": 15.5, "avg_price": 3.677, "logs_count": 2})
        l = fuel(d, gallons=1, price_per_gallon=3).json
        d.delete("/drivers/fuel/%d" % l["id"])
        self.assertEqual(d.get("/drivers/fuel/summary").json["logs_count"], 2)

    def test_caps_real_and_demo(self):
        d = new_driver()
        sql_many("INSERT INTO fuel_logs(driver_id,date,gallons,price_per_gallon,total,odometer,station,created_at) VALUES(?,?,?,?,?,?,?,?)",
                 [(d.user["id"], "2026-01-01", 1.0, 1.0, 1.0, None, "", 1) for _ in range(1999)])
        self.assertEqual(fuel(d).status, 201, "the 2000th log is allowed")
        x = fuel(d)
        self.assertEqual((x.status, x.detail), (409, "Fuel log limit reached"))
        first = sql("SELECT MIN(id) AS i FROM fuel_logs WHERE driver_id=?", (d.user["id"],))[0]["i"]
        self.assertEqual(d.delete("/drivers/fuel/%d" % first).status, 200)
        self.assertEqual(fuel(d).status, 201)
        # throwaway demo accounts are capped at 50
        c = Client()
        c.demo_login("driver")
        for i in range(50):
            r = fuel(c, gallons=1, price_per_gallon=2)
            self.assertEqual(r.status, 201, (i, r))
        y = fuel(c, gallons=1, price_per_gallon=2)
        self.assertEqual((y.status, y.detail), (409, "Fuel log limit reached"))

    def test_concurrent_adds_respect_the_cap(self):
        import threading
        d = new_driver()
        sql_many("INSERT INTO fuel_logs(driver_id,date,gallons,price_per_gallon,total,odometer,station,created_at) VALUES(?,?,?,?,?,?,?,?)",
                 [(d.user["id"], "2026-01-01", 1.0, 1.0, 1.0, None, "", 1) for _ in range(1998)])
        out = []
        barrier = threading.Barrier(4)

        def go():
            barrier.wait()
            out.append(fuel(d).status)

        ts = [threading.Thread(target=go) for _ in range(4)]
        [t.start() for t in ts]
        [t.join() for t in ts]
        self.assertEqual(sorted(out), [201, 201, 409, 409])
        self.assertEqual(d.get("/drivers/fuel/summary").json["logs_count"], 2000)

    def test_account_deletion_erases_the_logs(self):
        d = new_driver(password="password123")
        fuel(d)
        uid = d.user["id"]
        self.assertEqual(len(sql("SELECT id FROM fuel_logs WHERE driver_id=?", (uid,))), 1)
        x = d.delete("/auth/me", {"password": "password123"})
        self.assertEqual(x.status, 200, x)
        self.assertEqual(sql("SELECT id FROM fuel_logs WHERE driver_id=?", (uid,)), [])


# ======================================================================================================
@NEEDS_CFG
class TestEarningsWithFuel(unittest.TestCase):
    def approx(self, got, want, msg=""):
        self.assertAlmostEqual(got, want, places=2, msg="%s: %s != %s" % (msg, got, want))

    def test_earnings_paid_unpaid_tips_relay_split_and_fuel(self):
        rider = new_user()
        d1, d2 = new_driver(), new_driver()
        e0 = d1.get("/drivers/earnings").json
        self.assertEqual((e0["completed_trips"], e0["gross"], e0["fuel_spend"], e0["net_after_fuel"], e0["jobs_by_kind"]),
                         (0, 0.0, 0.0, 0.0, {"ride": 0, "delivery": 0, "freight": 0}))
        # 1: plain ride, cash (paid at completion); 2: relay delivery split with d2; 3: freight in a van
        r1 = run_trip(rider, d1)
        self.assertEqual((r1["final_fare"], r1["payment_status"]), (14.98, "paid"))
        _, _, rel = in_transit_delivery(rider, d1, relay=True, distance_miles=3.2, item_size="large")
        self.assertEqual(rel["fare_estimate"], 22.10)
        pin = d1.post("/rides/%d/handoff/offer" % rel["id"], {"meet_address": "Midpoint cafe, Oakland, CA"}).json["handoff"]["pin"]
        self.assertEqual(d2.post("/rides/%d/handoff/accept" % rel["id"], {"pin": pin}).status, 200)
        self.assertEqual(d2.post("/rides/%d/deliver" % rel["id"], {"pin": rel["pins"]["delivery"]}).status, 200)
        van = d1.post("/drivers/vehicles", {"make": "Ford", "model": "Transit", "tier": "cargo"})
        self.assertEqual(van.status, 201)
        self.assertEqual(van.json["seats"], 2)
        r3 = run_trip(rider, d1, kind="freight", tier="cargo", consent=False, distance_miles=20)
        self.assertEqual((r3["final_fare"], r3["payment_status"]), (69.32, "paid"))
        # 4: a ride paid with a non-cash method stays unpaid until the rider pays; a tip given before payment is charged with it
        r4 = run_trip(rider, d1, payment_method="venmo")
        self.assertEqual((r4["final_fare"], r4["payment_status"]), (14.98, "pending"))
        rate = rider.post("/rides/%d/rate" % r4["id"], {"stars": 5, "tip": 2.0})
        self.assertEqual((rate.status, rate.json["tip_charged"]), (200, True))
        # a tip after a payment exists (r1 was paid in cash) is only recorded
        late = rider.post("/rides/%d/rate" % r1["id"], {"stars": 5, "tip": 3.0})
        self.assertEqual((late.status, late.json["tip_charged"]), (200, False))
        # fuel
        fuel(d1, gallons=10, price_per_gallon=2.5)
        fuel(d1, gallons=5, price_per_gallon=0.1, total=0.5)
        fuel(d1, gallons=1, price_per_gallon=0.1, total=0.1)
        fuel(d1, gallons=12.5, price_per_gallon=2.0, total=25.0)
        self.approx(d1.get("/drivers/fuel/summary").json["spend"], 50.6)

        e = d1.get("/drivers/earnings").json
        self.assertEqual((e["completed_trips"], e["paid_trips"]), (4, 3), "the unpaid venmo ride is completed but not paid")
        self.assertEqual(e["jobs_by_kind"], {"ride": 2, "delivery": 1, "freight": 1})
        self.approx(e["gross"], 14.98 + 11.05 + 69.32, "gross counts only paid rides, the relay at half")
        self.approx(e["unpaid_gross"], 14.98)
        self.approx(e["tips"], 0.0)
        self.approx(e["unsettled_tips"], 5.0, "the 3.00 recorded tip and the 2.00 tip on the unpaid ride")
        self.approx(e["service_fee"], round(95.35 * 0.15, 2))
        self.approx(e["take_home"], round(95.35 * 0.85, 2), "uncharged tips are excluded")
        self.approx(e["fuel_spend"], 50.6)
        self.approx(e["net_after_fuel"], round(95.35 * 0.85, 2) - 50.6)

        pay = rider.post("/rides/%d/pay" % r4["id"])
        self.assertEqual((pay.status, pay.json["payment_status"], pay.json["amount"]), (200, "paid", 16.98))
        e = d1.get("/drivers/earnings").json
        self.assertEqual((e["completed_trips"], e["paid_trips"]), (4, 4))
        self.approx(e["gross"], 14.98 + 11.05 + 69.32 + 14.98)
        self.approx(e["unpaid_gross"], 0.0)
        self.approx(e["tips"], 2.0)
        self.approx(e["unsettled_tips"], 3.0)
        self.approx(e["service_fee"], round(110.33 * 0.15, 2))
        self.approx(e["take_home"], round(110.33 * 0.85, 2) + 2.0)
        self.approx(e["net_after_fuel"], round(110.33 * 0.85, 2) + 2.0 - 50.6)
        # the second relay driver: half the fare, no tips, one delivery
        e2 = d2.get("/drivers/earnings").json
        self.assertEqual((e2["completed_trips"], e2["jobs_by_kind"]["delivery"], e2["jobs_by_kind"]["ride"]), (1, 1, 0))
        self.approx(e2["gross"], 11.05)
        self.approx(e2["take_home"], round(11.05 * 0.85, 2))
        self.approx(e2["net_after_fuel"], round(11.05 * 0.85, 2))

    def test_deleting_a_fuel_log_changes_earnings(self):
        d = new_driver()
        a = fuel(d, gallons=10, price_per_gallon=3.0).json
        self.assertEqual(d.get("/drivers/earnings").json["fuel_spend"], 30.0)
        d.delete("/drivers/fuel/%d" % a["id"])
        e = d.get("/drivers/earnings").json
        self.assertEqual((e["fuel_spend"], e["net_after_fuel"]), (0.0, 0.0))


# ======================================================================================================
@NEEDS_CFG
class TestFreight(unittest.TestCase):
    def freight(self, rider, **over):
        b = ride_body(kind="freight", tier="cargo", consent=False, distance_miles=20, item_desc="Two sofas", item_size="large")
        b.update(over)
        r = rider.post("/rides", b)
        self.assertEqual(r.status, 201, r)
        return r.json

    def test_booking_shape_and_quotes(self):
        rider = new_user()
        f = self.freight(rider, passengers=3, recipient_name="Site foreman", recipient_phone="+14155550111", relay=True, stops=[{"address": "Dock 4, Oakland, CA"}])
        self.assertEqual((f["kind"], f["tier"], f["mode"], f["passengers"], f["status"]), ("freight", "cargo", "dropoff", 0, "requested"), "no passengers in a cargo van")
        self.assertEqual((f["item_desc"], f["item_size"], f["recipient_name"], f["leave_with"], f["relay"]), ("Two sofas", "large", "Site foreman", "", False))
        self.assertAlmostEqual(f["fare_estimate"], 70.82, places=2, msg="20 mi cargo plus one stop; no size or relay charge for freight")
        self.assertIsNone(f["pins"])
        self.assertRegex(f["share_token"], r"^[0-9a-f]{16}$")
        self.assertTrue(f["share_phone"])
        self.assertEqual((f["stops_count"], f["consent"]), (1, False))
        q = rider.post("/rides/quote", {"kind": "freight", "distance_miles": 20})
        self.assertEqual((q.status, q.json["tier"], q.json["total"], q.json["est_minutes"], q.json["size_charge"], q.json["relay_charge"]), (200, "cargo", 69.32, 55, 0.0, 0.0))
        h = rider.post("/rides/quote", {"kind": "freight", "mode": "hourly", "duration_hours": 2.5, "stops": 1})
        self.assertEqual((h.json["total"], h.json["hourly_rate"]), (172.75, 67.5))
        plain = self.freight(rider, item_desc="", item_size=None, distance_miles=5)
        self.assertEqual((plain["item_desc"], plain["item_size"], plain["recipient_name"]), ("", "small", ""))

    def test_validation_matches_the_contract(self):
        rider = new_user()
        for body, want in (
            (ride_body(kind="freight", tier="standard", consent=False), 422),
            (ride_body(kind="freight", tier="xl", consent=False), 422),
            (ride_body(kind="ride", tier="cargo"), 422),
            (ride_body(kind="freight", tier="cargo", consent=False, item_size="huge"), 400),
            (ride_body(kind="freight", tier="cargo", consent=False, stops=[{"address": "x"}] * 9), 422),
            (ride_body(kind="freight", tier="cargo", consent=False, item_desc="x" * 121), 422),
            (ride_body(kind="freight", tier="cargo", consent=False, mode="hourly", dropoff_address="", duration_hours=0.5), 422),
            (ride_body(kind="delivery", mode="hourly", dropoff_address="", duration_hours=2, item_desc="x", recipient_name="y"), 422),
            (ride_body(kind="freight", tier="cargo", consent=False, preferences=["chat"]), 422),
            (ride_body(kind="freight", tier="cargo", consent=False, preferences=["fragile", "help_load"]), 201),
        ):
            x = rider.post("/rides", body)
            self.assertEqual(x.status, want, "%s -> %s" % ({k: v for k, v in body.items() if k in ("kind", "tier", "item_size", "mode")}, x))
        # the quote refuses exactly what create refuses
        self.assertEqual(rider.post("/rides/quote", {"kind": "freight", "tier": "standard", "distance_miles": 5}).status, 422)
        self.assertEqual(rider.post("/rides/quote", {"kind": "ride", "tier": "cargo", "distance_miles": 5}).status, 422)

    def test_only_cargo_vehicles_serve_freight(self):
        rider = new_user()
        f = self.freight(rider)
        sedan, van = new_driver(), new_driver(tier="cargo")
        ids = [x["id"] for x in sedan.get("/rides/available").json]
        self.assertNotIn(f["id"], ids, "a sedan never sees a freight job")
        a = sedan.post("/rides/%d/accept" % f["id"])
        self.assertEqual((a.status, a.detail), (409, "Your vehicle does not match this job"))
        listed = [x for x in van.get("/rides/available").json if x["id"] == f["id"]]
        self.assertEqual(len(listed), 1)
        b = listed[0]
        self.assertEqual((b["kind"], b["tier"], b["pickup_address"], b["dropoff_address"], b["item_desc"], b["recipient_name"], b["stops"]),
                         ("freight", "cargo", "San Francisco, CA", "San Francisco, CA", "", "", []))
        self.assertNotIn("pins", b)
        self.assertNotIn("share_token", b)
        # and a van does not take passenger rides
        p = rider.post("/rides", ride_body()).json
        self.assertNotIn(p["id"], [x["id"] for x in van.get("/rides/available").json])
        self.assertEqual(van.post("/rides/%d/accept" % p["id"]).status, 409)
        a2 = van.post("/rides/%d/accept" % f["id"])
        self.assertEqual(a2.status, 200, a2)
        self.assertEqual(a2.json["driver"]["vehicle"]["tier"], "cargo")
        self.assertEqual((a2.json["item_desc"], a2.json["pickup_address"]), ("Two sofas", "500 Mission St, San Francisco, CA"))
        self.assertEqual(sedan.post("/rides/%d/accept" % f["id"]).status, 409, "already taken")

    def test_lifecycle_runs_on_status_not_pins_and_has_no_relay(self):
        rider, van = new_user(), new_driver(tier="cargo")
        f = self.freight(rider)
        rid = f["id"]
        van.post("/rides/%d/accept" % rid)
        arriving(van, rid)
        x = van.post("/rides/%d/pickup" % rid, {"pin": "1234"})
        self.assertEqual((x.status, x.detail), (409, "Pickup PINs are only used for deliveries"))
        self.assertEqual(van.post("/rides/%d/deliver" % rid, {"pin": "1234"}).status, 409)
        off = van.post("/rides/%d/handoff/offer" % rid, {"meet_address": "Somewhere, CA"})
        self.assertEqual((off.status, off.detail), (409, "Relay hand-off was not enabled for this delivery"))
        self.assertEqual(rider.post("/rides/%d/pins/rotate" % rid).status, 409)
        s = van.post("/rides/%d/status" % rid, {"status": "in_progress"})
        self.assertEqual((s.status, s.json["status"]), (200, "in_progress"))
        # stops: the rider adds one (+1.50), the driver marks it reached
        st = rider.post("/rides/%d/stops" % rid, {"address": "Dock 4, Oakland, CA"})
        self.assertEqual((st.status, st.json["fare_estimate"]), (200, 70.82))
        self.assertEqual(van.post("/rides/%d/stops/next" % rid).json["stops_done"], 1)
        ex = van.post("/rides/%d/exception" % rid, {"reason": "Loading dock is closed"})
        self.assertEqual(ex.status, 200)
        done = finish(van, rid)
        self.assertEqual((done["status"], done["final_fare"], done["payment_status"]), ("completed", 70.82, "paid"))
        self.assertEqual([e["type"] for e in done["custody_events"]],
                         ["created", "accepted", "arriving", "started", "stop_added", "stop_reached", "exception", "completed"])
        self.assertEqual(rider.get("/rides/%d/custody" % rid).json["kind"], "freight")
        t = Client().get("/track/" + f["share_token"]).json
        self.assertEqual((t["kind"], t["eta_text"], t["legs_total"], t["leg"], t["flagged"]), ("freight", "Completed", 1, 1, True))
        self.assertEqual((t["driver_first_name"], t["vehicle_summary"]), ("Test", "Silver Toyota Camry"))
        rc = rider.get("/rides/%d/receipt" % rid).json
        self.assertEqual((rc["kind"], rc["fare_total"], rc["leg_count"]), ("freight", 70.82, 1))
        self.assertEqual([l["key"] for l in rc["lines"]], ["base", "distance", "time", "stops", "booking_fee"])
        e = van.get("/drivers/earnings").json
        self.assertEqual((e["jobs_by_kind"]["freight"], e["completed_trips"]), (1, 1))

    def test_hourly_freight_is_billed_by_time_used(self):
        rider, van = new_user(), new_driver(tier="cargo")
        h = rider.post("/rides", ride_body(kind="freight", tier="cargo", consent=False, mode="hourly", dropoff_address="", duration_hours=2)).json
        self.assertEqual((h["fare_estimate"], h["duration_hours"], h["passengers"]), (137.5, 2.0, 0))
        van.post("/rides/%d/accept" % h["id"])
        arriving(van, h["id"])
        van.post("/rides/%d/status" % h["id"], {"status": "in_progress"})
        done = finish(van, h["id"])
        self.assertEqual(done["final_fare"], 70.0, "one hour minimum at 45 x 1.5 plus the booking fee")
        rc = rider.get("/rides/%d/receipt" % h["id"]).json
        self.assertEqual([l["key"] for l in rc["lines"]], ["hourly_actual", "booking_fee"])
        self.assertAlmostEqual(sum(l["amount"] for l in rc["lines"]), rc["fare_total"], places=2)
        self.assertEqual(Client().get("/track/" + h["share_token"]).json["eta_text"], "Completed")

    def test_hourly_freight_in_progress_and_extend(self):
        rider, van = new_user(), new_driver(tier="cargo")
        h = rider.post("/rides", ride_body(kind="freight", tier="cargo", consent=False, mode="hourly", dropoff_address="", duration_hours=2.5, stops=[{"address": "Yard"}])).json
        self.assertEqual(h["fare_estimate"], 172.75)
        van.post("/rides/%d/accept" % h["id"])
        arriving(van, h["id"])
        van.post("/rides/%d/status" % h["id"], {"status": "in_progress"})
        self.assertEqual(Client().get("/track/" + h["share_token"]).json["eta_text"], "In progress")
        ext = rider.post("/rides/%d/extend" % h["id"], {"hours": 1})
        self.assertEqual((ext.status, ext.json["fare_estimate"]), (200, 240.25))

    def test_cancel_and_privacy(self):
        rider, van, other = new_user(), new_driver(tier="cargo"), new_user("both")
        f = self.freight(rider)
        self.assertEqual(other.get("/rides/%d/custody" % f["id"]).status, 404)
        self.assertEqual(other.post("/rides/%d/pins/rotate" % f["id"]).status, 404)
        c = rider.post("/rides/%d/cancel" % f["id"])
        self.assertEqual((c.status, c.json["status"], c.json["final_fare"], c.json["milestone"]), (200, "cancelled", 0.0, "cancelled"))
        t = Client().get("/track/" + f["share_token"]).json
        self.assertEqual((t["eta_text"], t["driver_first_name"]), ("Cancelled", None))
        self.assertEqual(van.post("/rides/%d/accept" % f["id"]).status, 409)

    def test_a_driver_can_add_a_cargo_vehicle_and_serve_both_kinds(self):
        rider = new_user()
        d = new_driver()
        v = d.post("/drivers/vehicles", {"make": "Mercedes", "model": "Sprinter", "year": 2021, "color": "White", "plate": "VAN1", "tier": "cargo"})
        self.assertEqual((v.status, v.json["tier"], v.json["seats"], v.json["is_default"]), (201, "cargo", 2, False))
        f = self.freight(rider)
        a = d.post("/rides/%d/accept" % f["id"])
        self.assertEqual(a.status, 200, a)
        self.assertEqual(a.json["driver"]["vehicle"]["id"], v.json["id"], "the van was snapshotted although the sedan is the default")
        self.assertEqual(d.delete("/drivers/vehicles/%d" % v.json["id"]).status, 409, "in use by a live leg")

    def test_demo_freight_is_driven_by_the_simulated_van(self):
        with server_config(demo_autodispatch_seconds=1, demo_speed=10):
            c = Client()
            c.demo_login("rider")
            f = self.freight(c)
            j = wait_until(lambda: (lambda x: x if x["status"] == "completed" else None)(ride_of(c, f["id"])), 40)
            self.assertIsNotNone(j)
            t = Client().get("/track/" + f["share_token"]).json
        self.assertEqual((j["driver"]["name"], j["final_fare"]), ("Tom Becker", 69.32))
        self.assertEqual((t["driver_first_name"], t["vehicle_summary"], t["eta_text"], t["kind"]), ("Tom", "White Ford Transit cargo van", "Completed", "freight"))
        self.assertEqual([e["type"] for e in j["custody_events"]], ["created", "accepted", "arriving", "started", "completed"])


if __name__ == "__main__":
    unittest.main()

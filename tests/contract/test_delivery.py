"""RideshareB deliveries, custody, relay hand-off, proof of delivery, public tracking and the demo drivers (BE part 2).

Run through tests/run_contract.sh (php -S on 8102 with an isolated RB_DATA_DIR and RB_CONFIG). Tests that move the server clock or change a
config knob use rbclient.server_config(), which rewrites the config file the server re-reads on every request.
"""
import base64
import json
import os
import random
import re
import threading
import time
import unittest
from datetime import datetime, timedelta, timezone

from dlhelpers import (accepted_delivery, arriving, arriving_delivery, book_delivery, data_url, delivery_body, fake_png_header, in_transit_delivery,
                       jpeg_bytes, jpeg_url, jpeg_with_exif, make_png, other_pin, png_url, proof_files, sql, sql_write)
from rbclient import RB_CONFIG, Client, data_dir, new_driver, new_user, ride_body, server_config, wait_until

NEEDS_CFG = unittest.skipUnless(RB_CONFIG, "RB_CONFIG not set (run through tests/run_contract.sh)")
MEET = "Fruitvale BART, Oakland, CA"


def iso_in(seconds):
    return (datetime.now(timezone.utc) + timedelta(seconds=seconds)).strftime("%Y-%m-%dT%H:%M:%S+00:00")


def ride(c, rid):
    r = c.get("/rides/%d" % rid)
    assert r.status == 200, r
    return r.json


def types(j):
    return [e["type"] for e in j["custody_events"]]


def wrong_pins(driver, path, real, n):
    """Send n wrong PINs; returns the list of Resp."""
    bad = other_pin(real)
    return [driver.post(path, {"pin": bad}) for _ in range(n)]


class NoSimHandoff(unittest.TestCase):
    """Class-level setting for suites that open hand-off offers: no simulated driver takes an offer on its own (the demo default is 30 s)."""

    @classmethod
    def setUpClass(cls):
        cls._cm = server_config(demo_handoff_accept_seconds=0)
        cls._cm.__enter__()

    @classmethod
    def tearDownClass(cls):
        cls._cm.__exit__(None, None, None)


# ======================================================================================================
@NEEDS_CFG
class TestPinsAndVisibility(NoSimHandoff):
    def test_pins_for_the_owner_only_and_distinct(self):
        rider = new_user()
        r = book_delivery(rider, relay=True)
        pins = r["pins"]
        self.assertRegex(pins["pickup"], r"^\d{4}$")
        self.assertRegex(pins["delivery"], r"^\d{4}$")
        self.assertNotEqual(pins["pickup"], pins["delivery"])
        self.assertRegex(r["share_token"], r"^[0-9a-f]{16}$")
        self.assertEqual((r["fare_estimate"], r["relay"], r["item_size"], r["leave_with"]), (20.31, True, "small", "recipient"))
        # door deliveries get a pickup PIN only; the photo is the proof
        d = book_delivery(rider, leave_with="door")
        self.assertRegex(d["pins"]["pickup"], r"^\d{4}$")
        self.assertIsNone(d["pins"]["delivery"])
        # plain rides and freight carry no PINs but still have a tracking token
        p = rider.post("/rides", ride_body()).json
        self.assertIsNone(p["pins"])
        self.assertRegex(p["share_token"], r"^[0-9a-f]{16}$")

    def test_distinct_pins_over_many_rides(self):
        for _ in range(3):
            rider = new_user()
            for _ in range(4):
                j = book_delivery(rider, relay=True)
                self.assertEqual(len({j["pins"]["pickup"], j["pins"]["delivery"]}), 2)

    def test_driver_never_sees_pins_or_the_token(self):
        rider, driver, r = arriving_delivery(relay=True)
        rid = r["id"]
        secrets = {r["pins"]["pickup"], r["pins"]["delivery"]}
        views = [ride(driver, rid), driver.get("/rides/driving").json, driver.get("/rides/%d/custody" % rid).json,
                 driver.get("/rides/available").json, driver.get("/rides/handoffs").json]
        driver.post("/rides/%d/pickup" % rid, {"pin": r["pins"]["pickup"]})
        off = driver.post("/rides/%d/handoff/offer" % rid, {"meet_address": MEET})
        views += [off.json, ride(driver, rid)]
        other = new_driver()
        views += [other.get("/rides/handoffs").json, other.get("/rides/%d" % rid).json]
        for v in views:
            blob = json.dumps(v)
            for s in secrets:
                self.assertNotIn('"%s"' % s, blob, "a rider PIN leaked to a driver")
        for v in (views[0], views[5], views[6]):
            self.assertNotIn("pins", v)
            self.assertNotIn("share_token", v)
        for lst in (views[1], views[3], views[4]):
            for item in lst:
                self.assertNotIn("pins", item)
                self.assertNotIn("share_token", item)
        # the hand-off PIN is for the offering driver only: never the rider, never other drivers
        hp = off.json["handoff"]["pin"]
        self.assertRegex(hp, r"^\d{4}$")
        self.assertNotIn(hp, secrets)
        self.assertNotIn("pin", ride(rider, rid)["handoff"])
        self.assertNotIn("pin", other.get("/rides/%d" % rid).json["handoff"])
        self.assertNotIn("pin", other.get("/rides/handoffs").json[0]["handoff"])

    def test_pins_purged_after_completion_and_cancel(self):
        rider, driver, r = in_transit_delivery()
        d = driver.post("/rides/%d/deliver" % r["id"], {"pin": r["pins"]["delivery"]})
        self.assertEqual(d.status, 200)
        self.assertIsNone(ride(rider, r["id"])["pins"])
        rows = sql("SELECT pickup_pin, delivery_pin, handoff_pin FROM rides WHERE id=?", (r["id"],))[0]
        self.assertEqual(rows, {"pickup_pin": None, "delivery_pin": None, "handoff_pin": None})
        c = book_delivery(rider)
        rider.post("/rides/%d/cancel" % c["id"])
        self.assertIsNone(ride(rider, c["id"])["pins"])
        self.assertEqual(sql("SELECT pickup_pin FROM rides WHERE id=?", (c["id"],))[0]["pickup_pin"], None)


# ======================================================================================================
@NEEDS_CFG
class TestPickup(unittest.TestCase):
    def test_pickup_flow_and_gates(self):
        rider, driver, r = accepted_delivery()
        rid = r["id"]
        path = "/rides/%d/pickup" % rid
        # status in_progress/completed are refused for deliveries on /status
        self.assertEqual(driver.post("/rides/%d/status" % rid, {"status": "in_progress"}).detail, "Deliveries must be advanced with the pickup and delivery PIN")
        # not arriving yet
        self.assertEqual(driver.post(path, {"pin": r["pins"]["pickup"]}).status, 409)
        arriving(driver, rid)
        # malformed PINs are 422 and are NOT counted
        for bad in ({}, {"pin": "abc"}, {"pin": "123"}, {"pin": "12345"}, {"pin": 4821}, {"pin": None}, {"pin": ""}):
            x = driver.post(path, bad)
            self.assertEqual((x.status, x.detail), (422, "PIN must be 4 digits"), bad)
        w = driver.post(path, {"pin": other_pin(r["pins"]["pickup"])})
        self.assertEqual((w.status, w.detail), (422, "Incorrect PIN. 4 attempts left."))
        ok = driver.post(path, {"pin": r["pins"]["pickup"]})
        self.assertEqual(ok.status, 200, ok)
        j = ok.json
        self.assertEqual((j["status"], j["milestone"]), ("in_progress", "in_transit"))
        self.assertTrue(j["started_at"])
        ev = [e for e in j["custody_events"] if e["type"] == "pickup_verified"][0]
        self.assertTrue(ev["verified"])
        self.assertEqual(ev["actor_role"], "driver")
        # a second verification is a state conflict
        self.assertEqual(driver.post(path, {"pin": r["pins"]["pickup"]}).status, 409)
        # the delivery PIN does not open the pickup (and vice versa the pickup PIN cannot deliver)
        self.assertEqual(driver.post("/rides/%d/deliver" % rid, {"pin": r["pins"]["pickup"]}).status, 422)

    def test_pickup_only_for_deliveries(self):
        rider, driver = new_user(), new_driver()
        p = rider.post("/rides", ride_body()).json
        driver.post("/rides/%d/accept" % p["id"])
        arriving(driver, p["id"])
        x = driver.post("/rides/%d/pickup" % p["id"], {"pin": "1234"})
        self.assertEqual((x.status, x.detail), (409, "Pickup PINs are only used for deliveries"))
        y = driver.post("/rides/%d/deliver" % p["id"], {"pin": "1234"})
        self.assertEqual(y.status, 409)

    def test_wrong_pin_lockout_and_the_counter_resets_when_the_lock_ends(self):
        rider, driver, r = arriving_delivery()
        path = "/rides/%d/pickup" % r["id"]
        pin = r["pins"]["pickup"]
        rs = wrong_pins(driver, path, pin, 5)
        self.assertEqual([x.status for x in rs], [422, 422, 422, 422, 429])
        self.assertEqual([x.detail for x in rs[:4]], ["Incorrect PIN. %d attempts left." % n if n > 1 else "Incorrect PIN. 1 attempt left." for n in (4, 3, 2, 1)])
        self.assertEqual(rs[4].detail, "Too many wrong PIN attempts. Try again in 10 minutes.")
        self.assertEqual(rs[4].headers["retry-after"], "600")
        # locked: even the right PIN is refused
        locked = driver.post(path, {"pin": pin})
        self.assertEqual(locked.status, 429)
        self.assertTrue(0 < int(locked.headers["retry-after"]) <= 600)
        # 10 minutes later the lock has ended and the counter starts again from zero
        with server_config(now_offset=601):
            w = driver.post(path, {"pin": other_pin(pin)})
            self.assertEqual((w.status, w.detail), (422, "Incorrect PIN. 4 attempts left."), "the counter is clean again after the lock")
            ok = driver.post(path, {"pin": pin})
            self.assertEqual(ok.status, 200)

    def test_a_correct_pin_resets_the_users_counter(self):
        rider, driver, r = arriving_delivery()
        path = "/rides/%d/pickup" % r["id"]
        wrong_pins(driver, path, r["pins"]["pickup"], 3)
        ok = driver.post("/rides/%d/pickup" % r["id"], {"pin": r["pins"]["pickup"]})
        self.assertEqual(ok.status, 200)
        # delivery PIN has its own scope: three wrong tries there do not touch the pickup counters
        d = wrong_pins(driver, "/rides/%d/deliver" % r["id"], r["pins"]["delivery"], 2)
        self.assertEqual([x.detail for x in d], ["Incorrect PIN. 4 attempts left.", "Incorrect PIN. 3 attempts left."])

    def test_lifetime_cap_gives_423_until_the_rider_rotates(self):
        rider, driver, r = arriving_delivery()
        rid = r["id"]
        path = "/rides/%d/pickup" % rid
        pin = r["pins"]["pickup"]
        for k in range(5):           # 5 rounds x 5 wrong tries = 25, each round after the previous lock has ended
            with server_config(now_offset=601 * k):
                rs = wrong_pins(driver, path, pin, 5)
                self.assertEqual([x.status for x in rs], [422, 422, 422, 422, 429], "round %d" % k)
        with server_config(now_offset=601 * 5):
            capped = driver.post(path, {"pin": other_pin(pin)})
            self.assertEqual((capped.status, capped.detail), (423, "Too many wrong PIN attempts on this delivery. Ask the sender for a new PIN."))
            self.assertNotIn("retry-after", capped.headers)
            self.assertEqual(driver.post(path, {"pin": pin}).status, 423, "even the right PIN is refused once the cap is hit")
            # the sender rotates the PIN: that is the only way out of the lifetime lock
            rot = rider.post("/rides/%d/pins/rotate" % rid, {"which": "pickup"})
            self.assertEqual(rot.status, 200)
            new = rot.json["pins"]["pickup"]
            self.assertNotEqual(new, pin)
            self.assertNotEqual(new, rot.json["pins"]["delivery"])
            w = driver.post(path, {"pin": other_pin(new)})
            self.assertEqual((w.status, w.detail), (422, "Incorrect PIN. 4 attempts left."), "rotation clears the counters and locks")
            self.assertEqual(driver.post(path, {"pin": new}).status, 200)

    def test_scheduled_gate_and_demo_advance(self):
        rider, driver = new_user(), new_driver()
        r = rider.post("/rides", delivery_body(scheduled_time=iso_in(3 * 3600))).json
        driver.post("/rides/%d/accept" % r["id"])
        with server_config(now_offset=3600 * 2 + 600):          # T-50 min: arriving is open, pickup is not (T-15 min)
            self.assertEqual(driver.post("/rides/%d/status" % r["id"], {"status": "arriving"}).status, 200)
            g = driver.post("/rides/%d/pickup" % r["id"], {"pin": r["pins"]["pickup"]})
            self.assertEqual((g.status, g.detail), (409, "Too early for this scheduled trip"))
        with server_config(now_offset=3 * 3600 - 600):          # T-10 min
            self.assertEqual(driver.post("/rides/%d/pickup" % r["id"], {"pin": r["pins"]["pickup"]}).status, 200)


# ======================================================================================================
@NEEDS_CFG
class TestRelay(NoSimHandoff):
    def test_full_delivery_with_relay_between_two_drivers(self):
        rider = new_user(phone="+14155550100")
        A, B = new_driver(), new_driver()
        r = book_delivery(rider, relay=True, notes="Gate code 4455")
        rid = r["id"]
        self.assertEqual(r["fare_estimate"], 20.31)
        self.assertIn("relay", [ln["key"] for ln in json.loads(json.dumps(rider.get("/rides/%d/receipt" % rid).json["lines"]))])
        # a relay hand-off cannot be offered before pickup
        self.assertEqual(A.post("/rides/%d/handoff/offer" % rid, {"meet_address": MEET}).status, 404, "A has no leg yet")
        self.assertEqual(A.post("/rides/%d/accept" % rid).status, 200)
        arriving(A, rid)
        early = A.post("/rides/%d/handoff/offer" % rid, {"meet_address": MEET})
        self.assertEqual((early.status, early.detail), (409, "The delivery must be in progress to hand off"))
        self.assertEqual(A.post("/rides/%d/pickup" % rid, {"pin": r["pins"]["pickup"]}).status, 200)

        # offer: validation, then success returns the PIN to the offering driver only
        self.assertEqual(A.post("/rides/%d/handoff/offer" % rid, {}).status, 422)
        self.assertEqual(A.post("/rides/%d/handoff/offer" % rid, {"meet_address": "x" * 201}).status, 422)
        self.assertEqual(rider.post("/rides/%d/handoff/offer" % rid, {"meet_address": MEET}).status, 403)
        self.assertEqual(B.post("/rides/%d/handoff/offer" % rid, {"meet_address": MEET}).status, 404)
        off = A.post("/rides/%d/handoff/offer" % rid, {"meet_address": MEET, "note": "Blue door"})
        self.assertEqual(off.status, 200, off)
        h = off.json["handoff"]
        self.assertEqual((h["open"], h["meet_address"], h["note"], h["offered_by_id"]), (True, MEET, "Blue door", A.user["id"]))
        self.assertRegex(h["pin"], r"^\d{4}$")
        self.assertNotIn(h["pin"], (r["pins"]["pickup"], r["pins"]["delivery"]))
        self.assertTrue(off.json["handoff_open"])
        again = A.post("/rides/%d/handoff/offer" % rid, {"meet_address": MEET})
        self.assertEqual((again.status, again.detail), (409, "A hand-off offer is already open"))
        self.assertNotIn("pin", ride(rider, rid)["handoff"])
        self.assertEqual(ride(rider, rid)["pickup_address"], "500 Mission St, San Francisco, CA")

        # the offer list for another driver: coarse, no PIN, exact meet address only
        hl = [x for x in B.get("/rides/handoffs").json if x["id"] == rid]
        self.assertEqual(len(hl), 1)
        o = hl[0]
        self.assertEqual(o["handoff"], {"open": True, "meet_address": MEET, "note": "Blue door", "offered_at": h["offered_at"], "offered_by_id": A.user["id"]})
        self.assertEqual((o["pickup_address"], o["dropoff_address"]), ("San Francisco, CA", "Oakland, CA"))
        self.assertEqual((o["item_desc"], o["recipient_name"], o["recipient_phone"], o["notes"], o["handoff_instructions"]), ("", "", "", "", ""))
        self.assertEqual((o["legs"], o["custody_events"], o["driver"], o["driver_id"]), ([], [], None, None))
        self.assertEqual(o["rider"]["name"], "Test", "first name only")
        self.assertNotIn("phone", o["rider"])
        self.assertFalse(any(x["id"] == rid for x in A.get("/rides/handoffs").json), "the custodian does not see their own offer")

        # accepting: bad PIN shape and wrong PIN are 422, the rider and the custodian are refused
        path = "/rides/%d/handoff/accept" % rid
        self.assertEqual(B.post(path, {"pin": "12"}).detail, "PIN must be 4 digits")
        w = B.post(path, {"pin": other_pin(h["pin"])})
        self.assertEqual((w.status, w.detail), (422, "Incorrect PIN. 4 attempts left."))
        self.assertEqual(rider.post(path, {"pin": h["pin"]}).status, 403)
        self.assertEqual(A.post(path, {"pin": h["pin"]}).status, 403)
        ok = B.post(path, {"pin": h["pin"]})
        self.assertEqual(ok.status, 200, ok)
        j = ok.json
        self.assertEqual((j["status"], j["driver_id"], j["custodian_id"], j["handoff"], j["handoff_open"]), ("in_progress", B.user["id"], B.user["id"], None, False))
        self.assertEqual([(l["seq"], l["status"], l["driver_id"]) for l in j["legs"]], [(1, "handed_off", A.user["id"]), (2, "active", B.user["id"])])
        # leg-scoped addresses for the second driver: pickup is an area, the drop-off and the meet point are exact
        self.assertEqual((j["pickup_address"], j["dropoff_address"]), ("San Francisco, CA", "2100 Webster St, Oakland, CA"))
        self.assertEqual((j["legs"][0]["from"], j["legs"][0]["to"]), ("San Francisco, CA", "Oakland, CA"))
        self.assertEqual((j["legs"][1]["from"], j["legs"][1]["to"]), (MEET, "2100 Webster St, Oakland, CA"))
        self.assertEqual((j["recipient_name"], j["handoff_instructions"], j["notes"]), ("Sam Lee", "Ring twice", "Gate code 4455"))
        self.assertEqual(j["driver"]["id"], B.user["id"])
        self.assertEqual(j["driver"]["vehicle"]["id"], B.vehicle["id"])
        ev = [e for e in j["custody_events"] if e["type"] == "handoff_accepted"][0]
        self.assertTrue(ev["verified"])
        self.assertEqual(ev["actor_id"], B.user["id"])

        # the first driver keeps read access, sees the pickup but only the area of the drop-off, and has no contact data any more
        ja = ride(A, rid)
        self.assertEqual((ja["pickup_address"], ja["dropoff_address"]), ("500 Mission St, San Francisco, CA", "Oakland, CA"))
        self.assertEqual((ja["legs"][0]["from"], ja["legs"][0]["to"]), ("500 Mission St, San Francisco, CA", MEET))
        self.assertEqual((ja["legs"][1]["from"], ja["legs"][1]["to"]), ("Oakland, CA", "Oakland, CA"))
        self.assertEqual((ja["recipient_name"], ja["recipient_phone"], ja["notes"], ja["handoff_instructions"]), ("", "", "", ""))
        self.assertEqual(ja["rider"]["phone"], "")
        self.assertEqual(A.get("/rides/driving?scope=live").json, [])
        self.assertIn(rid, [x["id"] for x in A.get("/rides/driving?scope=past").json])
        self.assertIn(rid, [x["id"] for x in B.get("/rides/driving?scope=live").json])
        # at most one hand-off and at most 2 legs; the first driver can no longer act
        self.assertEqual(B.post("/rides/%d/handoff/offer" % rid, {"meet_address": MEET}).detail, "This delivery was already handed off once")
        for method_path, body in (("deliver", {"pin": r["pins"]["delivery"]}), ("exception", {"reason": "flat tyre"}), ("handoff/offer", {"meet_address": MEET}),
                                  ("handoff/cancel", {}), ("pickup", {"pin": r["pins"]["pickup"]})):
            self.assertEqual(A.post("/rides/%d/%s" % (rid, method_path), body).status, 403, method_path)
        self.assertEqual(A.post("/rides/%d/status" % rid, {"status": "completed"}).status, 403)

        # delivery by the second driver only, with the delivery PIN
        dp = "/rides/%d/deliver" % rid
        self.assertEqual(B.post(dp, {}).detail, "PIN must be 4 digits")
        self.assertEqual(B.post(dp, {"pin": r["pins"]["pickup"]}).status, 422)
        done = B.post(dp, {"pin": r["pins"]["delivery"], "note": "Left with Sam"})
        self.assertEqual(done.status, 200, done)
        d = done.json
        self.assertEqual((d["status"], d["milestone"], d["final_fare"], d["payment_status"], d["has_proof"]), ("completed", "delivered", 20.31, "paid", False),
                         "no fare uplift for the relay and a cash delivery is paid at once")
        self.assertEqual([(l["seq"], l["status"]) for l in d["legs"]], [(1, "handed_off"), (2, "completed")])
        self.assertEqual(types(d), ["created", "accepted", "arriving", "pickup_verified", "handoff_offered", "handoff_accepted", "delivered"])
        last = d["custody_events"][-1]
        self.assertEqual((last["verified"], last["note"], last["actor_id"]), (True, "Left with Sam", B.user["id"]))
        self.assertEqual([e["verified"] for e in d["custody_events"]], [False, False, False, True, False, True, True])
        self.assertEqual(sorted(e["id"] for e in d["custody_events"]), [e["id"] for e in d["custody_events"]])
        self.assertIsNone(ride(rider, rid)["pins"])
        # the timeline is readable by the rider and both drivers
        for who in (rider, A, B):
            c = who.get("/rides/%d/custody" % rid)
            self.assertEqual(c.status, 200)
            self.assertEqual((c.json["ride_id"], c.json["kind"], c.json["status"], c.json["custodian_id"], c.json["custodian_name"]),
                             (rid, "delivery", "completed", B.user["id"], B.user["name"]))
            self.assertEqual(len(c.json["legs"]), 2)
            self.assertEqual(len(c.json["events"]), 7)
        # a relay delivery's fare is split equally between the two legs in the earnings
        for who in (A, B):
            e = who.get("/drivers/earnings").json
            self.assertEqual((e["completed_trips"], e["paid_trips"], e["jobs_by_kind"]["delivery"]), (1, 1, 1))
            self.assertAlmostEqual(e["gross"], 10.155, delta=0.006)
        # the receipt shows both legs
        rc = rider.get("/rides/%d/receipt" % rid).json
        self.assertEqual((rc["leg_count"], rc["fare_total"], rc["final"]), (2, 20.31, True))

    def test_relay_must_be_enabled_and_offers_can_be_withdrawn(self):
        rider, A, r = in_transit_delivery(relay=False)
        x = A.post("/rides/%d/handoff/offer" % r["id"], {"meet_address": MEET})
        self.assertEqual((x.status, x.detail), (409, "Relay hand-off was not enabled for this delivery"))
        self.assertEqual(A.post("/rides/%d/handoff/cancel" % r["id"]).status, 409)
        rider, A, r = in_transit_delivery(relay=True)
        rid = r["id"]
        B = new_driver()
        c0 = A.post("/rides/%d/handoff/cancel" % rid)
        self.assertEqual((c0.status, c0.detail), (409, "There is no open hand-off offer"))
        o1 = A.post("/rides/%d/handoff/offer" % rid, {"meet_address": MEET}).json["handoff"]["pin"]
        self.assertEqual(B.post("/rides/%d/handoff/cancel" % rid).status, 404, "only the custodian can withdraw")
        self.assertEqual(rider.post("/rides/%d/handoff/cancel" % rid).status, 403)
        w = A.post("/rides/%d/handoff/cancel" % rid)
        self.assertEqual(w.status, 200)
        self.assertEqual((w.json["handoff"], w.json["handoff_open"]), (None, False))
        self.assertIn("handoff_cancelled", types(w.json))
        gone = B.post("/rides/%d/handoff/accept" % rid, {"pin": o1})
        self.assertEqual(gone.status, 404, "a withdrawn offer is invisible")
        self.assertFalse(any(x["id"] == rid for x in B.get("/rides/handoffs").json))
        self.assertEqual(B.get("/rides/%d" % rid).status, 404)
        o2 = A.post("/rides/%d/handoff/offer" % rid, {"meet_address": MEET}).json["handoff"]["pin"]
        # the old PIN is dead and a failure on it does not carry over
        self.assertEqual(B.post("/rides/%d/handoff/accept" % rid, {"pin": o1 if o1 != o2 else other_pin(o2)}).status, 422)
        self.assertEqual(B.post("/rides/%d/handoff/accept" % rid, {"pin": o2}).status, 200)

    def test_who_may_accept_a_hand_off(self):
        rider, A, r = in_transit_delivery(relay=True)
        rid = r["id"]
        pin = A.post("/rides/%d/handoff/offer" % rid, {"meet_address": MEET}).json["handoff"]["pin"]
        path = "/rides/%d/handoff/accept" % rid
        offline = new_driver(online=False)
        self.assertEqual(offline.post(path, {"pin": pin}).status, 404, "offline drivers cannot see the offer")
        self.assertEqual(offline.get("/rides/handoffs").json, [])
        cargo = new_driver(tier="cargo")
        self.assertEqual(cargo.post(path, {"pin": pin}).status, 404, "a van does not serve a standard delivery")
        noveh = new_user("driver")
        self.assertEqual(noveh.post(path, {"pin": pin}).status, 404)
        rideronly = new_user()
        self.assertEqual(rideronly.post(path, {"pin": pin}).status, 403)
        self.assertEqual(Client().post(path, {"pin": pin}).status, 401)
        demo = Client()
        demo.demo_login("driver")
        demo.post("/drivers/online", {"is_online": True, "lat": 37.77, "lng": -122.42})
        self.assertEqual(demo.post(path, {"pin": pin}).status, 404, "other partitions never see the offer")
        # a driver with a live job of their own cannot take it
        busy = new_driver()
        other_rider = new_user()
        j = other_rider.post("/rides", ride_body()).json
        self.assertEqual(busy.post("/rides/%d/accept" % j["id"]).status, 200)
        bb = busy.post(path, {"pin": pin})
        self.assertEqual((bb.status, bb.detail), (409, "Finish your current job first"))
        # a stale heartbeat makes the offer invisible
        stale = new_driver()
        with server_config(now_offset=400, demo_handoff_accept_seconds=0):      # 0 = no simulated driver takes the offer
            self.assertEqual(stale.post(path, {"pin": pin}).status, 404)
        free = new_driver()
        self.assertEqual(free.post(path, {"pin": pin}).status, 200)

    def test_wrong_pin_lock_for_the_accepter_and_per_offer_cap_of_30(self):
        rider, A, r = in_transit_delivery(relay=True)
        rid = r["id"]
        path = "/rides/%d/handoff/accept" % rid
        pin = A.post("/rides/%d/handoff/offer" % rid, {"meet_address": MEET}).json["handoff"]["pin"]
        drivers = [new_driver() for _ in range(6)]
        first = wrong_pins(drivers[0], path, pin, 5)
        self.assertEqual([x.status for x in first], [422, 422, 422, 422, 429])
        self.assertEqual(drivers[0].post(path, {"pin": pin}).status, 429, "the locked driver is refused even with the right PIN")
        # five more drivers x five wrong tries: 30 in total on this offer
        for d in drivers[1:5]:
            wrong_pins(d, path, pin, 5)
        self.assertTrue(ride(A, rid)["handoff_open"], "25 failures do not withdraw the offer yet")
        last = wrong_pins(drivers[5], path, pin, 5)
        self.assertEqual(last[4].status, 429)
        j = ride(A, rid)
        self.assertEqual((j["handoff_open"], j["handoff"]), (False, None), "the 30th wrong try withdraws the offer")
        withdrawn = [e for e in j["custody_events"] if e["type"] == "handoff_cancelled"]
        self.assertEqual([e["note"] for e in withdrawn], ["Too many wrong PIN attempts"])
        self.assertEqual(withdrawn[0]["actor_role"], "system")
        self.assertEqual(drivers[0].post(path, {"pin": pin}).status, 404)
        # a new offer starts clean: new PIN, and the previously locked driver gets a fresh counter
        pin2 = A.post("/rides/%d/handoff/offer" % rid, {"meet_address": MEET}).json["handoff"]["pin"]
        w = drivers[0].post(path, {"pin": other_pin(pin2)})
        self.assertEqual((w.status, w.detail), (422, "Incorrect PIN. 4 attempts left."))
        self.assertEqual(drivers[0].post(path, {"pin": pin2}).status, 200)

    def test_deliver_races_hand_off_accept_exactly_one_wins(self):
        for _ in range(3):
            rider, A, r = in_transit_delivery(relay=True)
            rid = r["id"]
            B = new_driver()
            pin = A.post("/rides/%d/handoff/offer" % rid, {"meet_address": MEET}).json["handoff"]["pin"]
            out = {}
            barrier = threading.Barrier(2)

            def deliver():
                barrier.wait()
                out["deliver"] = A.post("/rides/%d/deliver" % rid, {"pin": r["pins"]["delivery"]})

            def accept():
                barrier.wait()
                out["accept"] = B.post("/rides/%d/handoff/accept" % rid, {"pin": pin})

            ts = [threading.Thread(target=deliver), threading.Thread(target=accept)]
            [t.start() for t in ts]
            [t.join() for t in ts]
            codes = (out["deliver"].status, out["accept"].status)
            self.assertEqual(sorted(c == 200 for c in codes), [False, True], codes)
            self.assertTrue(all(c < 500 for c in codes), codes)
            j = ride(rider, rid)
            if out["deliver"].status == 200:
                self.assertEqual((j["status"], len(j["legs"])), ("completed", 1))
                self.assertIn(out["accept"].status, (404, 409))
            else:
                self.assertEqual((j["status"], len(j["legs"]), j["driver_id"]), ("in_progress", 2, B.user["id"]))
                self.assertIn(out["deliver"].status, (403, 409))
            self.assertEqual(types(j).count("delivered"), 1 if j["status"] == "completed" else 0)

    def test_two_drivers_accepting_the_same_offer_one_wins(self):
        rider, A, r = in_transit_delivery(relay=True)
        rid = r["id"]
        pin = A.post("/rides/%d/handoff/offer" % rid, {"meet_address": MEET}).json["handoff"]["pin"]
        B, C = new_driver(), new_driver()
        out = []
        barrier = threading.Barrier(2)

        def go(d):
            barrier.wait()
            out.append(d.post("/rides/%d/handoff/accept" % rid, {"pin": pin}))

        ts = [threading.Thread(target=go, args=(d,)) for d in (B, C)]
        [t.start() for t in ts]
        [t.join() for t in ts]
        self.assertEqual(sorted(x.status for x in out)[0], 200)
        self.assertEqual(len([x for x in out if x.status == 200]), 1, out)
        self.assertTrue(all(x.status < 500 for x in out))
        self.assertEqual(len(ride(rider, rid)["legs"]), 2)

    def test_driver_cancel_after_hand_off_cancels_for_good_and_closes_offers(self):
        rider, A, r = in_transit_delivery(relay=True)
        rid = r["id"]
        A.post("/rides/%d/handoff/offer" % rid, {"meet_address": MEET})
        c = A.post("/rides/%d/cancel" % rid, {"reason": "vehicle broke down"})
        self.assertEqual(c.status, 200)
        self.assertEqual((c.json["status"], c.json["handoff"], c.json["final_fare"]), ("cancelled", None, 0.0))
        self.assertIsNone(sql("SELECT handoff_pin FROM rides WHERE id=?", (rid,))[0]["handoff_pin"])


# ======================================================================================================
@NEEDS_CFG
class TestDeliverAndProof(unittest.TestCase):
    def test_recipient_delivery_with_optional_photo_and_note(self):
        rider, driver, r = in_transit_delivery()
        rid = r["id"]
        before = proof_files()
        wrong = driver.post("/rides/%d/deliver" % rid, {"pin": other_pin(r["pins"]["delivery"]), "photo": jpeg_url()})
        self.assertEqual((wrong.status, wrong.detail), (422, "Incorrect PIN. 4 attempts left."))
        self.assertEqual(proof_files(), before, "a wrong PIN stores nothing")
        ok = driver.post("/rides/%d/deliver" % rid, {"pin": r["pins"]["delivery"], "photo": jpeg_url(), "note": "Handed over"})
        self.assertEqual(ok.status, 200, ok)
        self.assertTrue(ok.json["has_proof"])
        e = ok.json["custody_events"][-1]
        self.assertEqual((e["type"], e["verified"], e["note"]), ("delivered", True, "Handed over"))
        self.assertEqual(len(proof_files()), len(before) + 1)
        for who in (rider, driver):
            p = who.get("/rides/%d/proof" % rid)
            self.assertEqual(p.status, 200)
            self.assertEqual(p.headers["content-type"], "image/jpeg")
            self.assertEqual(p.headers["cache-control"], "private, no-store")
            self.assertEqual(p.headers["x-content-type-options"], "nosniff")
            self.assertEqual(p.raw[:2], b"\xff\xd8")
        # finished: a second delivery is a state conflict
        again = driver.post("/rides/%d/deliver" % rid, {"pin": r["pins"]["delivery"]})
        self.assertEqual(again.status, 409)

    def test_door_delivery_needs_a_photo_not_a_pin(self):
        rider, driver, r = in_transit_delivery(leave_with="door")
        rid = r["id"]
        self.assertIsNone(r["pins"]["delivery"])
        np = driver.post("/rides/%d/deliver" % rid, {})
        self.assertEqual((np.status, np.detail), (422, "A proof photo is required when leaving at the door"))
        self.assertEqual(driver.post("/rides/%d/deliver" % rid, {"pin": "1234"}).status, 422, "a PIN is no substitute for the photo")
        self.assertEqual(rider.get("/rides/%d/proof" % rid).status, 404, "nothing stored yet")
        self.assertEqual(rider.post("/rides/%d/pins/rotate" % rid, {"which": "delivery"}).status, 409)
        ok = driver.post("/rides/%d/deliver" % rid, {"photo": png_url(w=40, h=24), "note": "On the porch"})
        self.assertEqual(ok.status, 200, ok)
        j = ok.json
        self.assertEqual((j["status"], j["has_proof"], j["final_fare"]), ("completed", True, 18.31))
        e = j["custody_events"][-1]
        self.assertEqual((e["type"], e["verified"], e["note"]), ("delivered", False, "On the porch"))
        p = rider.get("/rides/%d/proof" % rid)
        self.assertEqual((p.status, p.headers["content-type"]), (200, "image/png"))
        self.assertEqual(p.raw[:8], b"\x89PNG\r\n\x1a\n")

    def test_proof_endpoint_access_and_traversal(self):
        rider, driver, r = in_transit_delivery(leave_with="door")
        rid = r["id"]
        driver.post("/rides/%d/deliver" % rid, {"photo": jpeg_url()})
        stranger, other_driver = new_user("both"), new_driver()
        self.assertEqual(stranger.get("/rides/%d/proof" % rid).status, 404)
        self.assertEqual(other_driver.get("/rides/%d/proof" % rid).status, 404)
        self.assertEqual(Client().get("/rides/%d/proof" % rid).status, 401)
        for bad in ("/rides/%d/proof/../../secret.key" % rid, "/rides/../proof", "/rides/%d/proof%%2F..%%2F..%%2Fsecret.key" % rid):
            self.assertIn(rider.get(bad).status, (404, 405))
        # a corrupted proof_file value can never become a path
        name = sql("SELECT proof_file FROM rides WHERE id=?", (rid,))[0]["proof_file"]
        self.assertRegex(name, r"^%d-[0-9a-f]{16}\.jpg$" % rid)
        sql_write("UPDATE rides SET proof_file=? WHERE id=?", ("../secret.key", rid))
        self.assertEqual(rider.get("/rides/%d/proof" % rid).status, 404)
        sql_write("UPDATE rides SET proof_file=? WHERE id=?", ("%d-%s.jpg" % (rid + 1, "0" * 16), rid))
        self.assertEqual(rider.get("/rides/%d/proof" % rid).status, 404)
        sql_write("UPDATE rides SET proof_file=? WHERE id=?", (name, rid))
        self.assertEqual(rider.get("/rides/%d/proof" % rid).status, 200)
        # the stored file is not reachable through the web (it lives in the data directory, not the docroot)
        self.assertEqual(Client().get("/proof/" + name).status, 404)
        os.remove(os.path.join(data_dir(), "proof", name))
        self.assertEqual(rider.get("/rides/%d/proof" % rid).status, 404, "a purged file is simply gone")

    def test_exif_and_gps_are_stripped_from_jpegs(self):
        rider, driver, r = in_transit_delivery(leave_with="door")
        raw = jpeg_with_exif()
        self.assertIn(b"GPSLATITUDE", raw)
        ok = driver.post("/rides/%d/deliver" % r["id"], {"photo": data_url(raw)})
        self.assertEqual(ok.status, 200, ok)
        got = rider.get("/rides/%d/proof" % r["id"]).raw
        self.assertEqual(got[:2], b"\xff\xd8")
        self.assertNotIn(b"Exif", got)
        self.assertNotIn(b"GPSLATITUDE", got)
        self.assertEqual(got[-2:], b"\xff\xd9")
        self.assertEqual(len(got), len(jpeg_bytes()), "only the metadata segment was removed")

    def test_photo_validation(self):
        rider, driver, r = in_transit_delivery(leave_with="door")
        rid = r["id"]
        before = proof_files()
        path = "/rides/%d/deliver" % rid
        b64 = base64.b64encode
        cases = {
            "not a string": 12345,
            "plain text": "hello",
            "gif prefix": "data:image/gif;base64," + b64(b"GIF89a" + b"\0" * 40).decode(),
            "svg prefix": "data:image/svg+xml;base64," + b64(b"<svg xmlns='http://www.w3.org/2000/svg'/>").decode(),
            "no prefix": b64(jpeg_bytes()).decode(),
            "empty payload": "data:image/jpeg;base64,",
            "bad base64": "data:image/jpeg;base64,@@@@not*base64@@@@",
            "text labelled jpeg": "data:image/jpeg;base64," + b64(b"<?php echo 1; ?>" * 20).decode(),
            "text labelled png": "data:image/png;base64," + b64(b"not a picture at all" * 20).decode(),
            "html labelled png": "data:image/png;base64," + b64(b"<html><script>alert(1)</script></html>").decode(),
            "too small": png_url(w=8, h=8),
            "too thin": png_url(w=15, h=40),
            "too wide": data_url(fake_png_header(9000, 40), "image/png"),
            "too tall": data_url(fake_png_header(40, 8001), "image/png"),
            "oversize": data_url(make_png(32, 32, pad_to=409601), "image/png"),
        }
        for name, photo in cases.items():
            x = driver.post(path, {"photo": photo})
            self.assertEqual(x.status, 422, "%s -> %s" % (name, x))
            self.assertEqual(x.json.get("field"), "photo", name)
        self.assertEqual(proof_files(), before)
        self.assertEqual(ride(rider, rid)["status"], "in_progress")
        # boundaries that are accepted: exactly 400 KB, exactly 16x16 and 8000 wide
        edge = driver.post(path, {"photo": data_url(make_png(16, 16, pad_to=409600), "image/png")})
        self.assertEqual(edge.status, 200, edge)
        self.assertEqual(len(rider.get("/rides/%d/proof" % rid).raw), 409600)

    def test_photo_type_comes_from_the_bytes_not_the_label(self):
        rider, driver, r = in_transit_delivery(leave_with="door")
        ok = driver.post("/rides/%d/deliver" % r["id"], {"photo": data_url(make_png(24, 24), "image/jpeg")})
        self.assertEqual(ok.status, 200, ok)
        p = rider.get("/rides/%d/proof" % r["id"])
        self.assertEqual((p.headers["content-type"], p.raw[:4]), ("image/png", b"\x89PNG"))
        self.assertTrue(sql("SELECT proof_file FROM rides WHERE id=?", (r["id"],))[0]["proof_file"].endswith(".png"))

    def test_oversized_body_is_413_and_requires_auth_first(self):
        rider, driver, r = in_transit_delivery(leave_with="door")
        huge = "data:image/jpeg;base64," + "A" * 800000
        x = driver.post("/rides/%d/deliver" % r["id"], {"photo": huge})
        self.assertEqual(x.status, 413)
        self.assertEqual(Client().post("/rides/%d/deliver" % r["id"], {"photo": huge}).status, 401)
        # a 400 KB photo fits in the larger deliver limit (other endpoints keep 64 KB)
        big = data_url(make_png(32, 32, pad_to=300000), "image/png")
        self.assertGreater(len(big), 65536)
        self.assertEqual(driver.post("/rides/%d/deliver" % r["id"], {"photo": big}).status, 200)
        y = driver.post("/rides/%d/exception" % r["id"], {"reason": "x" * 70000})
        self.assertEqual(y.status, 413)

    def run_housekeeping(self):
        sql_write("UPDATE meta SET v='0' WHERE k='last_housekeeping'")
        Client().get("/health")

    def test_proofs_are_purged_after_30_days_and_after_24_hours_for_demo_accounts(self):
        rider, driver, r = in_transit_delivery(leave_with="door")
        driver.post("/rides/%d/deliver" % r["id"], {"photo": jpeg_url()})
        c = Client()
        c.demo_login("rider")
        dd = Client()
        dd.demo_login("driver", pair=c.pair)
        dd.post("/drivers/online", {"is_online": True, "lat": 37.77, "lng": -122.42})
        dr = book_delivery(c, leave_with="door")
        dd.post("/rides/%d/accept" % dr["id"])
        arriving(dd, dr["id"])
        dd.post("/rides/%d/pickup" % dr["id"], {"pin": dr["pins"]["pickup"]})
        self.assertEqual(dd.post("/rides/%d/deliver" % dr["id"], {"photo": png_url()}).status, 200)
        names = {x["id"]: x["proof_file"] for x in sql("SELECT id, proof_file FROM rides WHERE id IN (?,?)", (r["id"], dr["id"]))}
        for n in names.values():
            self.assertTrue(os.path.isfile(os.path.join(data_dir(), "proof", n)))
        # nothing is purged early: 29 days for a real account, 23 hours for a demo pair
        now = int(time.time())
        sql_write("UPDATE rides SET completed_at=? WHERE id=?", (now - 29 * 86400, r["id"]))
        sql_write("UPDATE rides SET completed_at=? WHERE id=?", (now - 23 * 3600, dr["id"]))
        self.run_housekeeping()
        time.sleep(1.0)
        for n in names.values():
            self.assertTrue(os.path.isfile(os.path.join(data_dir(), "proof", n)))
        sql_write("UPDATE rides SET completed_at=? WHERE id=?", (now - 31 * 86400, r["id"]))
        sql_write("UPDATE rides SET completed_at=? WHERE id=?", (now - 25 * 3600, dr["id"]))
        self.run_housekeeping()
        gone = wait_until(lambda: not any(os.path.isfile(os.path.join(data_dir(), "proof", n)) for n in names.values()), 10)
        self.assertTrue(gone, "both proof files should have been deleted")
        self.assertEqual(rider.get("/rides/%d/proof" % r["id"]).status, 404)
        self.assertFalse(ride(rider, r["id"])["has_proof"])
        self.assertFalse(ride(c, dr["id"])["has_proof"])

    def test_account_deletion_erases_the_proof_and_the_hand_off_text(self):
        rider = new_user(password="password123")
        _, driver, r = in_transit_delivery(rider=rider, leave_with="door")
        self.assertEqual(driver.post("/rides/%d/deliver" % r["id"], {"photo": jpeg_url()}).status, 200)
        name = sql("SELECT proof_file FROM rides WHERE id=?", (r["id"],))[0]["proof_file"]
        self.assertTrue(os.path.isfile(os.path.join(data_dir(), "proof", name)))
        self.assertEqual(rider.delete("/auth/me", {"password": "password123"}).status, 200)
        self.assertFalse(os.path.exists(os.path.join(data_dir(), "proof", name)))
        self.assertEqual(driver.get("/rides/%d/proof" % r["id"]).status, 404)
        self.assertEqual(Client().get("/track/" + r["share_token"]).status, 404)
        # a driver who deleted their account leaves no hand-off text behind
        A2 = new_driver(password="password123")
        rider3, _, r3 = in_transit_delivery(driver=A2, relay=True)
        A2.post("/rides/%d/handoff/offer" % r3["id"], {"meet_address": "Secret place, Oakland, CA", "note": "private note"})
        self.assertEqual(A2.delete("/auth/me", {"password": "password123", "cancel_active": True}).status, 200)
        row = sql("SELECT handoff_open, handoff_note, handoff_meet_address, handoff_pin FROM rides WHERE id=?", (r3["id"],))[0]
        self.assertEqual((row["handoff_open"], row["handoff_note"], row["handoff_meet_address"], row["handoff_pin"]), (0, "", "", None))

    def test_storage_quotas(self):
        driver = new_driver()
        # per driver: 200 MB of earlier proofs fills the allowance (an earlier delivery of this driver is made to hold them)
        _, _, prev = in_transit_delivery(driver=driver, leave_with="door")
        self.assertEqual(driver.post("/rides/%d/deliver" % prev["id"], {"photo": jpeg_url()}).status, 200)
        rider, _, r = in_transit_delivery(driver=driver, leave_with="door")
        path = "/rides/%d/deliver" % r["id"]
        sql_write("UPDATE rides SET proof_bytes=? WHERE id=?", (209715200 - 100, prev["id"]))
        full = driver.post(path, {"photo": jpeg_url()})
        self.assertEqual((full.status, full.detail), (422, "Photo storage is full"))
        sql_write("UPDATE rides SET proof_bytes=0 WHERE id=?", (prev["id"],))
        # global: the configured quota (MB)
        with server_config(proof_quota_mb=0):
            g = driver.post(path, {"photo": jpeg_url()})
            self.assertEqual((g.status, g.detail), (422, "Photo storage is full"))
        self.assertEqual(ride(rider, r["id"])["status"], "in_progress")
        self.assertEqual(driver.post(path, {"photo": jpeg_url()}).status, 200)

    def test_deliver_gates(self):
        rider, driver = new_user(), new_driver()
        r = book_delivery(rider)
        rid = r["id"]
        driver.post("/rides/%d/accept" % rid)
        self.assertEqual(driver.post("/rides/%d/deliver" % rid, {"pin": r["pins"]["delivery"]}).status, 409, "not in progress yet")
        arriving(driver, rid)
        self.assertEqual(driver.post("/rides/%d/deliver" % rid, {"pin": r["pins"]["delivery"]}).status, 409)
        driver.post("/rides/%d/pickup" % rid, {"pin": r["pins"]["pickup"]})
        self.assertEqual(driver.post("/rides/%d/deliver" % rid, {"pin": r["pins"]["delivery"], "note": "x" * 201}).status, 422)
        self.assertEqual(driver.post("/rides/%d/deliver" % rid, {"pin": r["pins"]["delivery"], "note": 5}).status, 422)

    def test_delivery_pin_lock_and_lifetime_cap(self):
        rider, driver, r = in_transit_delivery()
        rid = r["id"]
        path = "/rides/%d/deliver" % rid
        pin = r["pins"]["delivery"]
        rs = wrong_pins(driver, path, pin, 5)
        self.assertEqual([x.status for x in rs], [422, 422, 422, 422, 429])
        self.assertEqual(driver.post(path, {"pin": pin}).status, 429)
        for k in range(1, 5):
            with server_config(now_offset=601 * k):
                self.assertEqual([x.status for x in wrong_pins(driver, path, pin, 5)], [422, 422, 422, 422, 429])
        with server_config(now_offset=601 * 5):
            self.assertEqual(driver.post(path, {"pin": pin}).status, 423)
            rot = rider.post("/rides/%d/pins/rotate" % rid, {"which": "delivery"})
            self.assertEqual(rot.status, 200)
            self.assertNotEqual(rot.json["pins"]["delivery"], pin)
            self.assertEqual(rot.json["pins"]["pickup"], r["pins"]["pickup"], "only the delivery PIN was rotated")
            self.assertEqual(driver.post(path, {"pin": rot.json["pins"]["delivery"]}).status, 200)

    def test_cash_is_paid_and_a_handle_method_stays_pending(self):
        rider, driver, r = in_transit_delivery(payment_method="venmo")
        d = driver.post("/rides/%d/deliver" % r["id"], {"pin": r["pins"]["delivery"]}).json
        self.assertEqual((d["status"], d["payment_status"], d["payment_reference"]), ("completed", "pending", ""))
        pay = rider.post("/rides/%d/pay" % r["id"])
        self.assertEqual(pay.status, 200)
        self.assertEqual(pay.json["payment_status"], "paid")


# ======================================================================================================
@NEEDS_CFG
class TestExceptionAndRotate(NoSimHandoff):
    def test_exception_flags_the_ride_and_unlocks_the_riders_cancel(self):
        rider, driver, r = in_transit_delivery()
        rid = r["id"]
        path = "/rides/%d/exception" % rid
        self.assertEqual(driver.post(path, {}).status, 422)
        self.assertEqual(driver.post(path, {"reason": "ab"}).detail, "Reason must be at least 3 characters")
        self.assertEqual(driver.post(path, {"reason": "x" * 201}).status, 422)
        self.assertEqual(rider.post(path, {"reason": "nope nope"}).status, 403)
        c = rider.post("/rides/%d/cancel" % rid)
        self.assertEqual(c.status, 409, "an unflagged in-progress delivery cannot be cancelled by the rider")
        x = driver.post(path, {"reason": "Recipient not home"})
        self.assertEqual(x.status, 200, x)
        self.assertEqual((x.json["flag"], x.json["status"]), ("Recipient not home", "in_progress"))
        e = x.json["custody_events"][-1]
        self.assertEqual((e["type"], e["note"], e["actor_role"], e["verified"]), ("exception", "Recipient not home", "driver", False))
        self.assertEqual(ride(rider, rid)["flag"], "Recipient not home")
        t = Client().get("/track/" + r["share_token"]).json
        self.assertEqual((t["flagged"], t["eta_text"]), (True, "Delivery issue reported"))
        self.assertNotIn("Recipient", json.dumps(t))
        c2 = rider.post("/rides/%d/cancel" % rid)
        self.assertEqual((c2.status, c2.json["status"], c2.json["final_fare"]), (200, "cancelled", 0.0))
        self.assertEqual(driver.post(path, {"reason": "too late now"}).status, 409)

    def test_exception_gates_and_limit(self):
        rider, driver = new_user(), new_driver()
        r = book_delivery(rider)
        rid = r["id"]
        self.assertEqual(driver.post("/rides/%d/exception" % rid, {"reason": "not mine"}).status, 404)
        driver.post("/rides/%d/accept" % rid)
        self.assertEqual(driver.post("/rides/%d/exception" % rid, {"reason": "address is wrong"}).status, 200, "accepted jobs may log a problem too")
        for i in range(9):
            self.assertEqual(driver.post("/rides/%d/exception" % rid, {"reason": "problem %d" % i}).status, 200)
        self.assertEqual(driver.post("/rides/%d/exception" % rid, {"reason": "one too many"}).status, 409)
        # exceptions work for every kind
        p = rider.post("/rides", ride_body()).json
        driver2 = new_driver()
        driver2.post("/rides/%d/accept" % p["id"])
        self.assertEqual(driver2.post("/rides/%d/exception" % p["id"], {"reason": "customer is late"}).status, 200)

    def test_rotate_rules(self):
        rider, driver = new_user(), new_driver()
        r = book_delivery(rider, relay=True)
        rid = r["id"]
        old = r["pins"]
        path = "/rides/%d/pins/rotate" % rid
        self.assertEqual(rider.post(path, {"which": "everything"}).status, 400)
        self.assertEqual(rider.post(path, {"which": 5}).status, 400)
        both = rider.post(path)
        self.assertEqual(both.status, 200, both)
        new = both.json["pins"]
        self.assertTrue(new["pickup"] != old["pickup"] and new["delivery"] != old["delivery"] and new["pickup"] != new["delivery"])
        self.assertEqual(both.json["custody_events"][-1]["type"], "pins_rotated")
        self.assertEqual(both.json["custody_events"][-1]["actor_role"], "rider")
        self.assertNotRegex(json.dumps(both.json["custody_events"]), r'"\d{4}"')
        # the old pickup PIN stops working, the new one works
        driver.post("/rides/%d/accept" % rid)
        arriving(driver, rid)
        self.assertEqual(driver.post("/rides/%d/pickup" % rid, {"pin": old["pickup"]}).status, 422 if old["pickup"] != new["pickup"] else 200)
        wrong_pins(driver, "/rides/%d/pickup" % rid, new["pickup"], 2)
        r2 = rider.post(path, {"which": "pickup"})
        self.assertEqual(r2.json["pins"]["delivery"], new["delivery"])
        self.assertNotEqual(r2.json["pins"]["pickup"], new["pickup"])
        w = driver.post("/rides/%d/pickup" % rid, {"pin": other_pin(r2.json["pins"]["pickup"])})
        self.assertEqual(w.detail, "Incorrect PIN. 4 attempts left.", "rotating clears the counters of the rotated scope")
        self.assertEqual(driver.post("/rides/%d/pickup" % rid, {"pin": r2.json["pins"]["pickup"]}).status, 200)
        # after the pickup its PIN is spent; "both" then rotates only the delivery PIN
        self.assertEqual(rider.post(path, {"which": "pickup"}).detail, "The pickup was already verified")
        r3 = rider.post(path, {"which": "both"})
        self.assertEqual(r3.status, 200)
        self.assertEqual(r3.json["pins"]["pickup"], r2.json["pins"]["pickup"])
        self.assertNotEqual(r3.json["pins"]["delivery"], r2.json["pins"]["delivery"])
        # a PIN issued by the hand-off is never reused
        hp = driver.post("/rides/%d/handoff/offer" % rid, {"meet_address": MEET}).json["handoff"]["pin"]
        for _ in range(6):
            x = rider.post(path, {"which": "delivery"}).json["pins"]
            self.assertNotIn(hp, (x["pickup"], x["delivery"]))
        # parties and strangers
        self.assertEqual(driver.post(path).status, 403)
        self.assertEqual(new_user("both").post(path).status, 404)
        self.assertEqual(Client().post(path).status, 401)
        # delivering while the offer is still open is allowed for the custodian and closes the offer
        d = driver.post("/rides/%d/deliver" % rid, {"pin": rider.get("/rides/%d" % rid).json["pins"]["delivery"]})
        self.assertEqual((d.status, d.json["status"], d.json["handoff"]), (200, "completed", None))

    def test_rotate_not_for_other_kinds_or_finished_rides(self):
        rider, driver = new_user(), new_driver()
        p = rider.post("/rides", ride_body()).json
        self.assertEqual(rider.post("/rides/%d/pins/rotate" % p["id"]).status, 409)
        _, _, r = in_transit_delivery(rider=rider, driver=driver)
        driver.post("/rides/%d/deliver" % r["id"], {"pin": r["pins"]["delivery"]})
        self.assertEqual(rider.post("/rides/%d/pins/rotate" % r["id"]).status, 409)
        self.assertEqual(rider.post("/rides/%d/pins/rotate" % 99999999).status, 404)
        d = book_delivery(rider, leave_with="door")
        x = rider.post("/rides/%d/pins/rotate" % d["id"])
        self.assertEqual(x.status, 200, "both on a door delivery rotates the pickup PIN only")
        self.assertIsNone(x.json["pins"]["delivery"])
        self.assertNotEqual(x.json["pins"]["pickup"], d["pins"]["pickup"])
        self.assertEqual(rider.post("/rides/%d/pins/rotate" % d["id"], {"which": "delivery"}).status, 409)


# ======================================================================================================
@NEEDS_CFG
class TestIdor(NoSimHandoff):
    """Every ride-scoped delivery endpoint: non-parties get 404 (never 403, never a hint), roles get 403, anonymous gets 401."""

    DRIVER_ACTIONS = (("pickup", {"pin": "1234"}), ("deliver", {"pin": "1234"}), ("exception", {"reason": "intrusion"}), ("handoff/offer", {"meet_address": MEET}),
                      ("handoff/cancel", {}), ("handoff/accept", {"pin": "1234"}))

    def probe(self, rid, owner, party_driver):
        stranger_rider = new_user()                 # role rider
        stranger_both = new_user("both")            # could be a driver, is not a party
        stranger_driver = new_driver()              # live driver with a vehicle, not a party
        for action, body in self.DRIVER_ACTIONS:
            p = "/rides/%d/%s" % (rid, action)
            self.assertEqual(Client().post(p, body).status, 401, action)
            self.assertEqual(stranger_rider.post(p, body).status, 403, "%s by a rider-only account" % action)
            for who in (stranger_both, stranger_driver):
                x = who.post(p, body)
                self.assertEqual(x.status, 404, "%s by a stranger -> %s" % (action, x))
                self.assertEqual(x.detail, "Ride not found")
            # even a malformed body cannot make a stranger learn anything
            self.assertEqual(stranger_driver.post(p, {"pin": "abc", "reason": "", "meet_address": ""}).status, 404, action)
        for who in (stranger_rider, stranger_both, stranger_driver):
            for p in ("/rides/%d/custody" % rid, "/rides/%d/proof" % rid):
                self.assertEqual(who.get(p).status, 404, p)
            self.assertEqual(who.post("/rides/%d/pins/rotate" % rid).status, 404)
        self.assertEqual(Client().get("/rides/%d/custody" % rid).status, 401)
        self.assertEqual(Client().get("/rides/%d/proof" % rid).status, 401)
        self.assertEqual(Client().post("/rides/%d/pins/rotate" % rid).status, 401)
        # the rider cannot use driver actions, a driver cannot use the rider's
        for action, body in self.DRIVER_ACTIONS:
            self.assertEqual(owner.post("/rides/%d/%s" % (rid, action), body).status, 403, action)
        if party_driver:
            self.assertEqual(party_driver.post("/rides/%d/pins/rotate" % rid).status, 403)

    def test_requested_delivery(self):
        rider = new_user("both")
        r = book_delivery(rider, relay=True)
        self.probe(r["id"], rider, None)

    def test_in_progress_delivery_with_an_open_offer(self):
        rider = new_user("both")
        _, A, r = in_transit_delivery(rider=rider, relay=True)
        self.probe(r["id"], rider, A)
        A.post("/rides/%d/handoff/offer" % r["id"], {"meet_address": MEET})
        stranger = new_user("both")
        for action in ("pickup", "deliver", "exception", "handoff/offer", "handoff/cancel"):
            body = {"pin": "1234", "reason": "x y z", "meet_address": MEET}
            self.assertEqual(stranger.post("/rides/%d/%s" % (r["id"], action), body).status, 404, action)

    def test_completed_delivery(self):
        rider = new_user("both")
        _, A, r = in_transit_delivery(rider=rider, leave_with="door")
        A.post("/rides/%d/deliver" % r["id"], {"photo": jpeg_url()})
        self.probe(r["id"], rider, A)

    def test_unknown_ids_are_404_for_everyone(self):
        d = new_driver()
        for action, body in self.DRIVER_ACTIONS:
            self.assertEqual(d.post("/rides/99999999/%s" % action, body).status, 404)
        self.assertEqual(d.get("/rides/99999999/custody").status, 404)
        self.assertEqual(d.get("/rides/99999999/proof").status, 404)


# ======================================================================================================
@NEEDS_CFG
class TestCustody(NoSimHandoff):
    def test_timeline_for_every_kind(self):
        rider, driver = new_user(), new_driver()
        p = rider.post("/rides", ride_body()).json
        driver.post("/rides/%d/accept" % p["id"])
        arriving(driver, p["id"])
        driver.post("/rides/%d/status" % p["id"], {"status": "in_progress"})
        with server_config(now_offset=45):
            driver.post("/rides/%d/status" % p["id"], {"status": "completed"})
        c = rider.get("/rides/%d/custody" % p["id"])
        self.assertEqual(c.status, 200)
        self.assertEqual(set(c.json), {"ride_id", "kind", "status", "custodian_id", "custodian_name", "legs", "events"})
        self.assertEqual([e["type"] for e in c.json["events"]], ["created", "accepted", "arriving", "started", "completed"])
        self.assertEqual((c.json["kind"], c.json["status"], c.json["custodian_id"]), ("ride", "completed", driver.user["id"]))
        self.assertEqual(set(c.json["events"][0]), {"id", "ts", "type", "actor_id", "actor_name", "actor_role", "note", "verified"})
        self.assertEqual(driver.get("/rides/%d/custody" % p["id"]).status, 200)

    def test_no_custodian_before_accept_and_after_a_driver_cancel(self):
        rider, driver = new_user(), new_driver()
        r = book_delivery(rider)
        c = rider.get("/rides/%d/custody" % r["id"]).json
        self.assertEqual((c["status"], c["custodian_id"], c["custodian_name"], c["legs"]), ("requested", None, None, []))
        driver.post("/rides/%d/accept" % r["id"])
        self.assertEqual(rider.get("/rides/%d/custody" % r["id"]).json["custodian_name"], driver.user["name"])
        x = driver.post("/rides/%d/cancel" % r["id"])
        self.assertEqual(x.json["requeued"], True)
        c2 = rider.get("/rides/%d/custody" % r["id"]).json
        self.assertEqual((c2["status"], c2["custodian_id"]), ("requested", None))
        self.assertEqual(c2["events"][-1]["type"], "driver_cancelled")
        # the driver who cancelled was a party at one time but has no leg any more
        self.assertEqual(driver.get("/rides/%d/custody" % r["id"]).status, 404)

    def test_legs_in_the_timeline_are_leg_scoped(self):
        rider, A, r = in_transit_delivery(relay=True)
        B = new_driver()
        pin = A.post("/rides/%d/handoff/offer" % r["id"], {"meet_address": MEET}).json["handoff"]["pin"]
        B.post("/rides/%d/handoff/accept" % r["id"], {"pin": pin})
        cb = B.get("/rides/%d/custody" % r["id"]).json
        self.assertEqual((cb["legs"][0]["from"], cb["legs"][1]["to"]), ("San Francisco, CA", "2100 Webster St, Oakland, CA"))
        ca = A.get("/rides/%d/custody" % r["id"]).json
        self.assertEqual((ca["legs"][0]["from"], ca["legs"][1]["to"]), ("500 Mission St, San Francisco, CA", "Oakland, CA"))
        cr = rider.get("/rides/%d/custody" % r["id"]).json
        self.assertEqual((cr["legs"][0]["from"], cr["legs"][1]["to"]), ("500 Mission St, San Francisco, CA", "2100 Webster St, Oakland, CA"))


# ======================================================================================================
@NEEDS_CFG
class TestTracking(NoSimHandoff):
    KEYS = {"kind", "milestone", "milestones", "status", "eta_text", "driver_first_name", "vehicle_summary", "pickup_area", "dropoff_area",
            "scheduled_for", "flagged", "leg", "legs_total", "updated_at"}

    def track(self, token, c=None):
        return (c or Client()).get("/track/" + token)

    def test_exact_keys_and_no_leaks(self):
        rider = new_user(phone="+14155550100")
        driver = new_driver()
        r = book_delivery(rider, relay=True, item_desc="SECRET-ITEM-XYZ", recipient_name="Recipient Zed", recipient_phone="+14155550199",
                          notes="NOTE-SECRET", handoff_instructions="INSTR-SECRET", share_contact_name="Trusted Tina", share_contact_phone="+14155550177")
        tok = r["share_token"]
        t = self.track(tok)
        self.assertEqual(t.status, 200)
        self.assertEqual(set(t.json), self.KEYS)
        self.assertEqual(t.headers["cache-control"], "no-store")
        self.assertFalse(any(k.startswith("access-control") for k in t.headers))
        self.assertEqual((t.json["kind"], t.json["milestone"], t.json["status"], t.json["eta_text"]), ("delivery", "planned", "requested", "Waiting for a driver"))
        self.assertEqual((t.json["driver_first_name"], t.json["vehicle_summary"], t.json["leg"], t.json["legs_total"], t.json["scheduled_for"], t.json["flagged"]),
                         (None, None, None, 2, None, False))
        self.assertEqual((t.json["pickup_area"], t.json["dropoff_area"]), ("San Francisco, CA", "Oakland, CA"))
        self.assertEqual([m["key"] for m in t.json["milestones"]], ["planned", "authorized", "in_transit", "delivered"])
        self.assertEqual(t.json["milestones"][3]["label"], "Delivered")
        driver.post("/rides/%d/accept" % r["id"])
        t2 = self.track(tok).json
        self.assertEqual((t2["eta_text"], t2["milestone"], t2["leg"]), ("Driver assigned", "authorized", 1))
        self.assertEqual((t2["driver_first_name"], t2["vehicle_summary"]), ("Test", "Silver Toyota Camry"))
        arriving(driver, r["id"])
        self.assertEqual(self.track(tok).json["eta_text"], "Driver arriving at pickup")
        driver.post("/rides/%d/pickup" % r["id"], {"pin": r["pins"]["pickup"]})
        t3 = self.track(tok).json
        self.assertEqual((t3["status"], t3["milestone"]), ("in_progress", "in_transit"))
        self.assertRegex(t3["eta_text"], r"^In transit - about (\d+) min left$")
        self.assertTrue(1 <= int(re.search(r"(\d+)", t3["eta_text"]).group(1)) <= 16)
        B = new_driver()
        pin = driver.post("/rides/%d/handoff/offer" % r["id"], {"meet_address": MEET}).json["handoff"]["pin"]
        B.post("/rides/%d/handoff/accept" % r["id"], {"pin": pin})
        t4 = self.track(tok).json
        self.assertEqual((t4["leg"], t4["legs_total"]), (2, 2))
        B.post("/rides/%d/deliver" % r["id"], {"pin": r["pins"]["delivery"]})
        t5 = self.track(tok).json
        self.assertEqual((t5["status"], t5["milestone"], t5["eta_text"]), ("completed", "delivered", "Delivered"))
        self.assertTrue(all(m["done"] for m in t5["milestones"]))
        # nothing private in any of the responses
        blob = json.dumps([t.json, t2, t3, t4, t5]).lower()
        for secret in ("secret-item", "recipient", "4155550", "note-secret", "instr-secret", "trusted", "abc123", "mission", "webster",
                       r["pins"]["pickup"], r["pins"]["delivery"], tok, "demo-", "@", str(r["id"]) + '"'):
            self.assertNotIn(secret.lower(), blob, secret)

    def test_area_rule_examples(self):
        rider = new_user()
        cases = [("500 Mission St, San Francisco, CA", "San Francisco, CA"), ("123 Market St, Apt 4, San Francisco, CA", "San Francisco, CA"),
                 ("1600 Pine Street Suite 5", "Pine Street Suite"), ("Union Square Garage", "Union Square Garage"), ("12345", "Nearby")]
        for addr, area in cases:
            r = book_delivery(rider, pickup_address=addr, dropoff_address=addr)
            t = self.track(r["share_token"]).json
            self.assertEqual((t["pickup_area"], t["dropoff_area"], t["legs_total"]), (area, area, 1), addr)
            rider.post("/rides/%d/cancel" % r["id"])
            rider = new_user()           # stay clear of the rider cancel cooldown
        h = rider.post("/rides", ride_body(mode="hourly", dropoff_address="", duration_hours=2)).json
        self.assertEqual(self.track(h["share_token"]).json["dropoff_area"], "", "an hourly hire has no drop-off")

    def test_eta_texts_and_overdue(self):
        rider, driver = new_user(), new_driver()
        sched = rider.post("/rides", delivery_body(scheduled_time=iso_in(2 * 86400))).json
        t = self.track(sched["share_token"]).json
        self.assertEqual((t["eta_text"], t["status"]), ("Scheduled - waiting for a driver", "requested"))
        self.assertRegex(t["scheduled_for"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")
        r = book_delivery(rider)
        driver.post("/rides/%d/accept" % r["id"])
        arriving(driver, r["id"])
        driver.post("/rides/%d/pickup" % r["id"], {"pin": r["pins"]["pickup"]})
        with server_config(now_offset=3 * 3600):
            self.assertEqual(self.track(r["share_token"]).json["eta_text"], "In transit - arriving shortly")
        # hourly rides say "In progress"
        h = rider.post("/rides", ride_body(mode="hourly", dropoff_address="", duration_hours=2)).json
        driver2 = new_driver()
        driver2.post("/rides/%d/accept" % h["id"])
        arriving(driver2, h["id"])
        driver2.post("/rides/%d/status" % h["id"], {"status": "in_progress"})
        self.assertEqual(self.track(h["share_token"]).json["eta_text"], "In progress")
        # plain rides end as "Completed", cancelled ones as "Cancelled" without a driver name
        p = rider.post("/rides", ride_body()).json
        driver3 = new_driver()
        driver3.post("/rides/%d/accept" % p["id"])
        arriving(driver3, p["id"])
        driver3.post("/rides/%d/status" % p["id"], {"status": "in_progress"})
        with server_config(now_offset=45):
            driver3.post("/rides/%d/status" % p["id"], {"status": "completed"})
        tp = self.track(p["share_token"]).json
        self.assertEqual((tp["eta_text"], tp["kind"], tp["legs_total"]), ("Completed", "ride", 1))
        c = book_delivery(rider)
        driver.post("/rides/%d/accept" % c["id"])
        rider.post("/rides/%d/cancel" % c["id"])
        tc = self.track(c["share_token"]).json
        self.assertEqual((tc["eta_text"], tc["milestone"], tc["driver_first_name"], tc["vehicle_summary"]), ("Cancelled", "cancelled", None, None))

    def test_unknown_malformed_and_expired_tokens(self):
        for bad in ("0" * 16, "f" * 16, "zzz", "ABCDEF0123456789", "abcdef012345678", "abcdef01234567890", "a%20b", "a" * 40):
            x = self.track(bad)
            self.assertEqual((x.status, x.detail), (404, "Tracking link not found"), bad)
        self.assertEqual(Client().post("/track/" + "0" * 16, {}).status, 405)
        rider, driver, r = in_transit_delivery()
        driver.post("/rides/%d/deliver" % r["id"], {"pin": r["pins"]["delivery"]})
        self.assertEqual(self.track(r["share_token"]).status, 200)
        with server_config(now_offset=14 * 86400 - 600):
            self.assertEqual(self.track(r["share_token"]).status, 200)
        with server_config(now_offset=14 * 86400 + 600):
            x = self.track(r["share_token"])
            self.assertEqual((x.status, x.detail), (404, "Tracking link not found"), "links expire 14 days after completion")
        c = book_delivery(rider)
        rider.post("/rides/%d/cancel" % c["id"])
        with server_config(now_offset=14 * 86400 + 600):
            self.assertEqual(self.track(c["share_token"]).status, 404)

    def test_account_deletion_kills_the_old_link(self):
        rider = new_user(password="password123")
        r = book_delivery(rider)
        self.assertEqual(self.track(r["share_token"]).status, 200)
        d = rider.delete("/auth/me", {"password": "password123", "cancel_active": True})
        self.assertEqual(d.status, 200, d)
        self.assertEqual(self.track(r["share_token"]).status, 404)

    def test_rate_limit(self):
        ip = "203.0.113.%d" % random.randint(10, 250)
        with server_config(rate_limit_scale=1, trust_proxy=True, trust_proxy_hops=1):
            c = Client(xff=ip)
            codes = [c.get("/track/" + "0" * 16) for _ in range(61)]
            self.assertEqual([x.status for x in codes[:60]], [404] * 60)
            self.assertEqual(codes[60].status, 429)
            self.assertTrue(int(codes[60].headers["retry-after"]) > 0)
            self.assertEqual(Client(xff="198.51.100.%d" % random.randint(1, 250)).get("/track/" + "0" * 16).status, 404, "another client is unaffected")

    def test_reading_the_link_ticks_expiry(self):
        rider = new_user()
        r = book_delivery(rider)
        with server_config(now_offset=1900):
            t = self.track(r["share_token"]).json
        self.assertEqual((t["status"], t["eta_text"]), ("cancelled", "Cancelled"))


# ======================================================================================================
@NEEDS_CFG
class TestDemoDeliveries(unittest.TestCase):
    """Simulated drivers run deliveries, relays and door drop-offs on their own (speed 10, dispatch after 1 s)."""

    def fast(self, **kw):
        return server_config(demo_autodispatch_seconds=1, demo_speed=10, **kw)

    def rider(self):
        c = Client()
        c.demo_login("rider")
        return c

    def wait_status(self, c, rid, status, timeout=40):
        return wait_until(lambda: (lambda j: j if j["status"] == status else None)(c.get("/rides/%d" % rid).json), timeout)

    def test_relay_delivery_runs_with_two_simulated_drivers(self):
        with self.fast():
            c = self.rider()
            r = book_delivery(c, relay=True)
            j = self.wait_status(c, r["id"], "completed")
            self.assertIsNotNone(j, "the simulated drivers should have finished the delivery")
            t = Client().get("/track/" + r["share_token"]).json
        self.assertEqual(types(j), ["created", "accepted", "arriving", "pickup_verified", "handoff_offered", "handoff_accepted", "delivered"])
        self.assertEqual([e["verified"] for e in j["custody_events"]], [False, False, False, True, False, True, True])
        notes = [e["note"] for e in j["custody_events"][1:]]
        self.assertEqual(notes, ["(demo driver)", "(demo driver)", "(demo driver)", "Midpoint hand-off point", "(demo driver)", "(demo driver)"])
        ts = [e["ts"] for e in j["custody_events"]]
        self.assertEqual(ts, sorted(ts))
        self.assertEqual([(l["seq"], l["status"]) for l in j["legs"]], [(1, "handed_off"), (2, "completed")])
        self.assertNotEqual(j["legs"][0]["driver_id"], j["legs"][1]["driver_id"])
        self.assertTrue(all(l["vehicle"] for l in j["legs"]))
        self.assertEqual((j["final_fare"], j["payment_status"], j["payment_reference"], j["driver"]["id"]), (20.31, "paid", "cash", j["legs"][1]["driver_id"]))
        self.assertTrue(j["driver"]["is_demo"])
        self.assertIsNone(j["pins"])
        self.assertEqual((t["eta_text"], t["leg"], t["legs_total"]), ("Delivered", 2, 2))
        self.assertEqual([m["done"] for m in j["milestones"]], [True] * 4)

    def test_plain_delivery_and_door_delivery_with_a_proof_photo(self):
        with self.fast():
            c = self.rider()
            plain = book_delivery(c)
            door = book_delivery(c, leave_with="door")
            jp = self.wait_status(c, plain["id"], "completed")
            jd = self.wait_status(c, door["id"], "completed")
        self.assertIsNotNone(jp)
        self.assertIsNotNone(jd)
        self.assertEqual(types(jp), ["created", "accepted", "arriving", "pickup_verified", "delivered"])
        self.assertEqual((jp["custody_events"][-1]["verified"], jp["has_proof"]), (True, False))
        self.assertEqual(types(jd), ["created", "accepted", "arriving", "pickup_verified", "delivered"])
        last = jd["custody_events"][-1]
        self.assertEqual((last["verified"], last["note"], jd["has_proof"]), (False, "(demo driver)", True))
        p = c.get("/rides/%d/proof" % door["id"])
        self.assertEqual((p.status, p.headers["content-type"]), (200, "image/png"))
        self.assertEqual(p.raw[:8], b"\x89PNG\r\n\x1a\n")
        self.assertEqual(int.from_bytes(p.raw[16:20], "big"), 64)
        self.assertEqual(int.from_bytes(p.raw[20:24], "big"), 64)
        self.assertEqual(c.get("/rides/%d/proof" % plain["id"]).status, 404)
        self.assertEqual(Client().get("/rides/%d/proof" % door["id"]).status, 401)

    def test_relay_is_skipped_when_only_one_simulated_driver_serves_the_tier(self):
        with self.fast():
            c = self.rider()
            cargo = book_delivery(c, tier="cargo", relay=True, item_size="medium")
            lux = book_delivery(c, tier="lux", relay=True)
            jc = self.wait_status(c, cargo["id"], "completed")
            jl = self.wait_status(c, lux["id"], "completed")
        for j in (jc, jl):
            self.assertIsNotNone(j)
            self.assertEqual(len(j["legs"]), 1, "a relay that never handed off still pays the estimate")
            self.assertEqual(j["final_fare"], j["fare_estimate"])
            self.assertNotIn("handoff_offered", types(j))
        self.assertEqual(jc["driver"]["name"], "Tom Becker")

    def test_xl_relay_uses_two_different_simulated_drivers(self):
        with self.fast():
            c = self.rider()
            r = book_delivery(c, tier="xl", relay=True)
            j = self.wait_status(c, r["id"], "completed")
        self.assertIsNotNone(j)
        self.assertEqual([l["driver_name"] for l in j["legs"]], ["Priya Nair", "Diego Ramos"])

    def test_human_hand_off_is_taken_by_a_simulated_driver_after_the_delay(self):
        with self.fast(demo_handoff_accept_seconds=2):
            c = self.rider()
            d = Client()
            d.demo_login("driver", pair=c.pair)
            d.post("/drivers/online", {"is_online": True, "lat": 37.77, "lng": -122.42})
            r = book_delivery(c, relay=True)
            rid = r["id"]
            self.assertEqual(d.post("/rides/%d/accept" % rid).status, 200)
            arriving(d, rid)
            self.assertEqual(d.post("/rides/%d/pickup" % rid, {"pin": r["pins"]["pickup"]}).status, 200)
            self.assertEqual(d.post("/rides/%d/handoff/offer" % rid, {"meet_address": MEET}).status, 200)
            self.assertTrue(ride(c, rid)["handoff_open"])
            j = wait_until(lambda: (lambda x: x if len(x["legs"]) == 2 else None)(ride(c, rid)), 15)
            self.assertIsNotNone(j, "a simulated driver should take the offer after the delay")
            ev = [e for e in j["custody_events"] if e["type"] == "handoff_accepted"][0]
            self.assertEqual((ev["verified"], ev["note"]), (True, "(demo driver)"))
            self.assertTrue(j["driver"]["is_demo"])
            self.assertEqual((j["legs"][0]["status"], j["legs"][0]["driver_id"]), ("handed_off", d.user["id"]))
            # the simulated driver then finishes the delivery
            done = self.wait_status(c, rid, "completed")
            self.assertIsNotNone(done)
            self.assertEqual(types(done)[-2:], ["handoff_accepted", "delivered"])
            self.assertEqual(done["custody_events"][-1]["note"], "(demo driver)")
            # the first (human) driver can still read it but no longer act
            self.assertEqual(d.post("/rides/%d/deliver" % rid, {"pin": r["pins"]["delivery"]}).status, 403)

    def test_a_second_human_driver_can_accept_before_the_simulation_does(self):
        with self.fast(demo_handoff_accept_seconds=300):
            c = self.rider()
            d1, d2 = Client(), Client()
            for d in (d1, d2):
                d.demo_login("driver", pair=c.pair)
                d.post("/drivers/online", {"is_online": True, "lat": 37.77, "lng": -122.42})
            r = book_delivery(c, relay=True)
            rid = r["id"]
            d1.post("/rides/%d/accept" % rid)
            arriving(d1, rid)
            d1.post("/rides/%d/pickup" % rid, {"pin": r["pins"]["pickup"]})
            pin = d1.post("/rides/%d/handoff/offer" % rid, {"meet_address": MEET}).json["handoff"]["pin"]
            self.assertTrue(any(x["id"] == rid for x in d2.get("/rides/handoffs").json))
            time.sleep(2)
            self.assertTrue(ride(c, rid)["handoff_open"], "nothing simulated takes the offer within the delay")
            self.assertEqual(d2.post("/rides/%d/handoff/accept" % rid, {"pin": pin}).status, 200)
            time.sleep(4)
            self.assertEqual(ride(c, rid)["status"], "in_progress", "a ride held by a person is never finished by the simulation")
            self.assertEqual(d2.post("/rides/%d/deliver" % rid, {"pin": r["pins"]["delivery"]}).status, 200)

    def test_demo_market_deliveries_carry_their_pins_in_the_instructions(self):
        c = Client()
        c.demo_login("driver")
        c.post("/drivers/online", {"is_online": True, "lat": 37.7749, "lng": -122.4194})
        found = None
        av = c.get("/rides/available").json
        for x in av:
            if x["kind"] == "delivery":
                found = x
                break
        self.assertIsNotNone(found, "the demo market offers deliveries")
        self.assertEqual((found["item_desc"], found["handoff_instructions"], found["rider"]["name"]), ("", "", "Demo"), "the browse view hides the PINs")
        a = c.post("/rides/%d/accept" % found["id"])
        self.assertEqual(a.status, 200, a)
        self.assertEqual(a.json["handoff_instructions"], "", "held back while the driver is on the way")
        arr = arriving(c, found["id"])
        txt = c.get("/rides/%d" % found["id"]).json["handoff_instructions"]
        m = re.match(r"^Demo - pickup PIN (\d{4}), delivery PIN (\d{4})$", txt)
        self.assertIsNotNone(m, txt)
        self.assertNotIn("pins", a.json)
        self.assertEqual(c.post("/rides/%d/pickup" % found["id"], {"pin": m.group(1)}).status, 200)
        done = c.post("/rides/%d/deliver" % found["id"], {"pin": m.group(2)})
        self.assertEqual((done.status, done.json["status"]), (200, "completed"))

    def test_scheduled_delivery_gate_is_lifted_by_demo_advance(self):
        c = self.rider()
        d = Client()
        d.demo_login("driver", pair=c.pair)
        d.post("/drivers/online", {"is_online": True, "lat": 37.77, "lng": -122.42})
        r = c.post("/rides", delivery_body(scheduled_time=iso_in(5 * 3600))).json
        self.assertTrue(d.post("/rides/%d/accept" % r["id"]).json["upcoming"])
        early = d.post("/rides/%d/status" % r["id"], {"status": "arriving"})
        self.assertEqual((early.status, early.detail), (409, "Too early for this scheduled trip"))
        self.assertEqual(c.post("/rides/%d/demo/advance" % r["id"]).status, 200)
        arriving(d, r["id"])
        p = d.post("/rides/%d/pickup" % r["id"], {"pin": r["pins"]["pickup"]})
        self.assertEqual((p.status, p.json["status"]), (200, "in_progress"))
        self.assertEqual(d.post("/rides/%d/deliver" % r["id"], {"pin": r["pins"]["delivery"]}).json["status"], "completed")

    def test_advance_and_cancel_work_for_deliveries(self):
        with server_config(demo_autodispatch_seconds=30, demo_speed=10):
            c = self.rider()
            r = book_delivery(c, relay=True)
            adv = c.post("/rides/%d/demo/advance" % r["id"])
            self.assertEqual(adv.status, 200, adv)
            j = self.wait_status(c, r["id"], "completed")
            self.assertIsNotNone(j)
            r2 = book_delivery(c)
            c.post("/rides/%d/demo/advance" % r2["id"])
            wait_until(lambda: ride(c, r2["id"])["status"] != "requested", 10)
            x = c.post("/rides/%d/cancel" % r2["id"])
            if x.status == 200:
                time.sleep(3)
                self.assertEqual(ride(c, r2["id"])["status"], "cancelled", "a cancelled delivery stays cancelled")
                self.assertEqual(ride(c, r2["id"])["final_fare"], 0.0)


if __name__ == "__main__":
    unittest.main()

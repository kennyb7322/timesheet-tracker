"""Regression tests for the review round: availability of sign-in, privacy of the driver map and of job details, the demo pool,
and payments that cannot be verified. Run through tests/run_contract.sh (python3 -m unittest, standard library only)."""
import itertools
import time
import unittest

from rbclient import Client, new_driver, new_user, ride_body, server_config
from test_core import NEEDS_CFG, book, book_and_accept, finish_trip, iso_in, rand_coords, start_trip

_N = itertools.count(1)


def fresh_window():
    """A server clock shifted into the first minutes of a new hour, so a fixed rate-limit window cannot roll over in the middle of a test."""
    n = next(_N)
    start = (int(time.time()) // 3600 + 40 + n) * 3600 + 150      # half a minute into a minute: no window boundary is near
    return int(start - time.time())


def ip_for(i):
    return "198.18.%d.%d" % (i // 250 + 1, i % 250 + 1)


# ======================================================================================================
@NEEDS_CFG
class TestSignInAvailability(unittest.TestCase):
    """One account (or one address) must not be able to lock everybody else out of sign-in, sign-up and password checks."""

    def test_wrong_password_checks_do_not_feed_the_shared_counter(self):
        with server_config(rate_limit_scale=1, trust_proxy=True, now_offset=fresh_window()):
            bystander = new_user()
            attacker = Client(xff="192.0.2.77")
            self.assertEqual(attacker.signup().status, 201)
            codes = [attacker.put("/auth/password", {"current_password": "wrong-wrong", "new_password": "something-new1"}).status for _ in range(125)]
            self.assertEqual(codes[:5], [403] * 5)
            self.assertTrue(all(c == 429 for c in codes[5:]), "after five wrong tries the per-user limit answers; nothing else is touched")
            ok = Client(xff="192.0.2.78").login(bystander.email, bystander.password)
            self.assertEqual(ok.status, 200, "a sign-in from another address still works")
            self.assertEqual(Client(xff="192.0.2.79").signup().status, 201, "so does a sign-up")

    def test_successful_password_changes_from_one_address_cannot_fill_the_shared_counter(self):
        with server_config(rate_limit_scale=1, trust_proxy=True, now_offset=fresh_window()):
            bystander = new_user()
            c = Client(xff="192.0.2.90")
            c.signup()
            pw = c.password
            codes = []
            for i in range(40):
                new = "rotated-pw-%d" % i
                r = c.put("/auth/password", {"current_password": pw, "new_password": new})
                codes.append(r.status)
                if r.status == 200:
                    c.token = r.json["token"]
                    pw = new
            self.assertEqual(codes[:29], [200] * 29, "30 hash operations a minute for one address, the sign-up was the first")
            self.assertTrue(all(x == 429 for x in codes[30:]), "one address gets 30 hash operations a minute, well below the shared 120")
            self.assertEqual(Client(xff="192.0.2.91").login(bystander.email, bystander.password).status, 200)

    def test_refused_requests_do_not_touch_the_shared_counter(self):
        # sign-ups that fail validation or collide with an existing e-mail cost no hash, so they never count towards the shared budget
        with server_config(rate_limit_scale=1, trust_proxy=True, now_offset=fresh_window()):
            existing = new_user()
            codes = []
            for i in range(60):
                c = Client(xff=ip_for(i))
                codes.append(c.signup(email=existing.email).status)
            self.assertEqual(set(codes), {409})
            self.assertEqual(Client(xff="192.0.2.99").login(existing.email, existing.password).status, 200)


# ======================================================================================================
@NEEDS_CFG
class TestFindACarPrivacy(unittest.TestCase):
    def test_handle_books_the_car_and_belongs_to_the_caller(self):
        lat, lng = rand_coords()
        driver = new_driver(lat=lat + 0.01, lng=lng + 0.01, name="Hana Ortega")
        rider, other = new_user(), new_user()
        found = [x for x in rider.get("/rides/nearby?lat=%s&lng=%s" % (lat, lng)).json if x["name"] == "Hana O."]
        self.assertEqual(len(found), 1)
        handle = found[0]["id"]
        self.assertRegex(handle, r"^h[0-9a-f]{20}$")
        self.assertNotIn(str(driver.user["id"]), handle)
        again = [x for x in rider.get("/rides/nearby?lat=%s&lng=%s" % (lat, lng)).json if x["name"] == "Hana O."][0]["id"]
        self.assertEqual(again, handle, "stable for the same viewer within a window")
        theirs = [x for x in other.get("/rides/nearby?lat=%s&lng=%s" % (lat, lng)).json if x["name"] == "Hana O."][0]["id"]
        self.assertNotEqual(theirs, handle, "another viewer gets another handle: the two cannot be matched up")
        q = rider.post("/rides/quote", {"mode": "dropoff", "distance_miles": 4.5, "preferred_driver_id": handle})
        self.assertEqual(q.status, 200, q)
        self.assertEqual(other.post("/rides/quote", {"mode": "dropoff", "distance_miles": 4.5, "preferred_driver_id": handle}).detail, "Driver unavailable",
                         "a handle only works for the viewer it was issued to")
        ride = rider.post("/rides", ride_body(preferred_driver_id=handle))
        self.assertEqual(ride.status, 201, ride)
        self.assertEqual(ride.json["preferred_driver_id"], driver.user["id"])
        self.assertEqual(rider.post("/rides/quote", {"mode": "dropoff", "distance_miles": 4.5, "preferred_driver_id": "h" + "0" * 20}).detail, "Driver unavailable")
        self.assertEqual(rider.post("/rides/quote", {"mode": "dropoff", "distance_miles": 4.5, "preferred_driver_id": "not-a-handle"}).detail, "Driver unavailable")

    def test_a_simulated_demo_driver_can_be_chosen_by_handle(self):
        c = Client()
        c.demo_login("rider")
        cars = [x for x in c.get("/rides/nearby?lat=37.7749&lng=-122.4194").json if x["is_demo"]]
        self.assertTrue(cars)
        pick = cars[0]
        self.assertRegex(pick["id"], r"^h[0-9a-f]{20}$")
        tier = pick["vehicle"]["tier"]
        q = c.post("/rides/quote", {"mode": "dropoff", "distance_miles": 4.5, "tier": tier, "preferred_driver_id": pick["id"]})
        self.assertEqual(q.status, 200, q)
        r = c.post("/rides", ride_body(tier=tier, preferred_driver_id=pick["id"]))
        self.assertEqual(r.status, 201, r)

    def test_handle_expires(self):
        lat, lng = rand_coords()
        new_driver(lat=lat, lng=lng, name="Ivo Petrov")
        rider = new_user()
        handle = [x for x in rider.get("/rides/nearby?lat=%s&lng=%s" % (lat, lng)).json if x["name"] == "Ivo P."][0]["id"]
        body = {"mode": "dropoff", "distance_miles": 4.5, "preferred_driver_id": handle}
        self.assertEqual(rider.post("/rides/quote", body).status, 200)
        with server_config(now_offset=3700):    # two windows later (and the driver's heartbeat is stale anyway): never valid again
            self.assertEqual(rider.post("/rides/quote", body).detail, "Driver unavailable")

    def test_far_drivers_are_not_listed_and_positions_are_snapped(self):
        lat, lng = rand_coords()
        new_driver(lat=lat + 0.4, lng=lng, name="Far Away")          # about 28 miles
        new_driver(lat=lat + 0.0123, lng=lng + 0.0177, name="Close By")
        rider = new_user()
        out = rider.get("/rides/nearby?lat=%s&lng=%s" % (lat, lng)).json
        names = [x["name"] for x in out if not x["is_demo"]]
        self.assertIn("Close B.", names)
        self.assertNotIn("Far A.", names, "nothing beyond 15 miles is ever listed")
        close = next(x for x in out if x["name"] == "Close B.")
        self.assertEqual((close["lat"], close["lng"]), (round(lat + 0.0123, 2), round(lng + 0.0177, 2)))
        # a query from the far side of the planet lists nobody real
        self.assertEqual([x for x in rider.get("/rides/nearby?lat=-%s&lng=%s" % (abs(lat) + 5, lng)).json if not x["is_demo"]], [])

    def test_distance_does_not_reveal_the_exact_position(self):
        lat, lng = rand_coords()
        new_driver(lat=lat + 0.0049, lng=lng, name="Snap Test")
        rider = new_user()
        d = next(x for x in rider.get("/rides/nearby?lat=%s&lng=%s" % (lat, lng)).json if x["name"] == "Snap T.")
        cell = round(lat + 0.0049, 2)
        self.assertEqual(d["lat"], cell)
        self.assertLessEqual(abs(d["distance_mi"] - round(abs(cell - lat) * 69.0, 1)), 0.2, "the distance is measured to the grid cell centre, not to the exact point")


# ======================================================================================================
@NEEDS_CFG
class TestStagedRelease(unittest.TestCase):
    def test_scheduled_job_far_ahead_shows_areas_only(self):
        rider = new_user(name="Mara Quinn", phone="+14155550111")
        d = new_driver()
        ride = book(rider, scheduled_time=iso_in(3 * 86400), notes="door code 4321", share_contact_name="Mom", share_contact_phone="+14155550000",
                    pickup_address="12 Elm St, Apt 9, San Francisco, CA", dropoff_address="9 Oak Ave, Oakland, CA",
                    pickup_lat=37.7955123, pickup_lng=-122.3937456, dropoff_lat=37.8044123, dropoff_lng=-122.2712456)
        acc = d.post("/rides/%d/accept" % ride["id"])
        self.assertEqual(acc.status, 200, acc)
        j = acc.json
        self.assertTrue(j["upcoming"])
        self.assertEqual((j["pickup_address"], j["dropoff_address"]), ("San Francisco, CA", "Oakland, CA"))
        self.assertEqual((j["pickup_lat"], j["pickup_lng"]), (37.80, -122.39), "coordinates are rounded to the area too")
        self.assertEqual((j["notes"], j["share_contact_name"], j["share_contact_phone"], j["recipient_phone"]), ("", "", "", ""))
        self.assertEqual((j["rider"]["name"], j["rider"]["phone"]), ("Mara", ""))
        self.assertEqual(j["legs"][0]["from"], "San Francisco, CA")
        self.assertEqual(rider.get("/rides/%d" % ride["id"]).json["pickup_address"], "12 Elm St, Apt 9, San Francisco, CA", "the rider still sees everything")

    def test_the_hour_before_a_scheduled_job_is_like_an_on_demand_one(self):
        rider = new_user(name="Mara Quinn", phone="+14155550111")
        d = new_driver()
        ride = book(rider, scheduled_time=iso_in(1800), notes="door code 4321", pickup_address="12 Elm St, Apt 9, San Francisco, CA",
                    dropoff_address="9 Oak Ave, Oakland, CA")
        j = d.post("/rides/%d/accept" % ride["id"]).json
        self.assertFalse(j["upcoming"])
        self.assertEqual((j["pickup_address"], j["dropoff_address"], j["notes"]), ("12 Elm St, Apt 9, San Francisco, CA", "Oakland, CA", ""))
        arr = d.post("/rides/%d/status" % ride["id"], {"status": "arriving"}).json
        self.assertEqual((arr["dropoff_address"], arr["notes"], arr["rider"]["name"], arr["rider"]["phone"]), ("9 Oak Ave, Oakland, CA", "door code 4321", "Mara Quinn", "+14155550111"))

    def test_scheduled_job_released_to_the_driver_once_it_is_near(self):
        rider = new_user(name="Mara Quinn")
        d = new_driver()
        ride = book(rider, scheduled_time=iso_in(2 * 3600), notes="door code 4321", pickup_address="12 Elm St, Apt 9, San Francisco, CA")
        first = d.post("/rides/%d/accept" % ride["id"]).json
        self.assertTrue(first["upcoming"])
        self.assertEqual(first["pickup_address"], "San Francisco, CA")
        with server_config(now_offset=3600 + 120):      # within the hour before the pickup
            j = d.get("/rides/%d" % ride["id"]).json
        self.assertFalse(j["upcoming"])
        self.assertEqual(j["pickup_address"], "12 Elm St, Apt 9, San Francisco, CA")

    def test_daily_accept_cap(self):
        d = new_driver()
        rides = [book(new_user(), scheduled_time=iso_in(3 * 86400))["id"] for _ in range(5)]
        with server_config(rate_limit_scale=0.05, now_offset=fresh_window()):     # 60 a day becomes 3
            d.post("/drivers/online", {"is_online": True, "lat": 37.7749, "lng": -122.4194})
            codes = [d.post("/rides/%d/accept" % rid).status for rid in rides]
            self.assertEqual(codes, [200, 200, 200, 429, 429], codes)


# ======================================================================================================
@NEEDS_CFG
class TestDemoPool(unittest.TestCase):
    def test_a_client_address_keeps_a_few_partitions_and_the_oldest_makes_room(self):
        with server_config(rate_limit_scale=1, trust_proxy=True, now_offset=fresh_window()):
            ip = "192.0.2.150"
            first = Client(xff=ip)
            self.assertEqual(first.demo_login("rider").status, 200)
            self.assertEqual(first.get("/auth/me").status, 200)
            for _ in range(6):
                self.assertEqual(Client(xff=ip).demo_login("rider").status, 200, "never refused")
            self.assertEqual(first.get("/auth/me").status, 401, "the oldest partition of this address was deleted to make room")
            last = Client(xff=ip)
            self.assertEqual(last.demo_login("driver").status, 200)
            self.assertEqual(last.get("/auth/me").status, 200)

    def test_a_full_pool_evicts_the_oldest_instead_of_refusing(self):
        with server_config(rate_limit_scale=1, trust_proxy=True, demo_max_live=8, now_offset=fresh_window()):
            clients = []
            for i in range(8):
                c = Client(xff=ip_for(i))
                self.assertEqual(c.demo_login("rider").status, 200)
                clients.append(c)
                time.sleep(0.01)
            visitor = Client(xff=ip_for(50))
            r = visitor.demo_login("driver")
            self.assertEqual(r.status, 200, "a real visitor is never turned away because the pool is full")
            self.assertEqual(visitor.get("/auth/me").status, 200)
            self.assertEqual(clients[0].get("/auth/me").status, 401, "the oldest partition made room")
            self.assertEqual(clients[-1].get("/auth/me").status, 200)

    def test_a_pair_keeps_both_halves_when_the_address_is_at_its_cap(self):
        with server_config(rate_limit_scale=1, trust_proxy=True, now_offset=fresh_window()):
            ip = "192.0.2.151"
            a = Client(xff=ip)
            self.assertEqual(a.demo_login("rider").status, 200)
            for _ in range(5):
                self.assertEqual(Client(xff=ip).demo_login("rider").status, 200)
            b = Client(xff=ip)
            self.assertEqual(b.demo_login("driver", pair=a.pair).status, 200, "joining an existing partition never evicts it")
            self.assertEqual(a.get("/auth/me").status, 200)
            self.assertEqual(b.get("/auth/me").status, 200)


# ======================================================================================================
@NEEDS_CFG
class TestUnverifiedPayments(unittest.TestCase):
    HANDLES = {"cashapp": "$rb-cash", "venmo": "rb-venmo", "paypal": "rb-paypal", "zelle": "pay@example.com"}

    def finished(self, method="venmo"):
        rider, d = new_user(), new_driver()
        ride = book_and_accept(rider, d, payment_method=method)
        start_trip(d, ride["id"])
        finish_trip(d, ride["id"])
        return rider, d, ride["id"]

    def test_i_paid_is_a_report_and_earnings_wait_for_the_driver(self):
        with server_config(demo=False, handles=self.HANDLES):
            rider, d, rid = self.finished("venmo")
            self.assertEqual(rider.post("/rides/%d/pay" % rid).json["payment_status"], "pending")
            c = rider.post("/rides/%d/pay/confirm" % rid)
            self.assertEqual((c.status, c.json["payment_status"], c.json["reported"]), (200, "pending", True))
            again = rider.post("/rides/%d/pay" % rid).json
            self.assertEqual((again["payment_status"], again["reported"], again["handle"], again["deeplink"]), ("pending", True, "", ""), "no handle is shown again once reported")
            e = d.get("/drivers/earnings").json
            self.assertEqual((e["paid_trips"], e["gross"], e["take_home"]), (0, 0.0, 0.0))
            self.assertGreater(e["unpaid_gross"], 0, "reported money waits in 'awaiting payment'")
            r = d.post("/rides/%d/pay/received" % rid)
            self.assertEqual((r.status, r.json["payment_status"]), (200, "paid"))
            e = d.get("/drivers/earnings").json
            self.assertEqual(e["paid_trips"], 1)
            self.assertGreater(e["gross"], 0)
            self.assertEqual(d.post("/rides/%d/pay/received" % rid).status, 200, "idempotent")

    def test_the_driver_can_confirm_receipt_before_the_rider_taps_anything(self):
        with server_config(demo=False, handles=self.HANDLES):
            rider, d, rid = self.finished("zelle")
            self.assertEqual(d.post("/rides/%d/pay/received" % rid).status, 200)
            j = rider.get("/rides/%d" % rid).json
            self.assertEqual((j["payment_status"], j["payment_reference"]), ("paid", "driver-confirmed"))

    def test_only_the_trips_driver_can_confirm_and_never_for_card_or_cash(self):
        with server_config(demo=False, handles=self.HANDLES):
            rider, d, rid = self.finished("venmo")
            self.assertEqual(new_driver().post("/rides/%d/pay/received" % rid).status, 404)
            self.assertEqual(rider.post("/rides/%d/pay/received" % rid).status, 404)
            self.assertEqual(Client().post("/rides/%d/pay/received" % rid).status, 401)
            rc, dc, rid2 = self.finished("cash")
            self.assertEqual(dc.post("/rides/%d/pay/received" % rid2).status, 409, "cash is recorded automatically")
        with server_config(demo=False, stripe_secret="sk_test_abc123", stripe_api_base="http://127.0.0.1:1"):
            rs, ds, rid3 = self.finished("stripe")
            self.assertEqual(ds.post("/rides/%d/pay/received" % rid3).status, 409, "card payments are confirmed by the provider only")

    def test_not_available_before_the_trip_is_complete(self):
        with server_config(demo=False, handles=self.HANDLES):
            rider, d = new_user(), new_driver()
            ride = book_and_accept(rider, d, payment_method="venmo")
            self.assertEqual(d.post("/rides/%d/pay/received" % ride["id"]).status, 409)

    def test_switching_method_after_reporting_is_allowed_and_resets_the_report(self):
        with server_config(demo=False, handles=self.HANDLES):
            rider, d, rid = self.finished("venmo")
            rider.post("/rides/%d/pay" % rid)
            rider.post("/rides/%d/pay/confirm" % rid)
            sw = rider.post("/rides/%d/pay" % rid, {"method": "cash"})
            self.assertEqual((sw.status, sw.json["payment_status"]), (200, "paid"))
            self.assertEqual(rider.get("/rides/%d" % rid).json["payment_reference"], "cash")

    def test_demo_payments_stay_simulated_and_paid(self):
        rider, d = new_user(), new_driver()
        ride = book_and_accept(rider, d, payment_method="venmo")
        start_trip(d, ride["id"])
        finish_trip(d, ride["id"])
        p = rider.post("/rides/%d/pay" % ride["id"]).json
        self.assertEqual((p["payment_status"], p["demo"], p["handle"], p["deeplink"]), ("paid", True, "", ""))


if __name__ == "__main__":
    unittest.main()

"""Shared helpers for the delivery, custody, relay, tracking, fuel and freight contract tests (BE part 2).

Everything here talks to the running server through rbclient.Client; nothing starts a process. Two helpers
(`sql`, `sql_write`) open the isolated SQLite file read/write for the few things HTTP cannot do (planting
a corrupted proof name, filling a quota, bulk-inserting fuel logs).
"""
import base64
import os
import sqlite3
import struct
import zlib

from rbclient import Client, data_dir, new_driver, new_user, ride_body, server_config

# A real 48x32 JPEG made with GD (no Exif); the tests build every other image they need.
JPEG_B64 = (
    "/9j/4AAQSkZJRgABAQEAYABgAAD//gA7Q1JFQVRPUjogZ2QtanBlZyB2MS4wICh1c2luZyBJSkcgSlBFRyB2ODApLCBxdWFsaXR5ID0gNzAK/9sAQwAK"
    "BwcIBwYKCAgICwoKCw4YEA4NDQ4dFRYRGCMfJSQiHyIhJis3LyYpNCkhIjBBMTQ5Oz4+PiUuRElDPEg3PT47/9sAQwEKCwsODQ4cEBAcOygiKDs7Ozs7"
    "Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7/8AAEQgAIAAwAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAAB"
    "AgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5"
    "OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh"
    "4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEH"
    "YXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKT"
    "lJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/aAAwDAQACEQMRAD8AyqKKnsrOa/vYbSAZ"
    "kmYKODge5x2HU+1fVtpK7Plkm3ZEFFeo6X4P0nTo/wB5At3KRhnnUMO2cL0HI9zz1qW/8KaNfxBDZpbsOj26iMjp6DB6dwa895hT5rWdjv8AqFTlvdXP"
    "KaKvaxpU2jalJZTHdtwUcKQHU9CP5fUGqNehGSkro4ZRcXZhVvTL+TS9SgvYhloWyV/vDoR3xkEjNVKKGk1ZiTad0ev6Xrmn6xHus7hWcDLRNw69M5H4"
    "gZHHvUt/qdjpcQlvblIVPQHkt06AcnqOleN0V5ry6PN8Wh6X9oS5fh1NPxDrB1vVnuwrJEAEiVsZCj1x6kk/jisyiivRjFRiorZHnSk5NyZ//9k="
)


def make_png(w=32, h=32, pad_to=None, rgb=(40, 160, 90)):
    """A valid w x h PNG; `pad_to` appends zero bytes after IEND up to exactly that many bytes (size-limit tests)."""
    def chunk(t, d):
        c = struct.pack(">I", len(d)) + t + d
        return c + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    raw = b"".join(b"\x00" + bytes(rgb) * w for _ in range(h))
    png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
           + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))
    if pad_to is not None:
        assert pad_to >= len(png)
        png += b"\x00" * (pad_to - len(png))
    return png


def fake_png_header(w, h):
    """Only a header that DECLARES w x h (what a dimension check sees); the pixel data is nonsense."""
    def chunk(t, d):
        c = struct.pack(">I", len(d)) + t + d
        return c + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(b"\x00\x00\x00")) + chunk(b"IEND", b""))


def jpeg_bytes():
    return base64.b64decode(JPEG_B64)


def jpeg_with_exif(jpg=None):
    """Insert an APP1 'Exif' segment (with a recognisable fake GPS payload) right after SOI."""
    jpg = jpg or jpeg_bytes()
    payload = b"Exif\x00\x00" + b"GPSLATITUDE-FAKE-37.7749" * 4
    seg = b"\xff\xe1" + struct.pack(">H", len(payload) + 2) + payload
    return jpg[:2] + seg + jpg[2:]


def data_url(raw, mime="image/jpeg"):
    return "data:%s;base64,%s" % (mime, base64.b64encode(raw).decode())


def jpeg_url():
    return data_url(jpeg_bytes())


def png_url(**kw):
    return data_url(make_png(**kw), "image/png")


# ------------------------------------------------------------------ database access (read/write, tests only)
def db_file():
    return os.path.join(data_dir(), "rideshareb.sqlite")


def sql(query, args=()):
    con = sqlite3.connect(db_file(), timeout=15)
    try:
        con.row_factory = sqlite3.Row
        return [dict(r) for r in con.execute(query, args).fetchall()]
    finally:
        con.close()


def sql_write(query, args=()):
    con = sqlite3.connect(db_file(), timeout=15)
    try:
        con.execute("PRAGMA busy_timeout=15000")
        cur = con.execute(query, args)
        con.commit()
        return cur.rowcount
    finally:
        con.close()


def sql_many(query, rows):
    con = sqlite3.connect(db_file(), timeout=15)
    try:
        con.execute("PRAGMA busy_timeout=15000")
        con.executemany(query, rows)
        con.commit()
    finally:
        con.close()


def proof_files():
    d = os.path.join(data_dir(), "proof")
    return sorted(os.listdir(d)) if os.path.isdir(d) else []


# ------------------------------------------------------------------ ride helpers
def delivery_body(**over):
    """A valid POST /rides body for a small standard delivery (6 mi, no relay, cash)."""
    b = {"kind": "delivery", "mode": "dropoff", "tier": "standard", "pickup_address": "500 Mission St, San Francisco, CA",
         "dropoff_address": "2100 Webster St, Oakland, CA", "distance_miles": 6, "item_desc": "Box of ceramics",
         "item_size": "small", "recipient_name": "Sam Lee", "recipient_phone": "+14155550123", "handoff_instructions": "Ring twice",
         "leave_with": "recipient", "relay": False, "payment_method": "cash"}
    b.update(over)
    return b


def book_delivery(rider, **over):
    r = rider.post("/rides", delivery_body(**over))
    assert r.status == 201, r
    return r.json


def arriving(driver, rid):
    r = driver.post("/rides/%d/status" % rid, {"status": "arriving"})
    assert r.status == 200, r
    return r


def accepted_delivery(rider=None, driver=None, **over):
    """Book a delivery and have `driver` accept it. Returns (rider, driver, owner view of the ride)."""
    rider = rider or new_user()
    driver = driver or new_driver()
    ride = book_delivery(rider, **over)
    a = driver.post("/rides/%d/accept" % ride["id"])
    assert a.status == 200, a
    return rider, driver, ride


def arriving_delivery(rider=None, driver=None, **over):
    rider, driver, ride = accepted_delivery(rider, driver, **over)
    arriving(driver, ride["id"])
    return rider, driver, ride


def in_transit_delivery(rider=None, driver=None, **over):
    """Delivery picked up and on its way. Returns (rider, driver, owner view with the PINs)."""
    rider, driver, ride = arriving_delivery(rider, driver, **over)
    p = driver.post("/rides/%d/pickup" % ride["id"], {"pin": ride["pins"]["pickup"]})
    assert p.status == 200, p
    return rider, driver, ride


def other_pin(pin):
    """A well-formed PIN that is not `pin`."""
    return "0000" if pin != "0000" else "1111"

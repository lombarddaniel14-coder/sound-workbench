"""Tests for server.py (Sound Workbench v2).

    python -B -m unittest tests/test_server.py        (from the app folder)

Every run copies the app (server.py, web/, kit/, sounds/) into a fresh folder in the
system temp folder and starts the server there with --no-reveal, on port 8795 when it
is free (any free port otherwise). The real data/ is never read or written. The audio
tests make their test files with ffmpeg in that temp folder and skip without ffmpeg.
Set SW_KEEP_TEST_DIR=1 to keep the temp folder for a look afterwards.
"""
from __future__ import annotations

import array
import hashlib
import http.client
import json
import math
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import quote

APP = Path(__file__).resolve().parent.parent
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
FFMPEG = shutil.which("ffmpeg")
FFPROBE = shutil.which("ffprobe")
NODE = shutil.which("node")
TONE = 1.234   # seconds in every generated test file
MB = 1024 * 1024

TMP: Path | None = None
MAIN = None    # the server most tests talk to
MEDIA: dict[str, Path] = {}


# ----------------------------------------------------------------- helpers --

def free_port(preferred: int = 8795) -> int:
    for port in (preferred, 0):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            s.bind(("127.0.0.1", port))
            return s.getsockname()[1]
        except OSError:
            continue
        finally:
            s.close()
    raise RuntimeError("no free port")


def copy_app(dest: Path) -> Path:
    """server.py, web/, kit/ and sounds/ into dest. Files only: folder attributes are not
    copied, because OneDrive marks folders read-only and Windows then won't remove them."""
    dest.mkdir(parents=True)
    shutil.copyfile(APP / "server.py", dest / "server.py")
    for d in ("web", "kit", "sounds"):
        for folder, subdirs, files in os.walk(APP / d):
            subdirs[:] = [s for s in subdirs if s not in ("node_modules", "__pycache__")]
            target = dest / Path(folder).relative_to(APP)
            target.mkdir(parents=True, exist_ok=True)
            for f in files:
                shutil.copyfile(Path(folder) / f, target / f)
    return dest


def run(args: list[str], timeout: float = 60) -> subprocess.CompletedProcess:
    return subprocess.run(args, capture_output=True, timeout=timeout, stdin=subprocess.DEVNULL, creationflags=NO_WINDOW)


def ffprobe(path: Path) -> dict:
    out = run([FFPROBE, "-v", "error", "-show_entries",
               "stream=codec_name,channels,sample_rate,bit_rate,duration:format=duration,bit_rate",
               "-of", "json", str(path)])
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)


def make_tone(path: Path, codec: list[str], freq: int = 440, seconds: float = TONE, rate: int = 48000, channels: int = 2):
    out = run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi",
               "-i", f"sine=frequency={freq}:duration={seconds}:sample_rate={rate}",
               "-ac", str(channels), *codec, str(path)])
    assert out.returncode == 0, out.stderr
    return path


def decode_mp3(path: Path) -> array.array:
    """The samples ffmpeg decodes from a file, as mono 44.1 kHz floats."""
    out = run([FFMPEG, "-hide_banner", "-loglevel", "error", "-i", str(path),
               "-f", "f32le", "-ac", "1", "-ar", "44100", "-"])
    assert out.returncode == 0, out.stderr
    samples = array.array("f")
    samples.frombytes(out.stdout)
    if sys.byteorder == "big":
        samples.byteswap()
    return samples


def rms_db(samples) -> float:
    return 10 * math.log10(sum(x * x for x in samples) / len(samples))


def peak_of_wav(path: Path) -> int:
    with wave.open(str(path), "rb") as w:
        assert w.getsampwidth() == 2
        a = array.array("h", w.readframes(w.getnframes()))
    return max(abs(x) for x in a)


class Resp:
    def __init__(self, r: http.client.HTTPResponse, body: bytes):
        self.status, self.body, self.msg = r.status, body, r.msg

    def header(self, name: str):
        return self.msg.get(name)

    def json(self):
        return json.loads(self.body.decode("utf-8"))


class Server:
    """One server process on a copy of the app."""

    def __init__(self, root: Path):
        self.root, self.port, self.proc, self.logf = root, None, None, None

    @property
    def data(self) -> Path:
        return self.root / "data"

    def start(self, port: int | None = None):
        self.port = port or free_port(0)
        self.logf = open(self.root / "server.log", "ab")
        self.proc = subprocess.Popen([sys.executable, "-B", "server.py", "--port", str(self.port), "--no-reveal"],
                                     cwd=str(self.root), stdin=subprocess.DEVNULL, stdout=self.logf,
                                     stderr=subprocess.STDOUT, creationflags=NO_WINDOW)
        deadline = time.time() + 20
        while time.time() < deadline:
            if self.proc.poll() is not None:
                raise RuntimeError("server exited: " + (self.root / "server.log").read_text("utf-8", "replace"))
            try:
                if self.get("/api/status").status == 200:
                    return self
            except OSError:
                time.sleep(0.1)
        raise RuntimeError("server did not start")

    def stop(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(10)
        self.proc = None
        if self.logf:
            self.logf.close()
            self.logf = None

    def request(self, method: str, path: str, body: bytes | None = None, headers: dict | None = None,
                json_body=None, conn: http.client.HTTPConnection | None = None) -> Resp:
        h = {"Host": f"127.0.0.1:{self.port}"}
        if json_body is not None:
            body = json.dumps(json_body).encode("utf-8")
            h["Content-Type"] = "application/json"
        h.update(headers or {})
        c = conn or http.client.HTTPConnection("127.0.0.1", self.port, timeout=60)
        try:
            c.request(method, path, body=body, headers=h)
            r = c.getresponse()
            return Resp(r, r.read())
        finally:
            if conn is None:
                c.close()

    def get(self, path, **kw):
        return self.request("GET", path, **kw)

    def put(self, path, value, **kw):
        return self.request("PUT", path, json_body=value, **kw)

    def post(self, path, value, **kw):
        return self.request("POST", path, json_body=value, **kw)

    def post_bytes(self, path, data: bytes, ctype: str = "application/octet-stream", **kw):
        return self.request("POST", path, body=data, headers={"Content-Type": ctype}, **kw)

    def raw(self, data: bytes, timeout: float = 15) -> tuple[int, dict, bytes]:
        """Send bytes on a fresh socket; read one response (status, headers, body)."""
        s = socket.create_connection(("127.0.0.1", self.port), timeout=timeout)
        try:
            s.sendall(data)
            buf = b""
            while b"\r\n\r\n" not in buf:
                chunk = s.recv(65536)
                if not chunk:
                    break
                buf += chunk
            head, _, rest = buf.partition(b"\r\n\r\n")
            lines = head.decode("latin-1").split("\r\n")
            status = int(lines[0].split()[1])
            headers = {k.strip().lower(): v.strip() for k, v in (ln.split(":", 1) for ln in lines[1:] if ":" in ln)}
            need = int(headers.get("content-length", "0"))
            while len(rest) < need:
                chunk = s.recv(65536)
                if not chunk:
                    break
                rest += chunk
            return status, headers, rest[:need]
        finally:
            s.close()


def sound(pid: str, sid: str, **over) -> dict:
    s = {
        "v": 2, "id": sid, "name": "Coin pickup", "project": pid, "slot": None, "tier": "small",
        "layers": [
            {"id": "l_1", "name": "Pan", "kind": "notes", "start": 0, "gainDb": 0, "mute": False, "solo": False,
             "notes": [{"v": "pan", "n": "Bb4", "at": 0, "len": 0.09, "lv": 1}],
             "fx": [{"id": "o_1", "type": "reverb", "on": True, "from": 0.1, "to": 0.3, "params": {"size": 0.6}}]},
            {"id": "l_2", "name": "Door", "kind": "audio", "start": 0.2, "gainDb": -3, "mute": False, "solo": False,
             "audio": {"file": "audio/9f2c0e1ab4cd.wav", "name": "door.mp3", "duration": 1.82}, "fx": []},
            {"id": "l_3", "name": "Coin", "kind": "gen", "start": 0, "gainDb": 0, "mute": True, "solo": False,
             "gen": {"type": "coin", "params": {"freq": 0.4}, "seed": 7}, "fx": []},
        ],
        "fx": [{"id": "o_2", "type": "normalize", "on": True, "params": {"peak": -1}}],
        "from": None,
    }
    s.update(over)
    return s


def setUpModule():
    global TMP, MAIN
    TMP = Path(tempfile.mkdtemp(prefix="sw-server-test-"))
    MAIN = Server(copy_app(TMP / "app")).start(free_port(8795))
    if FFMPEG:
        media = TMP / "media"
        media.mkdir()
        MEDIA["wav"] = make_tone(media / "tone.wav", ["-c:a", "pcm_s16le"])
        MEDIA["mp3"] = make_tone(media / "tone.mp3", ["-c:a", "libmp3lame", "-b:a", "192k"])
        MEDIA["ogg"] = make_tone(media / "tone.ogg", ["-c:a", "libvorbis", "-q:a", "4"])
        MEDIA["flac"] = make_tone(media / "tone.flac", ["-c:a", "flac"])
        MEDIA["m4a"] = make_tone(media / "tone.m4a", ["-c:a", "aac", "-b:a", "128k"])
        MEDIA["aiff"] = make_tone(media / "tone.aiff", ["-c:a", "pcm_s16be"])
        MEDIA["mono"] = make_tone(media / "mono.wav", ["-c:a", "pcm_s16le"], freq=660, seconds=0.5, rate=44100, channels=1)


def tearDownModule():
    if MAIN:
        MAIN.stop()
    if TMP and not os.environ.get("SW_KEEP_TEST_DIR"):
        shutil.rmtree(TMP, ignore_errors=True)   # the system temp folder, never the vault


# ------------------------------------------------------------------ v1 -----

class V1Routes(unittest.TestCase):
    def test_page_kit_and_today_sounds(self):
        r = MAIN.get("/")
        self.assertEqual(r.status, 200)
        self.assertTrue(r.header("Content-Type").startswith("text/html"))
        self.assertEqual(r.header("Cache-Control"), "no-store")
        r = MAIN.get("/web/app.js")
        self.assertEqual(r.status, 200)
        self.assertTrue(r.header("Content-Type").startswith("text/javascript"))
        self.assertEqual(r.header("Cache-Control"), "no-store")
        r = MAIN.get("/kit/moments.js")
        self.assertEqual((r.status, r.header("Cache-Control")), (200, "no-store"))
        self.assertEqual(r.body, (APP / "kit" / "moments.js").read_bytes())
        r = MAIN.get("/sounds/today/select-a-soft-note.mp3")
        if (APP / "sounds" / "today" / "select-a-soft-note.mp3").is_file():
            self.assertEqual((r.status, r.header("Content-Type")), (200, "audio/mpeg"))
            self.assertIsNone(r.header("Cache-Control"))
        else:   # a public clone: the game's shipped sounds aren't in the repository
            self.assertEqual(r.status, 404)
        r = MAIN.request("HEAD", "/kit/moments.js")
        self.assertEqual(r.status, 200)
        self.assertEqual(r.body, b"")
        self.assertEqual(int(r.header("Content-Length")), (APP / "kit" / "moments.js").stat().st_size)

    def test_picks(self):
        r = MAIN.get("/api/picks")
        self.assertEqual(r.status, 200)
        self.assertIsInstance(r.json(), dict)
        self.assertEqual(r.header("Cache-Control"), "no-store")
        picks = {"tap": "tap-a", "checkin": "today", "sheetOpen": "sheetOpen-c"}
        self.assertEqual(MAIN.put("/api/picks", picks).json(), {"ok": True})
        self.assertEqual(MAIN.get("/api/picks").json(), picks)
        self.assertEqual(json.loads((MAIN.data / "picks.json").read_text("utf-8")), picks)
        r = MAIN.put("/api/picks", ["tap"])
        self.assertEqual(r.status, 400)
        self.assertEqual(r.json()["error"], "picks must be a JSON object")
        r = MAIN.put("/api/picks", {"tap": "a b"})
        self.assertEqual(r.status, 400)
        r = MAIN.request("PUT", "/api/picks", body=b"{}", headers={"Content-Type": "text/plain"})
        self.assertEqual(r.status, 415)
        r = MAIN.request("HEAD", "/api/picks")
        self.assertEqual((r.status, r.body), (200, b""))

    def test_custom(self):
        self.assertIsInstance(MAIN.get("/api/custom").json(), list)
        recipes = [{"id": "tap-x1", "moment": "tap", "label": "Soft wood",
                    "notes": [{"v": "wood", "n": "Eb5", "at": 0, "len": 0.08, "lv": 1}]}]
        self.assertEqual(MAIN.put("/api/custom", recipes).status, 200)
        self.assertEqual(MAIN.get("/api/custom").json(), recipes)
        r = MAIN.put("/api/custom", recipes + recipes)
        self.assertEqual(r.status, 400)
        self.assertIn("used twice", r.json()["error"])
        r = MAIN.request("PUT", "/api/custom", body=b"[1,", headers={"Content-Type": "application/json"})
        self.assertEqual((r.status, r.json()["error"]), (400, "body is not valid JSON"))
        r = MAIN.request("PUT", "/api/custom", body=b" " * (4 * MB + 1), headers={"Content-Type": "application/json"})
        self.assertEqual((r.status, r.json()["error"]), (413, "body too large"))


# ------------------------------------------------------------- projects ----

class Projects(unittest.TestCase):
    def test_status(self):
        j = MAIN.get("/api/status").json()
        self.assertEqual(j["version"], 2)
        self.assertEqual(j["ffmpeg"], bool(FFMPEG))
        self.assertFalse(j["reveal"])

    def test_outposts_project_from_moments(self):
        projects = MAIN.get("/api/projects").json()
        self.assertEqual(projects[0]["id"], "outposts")
        self.assertEqual(projects[0]["kind"], "outposts")
        self.assertIsInstance(projects[0]["soundCount"], int)
        p = MAIN.get("/api/projects/outposts").json()
        self.assertEqual((p["id"], p["name"], p["kind"]), ("outposts", "Outposts", "outposts"))
        self.assertEqual(p["key"], ["Eb", "F", "G", "Bb", "C"])
        self.assertEqual(len(p["slots"]), 23)
        self.assertEqual(p["slots"][0], {"id": "tap", "name": "Tap", "what": "Any button, tab or tile.",
                                         "tier": "tap", "family": "touch"})
        if NODE:
            url = (MAIN.root / "kit" / "moments.js").as_uri()
            out = run([NODE, "-e", f"import({json.dumps(url)}).then(m => process.stdout.write(JSON.stringify(m.MOMENTS)))"])
            self.assertEqual(out.returncode, 0, out.stderr)
            moments = json.loads(out.stdout)
            self.assertEqual(p["slots"], [{k: m[k] for k in ("id", "name", "what", "tier", "family")} for m in moments])
        # The migration ran once even though there was no custom.json.
        record = json.loads((MAIN.data / "migrations.json").read_text("utf-8"))["customToOutposts"]
        self.assertEqual((record["found"], record["sounds"]), (False, []))

    def test_create_game_project(self):
        r = MAIN.post("/api/projects", {"name": "Star Fighter",
                                         "slots": ["Laser", {"name": "Explosion", "tier": "big", "what": "Ship blows up."}, "Laser"]})
        self.assertEqual(r.status, 201)
        p = r.json()
        self.assertEqual((p["id"], p["name"], p["kind"], p["key"]), ("star-fighter", "Star Fighter", "game", None))
        self.assertEqual([s["id"] for s in p["slots"]], ["laser", "explosion", "laser-2"])
        self.assertEqual(p["slots"][1], {"id": "explosion", "name": "Explosion", "what": "Ship blows up.", "tier": "big"})
        self.assertTrue((MAIN.data / "projects" / "star-fighter" / "project.json").is_file())
        self.assertEqual(MAIN.get("/api/projects/star-fighter").json(), p)
        # Same name again: a unique id.
        self.assertEqual(MAIN.post("/api/projects", {"name": "Star Fighter"}).json()["id"], "star-fighter-2")
        self.assertEqual(MAIN.post("/api/projects", {"name": "!!!"}).json()["id"], "game")
        self.assertEqual(MAIN.post("/api/projects", {"name": "Outposts"}).json()["id"], "outposts-2")
        listed = {p["id"]: p for p in MAIN.get("/api/projects").json()}
        self.assertEqual(listed["star-fighter"], {"id": "star-fighter", "name": "Star Fighter", "kind": "game", "soundCount": 0})
        self.assertEqual(list(listed)[0], "outposts")

    def test_create_refusals(self):
        for body, status in [({}, 400), ({"name": ""}, 400), ({"name": "x" * 81}, 400), ([], 400),
                             ({"name": "A", "slots": "Laser"}, 400), ({"name": "A", "slots": [{"name": "L", "tier": "huge"}]}, 400),
                             ({"name": "A", "slots": [{"id": "a", "name": "L"}, {"id": "a", "name": "M"}]}, 400),
                             ({"name": "A", "slots": [{"id": "a b", "name": "L"}]}, 400),
                             ({"name": "A", "key": ["H"]}, 400)]:
            with self.subTest(body=body):
                r = MAIN.post("/api/projects", body)
                self.assertEqual(r.status, status)
                self.assertIsInstance(r.json()["error"], str)
        r = MAIN.request("POST", "/api/projects", body=b'{"name":"A"}', headers={"Content-Type": "text/plain"})
        self.assertEqual(r.status, 415)

    def test_edit_game_project(self):
        p = MAIN.post("/api/projects", {"name": "Puzzle Box", "slots": ["Click"]}).json()
        p["name"] = "Puzzle Box Deluxe"
        p["slots"].append({"id": "win", "name": "Win", "what": "Level solved.", "tier": "big"})
        p["key"] = ["C", "D", "E", "G", "A"]
        r = MAIN.put(f"/api/projects/{p['id']}", p)
        self.assertEqual(r.status, 200, r.body)
        self.assertEqual(MAIN.get(f"/api/projects/{p['id']}").json(), p)
        r = MAIN.put(f"/api/projects/{p['id']}", dict(p, id="other"))
        self.assertEqual(r.status, 400)
        r = MAIN.put(f"/api/projects/{p['id']}", dict(p, kind="outposts"))
        self.assertEqual(r.status, 400)
        r = MAIN.put("/api/projects/no-such-game", dict(p, id="no-such-game"))
        self.assertEqual(r.status, 404)

    def test_outposts_slots_are_fixed(self):
        p = MAIN.get("/api/projects/outposts").json()
        self.assertEqual(MAIN.put("/api/projects/outposts", p).status, 200)
        changed = dict(p, slots=p["slots"][:-1])
        r = MAIN.put("/api/projects/outposts", changed)
        self.assertEqual(r.status, 400)
        self.assertIn("moments", r.json()["error"])
        self.assertEqual(len(MAIN.get("/api/projects/outposts").json()["slots"]), 23)

    def test_bad_project_ids(self):
        for pid in ("Outposts", "a.b", "..", "a%2Fb", "x" * 65, "%2e%2e"):
            with self.subTest(pid=pid):
                r = MAIN.get(f"/api/projects/{pid}")
                self.assertEqual(r.status, 400)
                self.assertIn("error", r.json())
        self.assertEqual(MAIN.get("/api/projects/nope").status, 404)


# --------------------------------------------------------------- sounds ----

class Sounds(unittest.TestCase):
    def test_save_list_and_stamps(self):
        a = MAIN.put("/api/projects/outposts/sounds/s_order_a", sound("outposts", "s_order_a"))
        self.assertEqual(a.status, 200, a.body)
        a = a.json()
        self.assertEqual(a["created"], a["updated"])
        self.assertTrue(a["created"].endswith("Z"))
        on_disk = json.loads((MAIN.data / "projects/outposts/sounds/s_order_a.json").read_text("utf-8"))
        self.assertEqual(on_disk, a)
        self.assertEqual(MAIN.get("/api/projects/outposts/sounds/s_order_a").json(), a)
        time.sleep(0.02)
        b = MAIN.put("/api/projects/outposts/sounds/s_order_b", sound("outposts", "s_order_b", name="Second")).json()
        ids = [s["id"] for s in MAIN.get("/api/projects/outposts/sounds").json()]
        self.assertLess(ids.index("s_order_b"), ids.index("s_order_a"))
        time.sleep(0.02)
        # Saving again keeps created (even if the body says otherwise) and moves it to the top.
        again = MAIN.put("/api/projects/outposts/sounds/s_order_a",
                         sound("outposts", "s_order_a", name="Renamed", created="1999-01-01T00:00:00Z")).json()
        self.assertEqual(again["created"], a["created"])
        self.assertGreater(again["updated"], b["updated"])
        listed = MAIN.get("/api/projects/outposts/sounds").json()
        self.assertEqual(listed[0]["id"], "s_order_a")
        self.assertEqual(listed[0]["name"], "Renamed")

    def test_sound_count(self):
        pid = MAIN.post("/api/projects", {"name": "Counter"}).json()["id"]
        for i in range(3):
            self.assertEqual(MAIN.put(f"/api/projects/{pid}/sounds/s_{i}", sound(pid, f"s_{i}")).status, 200)
        listed = {p["id"]: p for p in MAIN.get("/api/projects").json()}
        self.assertEqual(listed[pid]["soundCount"], 3)

    def test_chain_holds_128_steps(self):
        # The app allows 128 steps a chain (kit/sound.js SOUND_LIMITS.steps); the server saves them all.
        pid = MAIN.post("/api/projects", {"name": "Long chain"}).json()["id"]
        def chain(n, p):
            return [{"id": f"{p}_{i}", "type": "cut", "on": True, "from": 0.01 * i, "to": 0.01 * i + 0.005, "params": {}}
                    for i in range(n)]
        base = sound(pid, "s_chain")
        full = dict(base, fx=chain(128, "o"), layers=[dict(base["layers"][0], fx=chain(128, "l"))] + base["layers"][1:])
        self.assertEqual(MAIN.put(f"/api/projects/{pid}/sounds/s_chain", full).status, 200)
        for body in (dict(base, fx=chain(129, "o")),
                     dict(base, layers=[dict(base["layers"][0], fx=chain(129, "l"))] + base["layers"][1:])):
            r = MAIN.put(f"/api/projects/{pid}/sounds/s_chain", body)
            self.assertEqual(r.status, 400, r.body)
            self.assertIn("128", r.json()["error"])

    def test_validation(self):
        base = sound("outposts", "s_valid")
        bad = {
            "project mismatch": dict(base, project="star-fighter"),
            "id mismatch": dict(base, id="s_other"),
            "version": dict(base, v=1),
            "tier": dict(base, tier="huge"),
            "slot": dict(base, slot="not a slot"),
            "name": dict(base, name=7),
            "layers": dict(base, layers={}),
            "fx": dict(base, fx="reverb"),
            "kind": dict(base, layers=[dict(base["layers"][0], kind="video")]),
            "dup layer": dict(base, layers=[base["layers"][0], base["layers"][0]]),
            "audio file": dict(base, layers=[dict(base["layers"][1], audio={"file": "../../x.wav"})]),
            "gen": dict(base, layers=[dict(base["layers"][2], gen={"params": {}})]),
            "op type": dict(base, fx=[{"id": "o_9", "on": True}]),
            "op region": dict(base, fx=[{"id": "o_9", "type": "gain", "from": "start"}]),
            "notes": dict(base, layers=[dict(base["layers"][0], notes=[1, 2])]),
            "gain": dict(base, layers=[dict(base["layers"][0], gainDb="loud")]),
            "mute": dict(base, layers=[dict(base["layers"][0], mute=1)]),
            "not object": [base],
        }
        for what, body in bad.items():
            with self.subTest(what=what):
                r = MAIN.put("/api/projects/outposts/sounds/s_valid", body)
                self.assertEqual(r.status, 400, r.body)
                self.assertIsInstance(r.json()["error"], str)
        for raw in (b'{"v": 2, "gainDb": NaN}', b'{"v": 2, "gainDb": Infinity}', b'{"v": 2, "gainDb": 1e999}'):
            with self.subTest(raw=raw):
                r = MAIN.request("PUT", "/api/projects/outposts/sounds/s_valid", body=raw,
                                 headers={"Content-Type": "application/json"})
                self.assertEqual(r.status, 400)
        self.assertFalse((MAIN.data / "projects/outposts/sounds/s_valid.json").exists())
        self.assertEqual(MAIN.put("/api/projects/outposts/sounds/s_valid", base).status, 200)

    def test_size_limit_and_bad_ids(self):
        big = sound("outposts", "s_big", name="Big")
        big["layers"][0]["notes"] = [{"v": "pan", "n": "Bb4", "at": 0, "len": 0.09, "lv": 1, "pad": "x" * 1000}] * 2100
        r = MAIN.put("/api/projects/outposts/sounds/s_big", big)
        self.assertEqual(r.status, 413)
        self.assertIn("2 MB", r.json()["error"])
        for sid in ("S_UPPER", "s.dot", "s%2F..%2Fx", "x" * 65):
            with self.subTest(sid=sid):
                self.assertEqual(MAIN.put(f"/api/projects/outposts/sounds/{sid}", sound("outposts", sid)).status, 400)
        self.assertEqual(MAIN.put("/api/projects/nope/sounds/s_1", sound("nope", "s_1")).status, 404)
        self.assertEqual(MAIN.get("/api/projects/outposts/sounds/s_missing").status, 404)

    def test_trash_moves_never_deletes(self):
        sid = "s_trash_me"
        first = MAIN.put(f"/api/projects/outposts/sounds/{sid}", sound("outposts", sid, name="One")).json()
        r = MAIN.request("DELETE", f"/api/projects/outposts/sounds/{sid}")
        self.assertEqual(r.status, 200, r.body)
        self.assertEqual(r.json()["trashed"], f"trash/{sid}.json")
        trash = MAIN.data / "projects/outposts/trash"
        self.assertEqual(json.loads((trash / f"{sid}.json").read_text("utf-8")), first)
        self.assertFalse((MAIN.data / f"projects/outposts/sounds/{sid}.json").exists())
        self.assertNotIn(sid, [s["id"] for s in MAIN.get("/api/projects/outposts/sounds").json()])
        self.assertEqual(MAIN.get(f"/api/projects/outposts/sounds/{sid}").status, 404)
        self.assertEqual(MAIN.request("DELETE", f"/api/projects/outposts/sounds/{sid}").status, 404)
        # The same id trashed again keeps both copies.
        MAIN.put(f"/api/projects/outposts/sounds/{sid}", sound("outposts", sid, name="Two"))
        second = MAIN.request("DELETE", f"/api/projects/outposts/sounds/{sid}").json()["trashed"]
        self.assertNotEqual(second, f"trash/{sid}.json")
        self.assertEqual(json.loads((MAIN.data / "projects/outposts" / second).read_text("utf-8"))["name"], "Two")
        self.assertEqual(json.loads((trash / f"{sid}.json").read_text("utf-8"))["name"], "One")


# ---------------------------------------------------------------- audio ----

@unittest.skipUnless(FFMPEG and FFPROBE, "needs ffmpeg and ffprobe")
class Audio(unittest.TestCase):
    def upload(self, data: bytes, name: str | None, pid: str = "outposts", **kw):
        q = f"?name={quote(name)}" if name is not None else ""
        return MAIN.post_bytes(f"/api/projects/{pid}/audio{q}", data, **kw)

    def test_formats_become_mono_44k_wav(self):
        for fmt in ("wav", "mp3", "ogg", "flac", "m4a", "aiff"):
            with self.subTest(fmt=fmt):
                data = MEDIA[fmt].read_bytes()
                h = hashlib.sha1(data).hexdigest()[:12]
                r = self.upload(data, f"door.{fmt}")
                self.assertEqual(r.status, 200, r.body)
                j = r.json()
                self.assertEqual((j["file"], j["name"], j["reused"]), (f"audio/{h}.wav", f"door.{fmt}", False))
                self.assertAlmostEqual(j["duration"], TONE, delta=0.010)
                wav_path = MAIN.data / "projects/outposts" / j["file"]
                info = ffprobe(wav_path)
                st = info["streams"][0]
                self.assertEqual((st["codec_name"], st["channels"], st["sample_rate"]), ("pcm_s16le", 1, "44100"))
                self.assertAlmostEqual(float(info["format"]["duration"]), TONE, delta=0.010)
                self.assertAlmostEqual(float(info["format"]["duration"]), j["duration"], delta=0.001)
                with wave.open(str(wav_path), "rb") as w:
                    self.assertEqual((w.getnchannels(), w.getframerate(), w.getsampwidth()), (1, 44100, 2))
                original = MAIN.data / "projects/outposts/audio/originals" / f"{h}.{fmt}"
                self.assertEqual(j["original"], f"audio/originals/{h}.{fmt}")
                self.assertEqual(original.read_bytes(), data)
                served = MAIN.get(f"/data/projects/outposts/{j['file']}")
                self.assertEqual((served.status, served.header("Content-Type")), (200, "audio/wav"))
                self.assertEqual(served.body, wav_path.read_bytes())
                self.assertIn("immutable", served.header("Cache-Control"))

    def test_stereo_downmix_keeps_level(self):
        data = MEDIA["wav"].read_bytes()
        j = self.upload(data, "level.wav").json()
        before = peak_of_wav(MEDIA["wav"])
        after = peak_of_wav(MAIN.data / "projects/outposts" / j["file"])
        self.assertAlmostEqual(after / before, 1.0, delta=0.05)

    def test_same_bytes_stored_once(self):
        data = make_tone(TMP / "media" / "kick.flac", ["-c:a", "flac"], freq=550).read_bytes()
        first = self.upload(data, "kick.flac").json()
        self.assertFalse(first["reused"])
        wav_path = MAIN.data / "projects/outposts" / first["file"]
        mtime = wav_path.stat().st_mtime_ns
        again = self.upload(data, "kick copy.flac")
        self.assertEqual(again.status, 200)
        again = again.json()
        self.assertEqual((again["file"], again["name"], again["reused"]), (first["file"], "kick copy.flac", True))
        self.assertAlmostEqual(again["duration"], first["duration"], delta=1e-6)
        self.assertEqual(wav_path.stat().st_mtime_ns, mtime)
        h = first["file"][len("audio/"):-len(".wav")]
        self.assertEqual(len(list((MAIN.data / "projects/outposts/audio/originals").glob(f"{h}.*"))), 1)
        # Other bytes, another file.
        other = self.upload(MEDIA["mono"].read_bytes(), "kick.wav").json()
        self.assertNotEqual(other["file"], first["file"])
        self.assertAlmostEqual(other["duration"], 0.5, delta=0.002)

    def test_name_is_optional_and_sniffed(self):
        data = MEDIA["ogg"].read_bytes()
        j = self.upload(data, None)
        self.assertEqual(j.status, 200, j.body)
        self.assertTrue(j.json()["original"].endswith(".ogg"))
        self.assertEqual(j.json()["name"], "sound")
        self.assertEqual(self.upload(MEDIA["mp3"].read_bytes(), "clip.bin").status, 200)

    def test_refusals(self):
        r = self.upload(b"this is a text file, not a sound", "notes.txt")
        self.assertEqual(r.status, 415)
        self.assertIn("WAV", r.json()["error"])
        r = self.upload(b"NOT AUDIO " * 400, "broken.mp3")
        self.assertEqual(r.status, 400)
        self.assertIn("error", r.json())
        self.assertEqual(self.upload(b"", "empty.wav").status, 400)
        self.assertEqual(self.upload(MEDIA["wav"].read_bytes(), "a.wav", pid="nope").status, 404)
        self.assertEqual(self.upload(MEDIA["wav"].read_bytes(), "a.wav", ctype="text/plain").status, 415)
        self.assertEqual(self.upload(MEDIA["wav"].read_bytes(), "a.wav", ctype="multipart/form-data").status, 415)
        self.assertEqual(MAIN.get("/api/projects/outposts/audio").status, 405)

    def test_longer_than_ten_minutes(self):
        long_mp3 = TMP / "media" / "long.mp3"
        out = run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                   "anullsrc=r=8000:cl=mono", "-t", "660", "-c:a", "libmp3lame", "-b:a", "8k", str(long_mp3)], timeout=120)
        self.assertEqual(out.returncode, 0, out.stderr)
        r = self.upload(long_mp3.read_bytes(), "podcast.mp3")
        self.assertEqual(r.status, 400)
        self.assertIn("10 minutes", r.json()["error"])

    def test_fifty_megabyte_limit_keeps_connection(self):
        conn = http.client.HTTPConnection("127.0.0.1", MAIN.port, timeout=60)
        try:
            r = MAIN.post_bytes("/api/projects/outposts/audio?name=huge.wav", b"\0" * (50 * MB + 1), conn=conn)
            self.assertEqual(r.status, 413)
            self.assertIn("50 MB", r.json()["error"])
            self.assertNotEqual((r.header("Connection") or "").lower(), "close")
            sock = conn.sock
            r = MAIN.get("/api/status", conn=conn)
            self.assertEqual(r.status, 200)
            self.assertIs(conn.sock, sock)   # same connection: the refused body was read and dropped
            # Exactly 50 MB is not refused for its size (it is refused as not being a sound).
            r = MAIN.post_bytes("/api/projects/outposts/audio?name=zeros.wav", b"\0" * (50 * MB), conn=conn)
            self.assertEqual(r.status, 400)
            self.assertNotIn("50 MB", r.json()["error"])
        finally:
            conn.close()

    def test_expect_continue_refused_before_body(self):
        status, headers, body = MAIN.raw(
            f"POST /api/projects/outposts/audio?name=big.wav HTTP/1.1\r\nHost: 127.0.0.1:{MAIN.port}\r\n"
            f"Content-Type: application/octet-stream\r\nContent-Length: {60 * MB}\r\nExpect: 100-continue\r\n\r\n".encode())
        self.assertEqual(status, 413)
        self.assertEqual(headers.get("connection"), "close")
        self.assertIn("50 MB", json.loads(body)["error"])

    def test_data_route_serves_only_audio(self):
        j = self.upload(MEDIA["mono"].read_bytes(), "x.wav").json()
        h = j["file"][6:-4]
        self.assertEqual(MAIN.get(f"/data/projects/outposts/audio/originals/{h}.wav").status, 200)
        self.assertEqual(MAIN.request("HEAD", f"/data/projects/outposts/{j['file']}").body, b"")
        for path in ("/data/projects/outposts/project.json", "/data/projects/outposts/sounds/s_order_a.json",
                     "/data/custom.json", "/data/projects/outposts/audio/..%2F..%2Fproject.json",
                     "/data/projects/outposts/audio/../project.json", "/data/projects/../custom.json",
                     "/data/projects/Outposts/audio/x.wav", "/data/projects/outposts/audio/missing.wav"):
            with self.subTest(path=path):
                r = MAIN.get(path)
                self.assertEqual(r.status, 404)
                self.assertIn("error", r.json())
        self.assertEqual(MAIN.request("DELETE", f"/data/projects/outposts/{j['file']}").status, 405)


# --------------------------------------------------------------- export ----

@unittest.skipUnless(FFMPEG and FFPROBE, "needs ffmpeg and ffprobe")
class Export(unittest.TestCase):
    def export(self, data: bytes, name: str, fmt: str | None, pid: str = "outposts", **kw):
        q = f"?name={name}" + (f"&format={fmt}" if fmt else "")
        return MAIN.post_bytes(f"/api/projects/{pid}/export{q}", data, ctype=kw.pop("ctype", "audio/wav"), **kw)

    def test_wav_is_written_as_is(self):
        data = MEDIA["mono"].read_bytes()
        r = self.export(data, "Coin%20pickup", "wav")
        self.assertEqual(r.status, 200, r.body)
        j = r.json()
        self.assertEqual((j["file"], j["name"], j["format"]), ("exports/Coin pickup.wav", "Coin pickup.wav", "wav"))
        self.assertTrue(Path(j["path"]).is_absolute())
        self.assertEqual(Path(j["path"]), (MAIN.data / "projects/outposts/exports/Coin pickup.wav").resolve())
        self.assertEqual(Path(j["path"]).read_bytes(), data)
        self.assertEqual(j["bytes"], len(data))
        self.assertIs(j["replaced"], False)
        # No format means wav; the same name replaces the old file.
        again = self.export(MEDIA["wav"].read_bytes(), "Coin%20pickup.wav", None).json()
        self.assertEqual(again["path"], j["path"])
        self.assertIs(again["replaced"], True)
        self.assertEqual(Path(j["path"]).read_bytes(), MEDIA["wav"].read_bytes())

    def test_mp3_and_ogg(self):
        data = MEDIA["mono"].read_bytes()
        mp3 = self.export(data, "coin", "mp3")
        self.assertEqual(mp3.status, 200, mp3.body)
        info = ffprobe(Path(mp3.json()["path"]))
        st = info["streams"][0]
        self.assertEqual((st["codec_name"], st["sample_rate"], st["channels"]), ("mp3", "44100", 1))
        # VBR (-q:a 2): LAME's header says "Xing"; a CBR file would say "Info".
        head = Path(mp3.json()["path"]).read_bytes()[:4096]
        self.assertTrue(b"Xing" in head and b"Info" not in head, "the MP3 export is not VBR")
        self.assertAlmostEqual(float(info["format"]["duration"]), 0.5, delta=0.06)
        ogg = self.export(data, "coin", "ogg")
        self.assertEqual(ogg.status, 200, ogg.body)
        info = ffprobe(Path(ogg.json()["path"]))
        self.assertEqual((info["streams"][0]["codec_name"], info["streams"][0]["channels"]), ("vorbis", 1))
        self.assertAlmostEqual(float(info["format"]["duration"]), 0.5, delta=0.01)
        self.assertEqual(sorted(p.name for p in (MAIN.data / "projects/outposts/exports").glob("coin.*")),
                         ["coin.mp3", "coin.ogg"])

    def test_mp3_keeps_the_level(self):
        # A 1 kHz sine at half scale, as the app would send it (mono, 44.1 kHz, 16-bit).
        # CBR 160k decoded about 0.4 dB low; the MP3 must decode within 0.1 dB of the WAV
        # and within one MP3 frame (1152 samples) of its length.
        rate = 44100
        pcm = array.array("h", (round(0.5 * 32767 * math.sin(2 * math.pi * 1000 * i / rate)) for i in range(rate)))
        frames = array.array("h", pcm)
        if sys.byteorder == "big":
            frames.byteswap()   # WAV is little-endian
        src = TMP / "media" / "sine-1k-half.wav"
        with wave.open(str(src), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(rate)
            w.writeframes(frames.tobytes())
        r = self.export(src.read_bytes(), "level-check", "mp3")
        self.assertEqual(r.status, 200, r.body)
        decoded = decode_mp3(Path(r.json()["path"]))
        wav_db = rms_db([x / 32768 for x in pcm])
        self.assertAlmostEqual(wav_db, 20 * math.log10(0.5 / math.sqrt(2)), delta=0.01)
        self.assertAlmostEqual(rms_db(decoded), wav_db, delta=0.1)
        self.assertLessEqual(abs(len(decoded) - len(pcm)), 1152)

    def test_same_name_says_replaced(self):
        exports = MAIN.data / "projects/outposts/exports"
        first_bytes = MEDIA["mono"].read_bytes()
        second_bytes = make_tone(TMP / "media" / "dupe-second.wav", ["-c:a", "pcm_s16le"], freq=880,
                                 seconds=0.8, rate=44100, channels=1).read_bytes()
        for fmt in ("wav", "mp3"):
            with self.subTest(fmt=fmt):
                first = self.export(first_bytes, "dupe", fmt)
                self.assertEqual(first.status, 200, first.body)
                self.assertIs(first.json()["replaced"], False)   # dupe.wav already there doesn't count for mp3
                second = self.export(second_bytes, "dupe", fmt)
                self.assertEqual(second.status, 200, second.body)
                self.assertIs(second.json()["replaced"], True)
                self.assertEqual(second.json()["path"], first.json()["path"])
                self.assertEqual(Path(second.json()["path"]), (exports / f"dupe.{fmt}").resolve())
        # Both writes land on exports/dupe.<ext>, and the second one is what's there now.
        self.assertEqual((exports / "dupe.wav").read_bytes(), second_bytes)
        self.assertAlmostEqual(float(ffprobe(exports / "dupe.mp3")["format"]["duration"]), 0.8, delta=0.03)
        self.assertEqual(sorted(p.name for p in exports.glob("dupe*")), ["dupe.mp3", "dupe.wav"])

    def test_names_stay_in_exports(self):
        data = MEDIA["mono"].read_bytes()
        for name, expect in (("..%2F..%2F..%2Fevil", "evil.wav"), ("..%5C..%5Cevil2", "evil2.wav"),
                             ("CON", "_CON.wav"), ("", "sound.wav"), ("a%3Ab%2Ac%3F", "a-b-c.wav"),
                             ("%E9t%C3%A9%20jump", None)):
            with self.subTest(name=name):
                j = self.export(data, name, "wav").json()
                exports = (MAIN.data / "projects/outposts/exports").resolve()
                self.assertEqual(Path(j["path"]).parent, exports)
                if expect:
                    self.assertEqual(j["name"], expect)
        self.assertFalse((MAIN.root / "evil.wav").exists())
        self.assertFalse((MAIN.data / "evil.wav").exists())

    def test_refusals(self):
        data = MEDIA["mono"].read_bytes()
        self.assertEqual(self.export(data, "x", "flac").status, 400)
        r = self.export(b"not a wav at all" * 10, "x", "mp3")
        self.assertEqual(r.status, 400)
        self.assertIn("WAV", r.json()["error"])
        self.assertEqual(self.export(data, "x", "wav", pid="nope").status, 404)
        self.assertEqual(self.export(data, "x", "wav", ctype="text/plain").status, 415)
        self.assertEqual(MAIN.get("/api/projects/outposts/export").status, 405)


# --------------------------------------------------------------- reveal ----

class Reveal(unittest.TestCase):
    def test_only_inside_data(self):
        target = MAIN.data / "projects/outposts/project.json"
        for path in (str(target), "data/projects/outposts/project.json", "data\\projects\\outposts\\project.json"):
            with self.subTest(path=path):
                r = MAIN.post("/api/reveal", {"path": path})
                self.assertEqual(r.status, 200, r.body)
                self.assertEqual((r.json()["opened"], Path(r.json()["path"])), (False, target.resolve()))
        for path, status in (("server.py", 403), ("data/../server.py", 403), (str(MAIN.root / "kit" / "moments.js"), 403),
                             (str(TMP), 403), ("data", 403), ("C:\\Windows\\notepad.exe", 403),
                             ("data/projects/outposts/nope.wav", 404)):
            with self.subTest(path=path):
                r = MAIN.post("/api/reveal", {"path": path})
                self.assertEqual(r.status, status, r.body)
                self.assertIn("error", r.json())
        self.assertEqual(MAIN.post("/api/reveal", {}).status, 400)
        self.assertEqual(MAIN.post("/api/reveal", {"path": 7}).status, 400)
        self.assertEqual(MAIN.request("POST", "/api/reveal", body=b'{"path":"data"}', headers={"Content-Type": "text/plain"}).status, 415)
        self.assertEqual(MAIN.get("/api/reveal").status, 405)


# ------------------------------------------------------------- refusals ----

class Refusals(unittest.TestCase):
    def test_foreign_host_and_origin(self):
        for host in ("evil.example", f"evil.example:{MAIN.port}", "127.0.0.1:1", ""):
            with self.subTest(host=host):
                r = MAIN.get("/api/projects", headers={"Host": host})
                self.assertEqual(r.status, 403)
                self.assertIn("error", r.json())
        self.assertEqual(MAIN.get("/", headers={"Host": f"localhost:{MAIN.port}"}).status, 200)
        r = MAIN.put("/api/picks", {}, headers={"Origin": "https://evil.example"})
        self.assertEqual(r.status, 403)
        r = MAIN.post("/api/projects", {"name": "Sneaky"}, headers={"Origin": "null"})
        self.assertEqual(r.status, 403)
        self.assertEqual(MAIN.put("/api/picks", {}, headers={"Origin": f"http://127.0.0.1:{MAIN.port}"}).status, 200)
        self.assertEqual(MAIN.get("/api/picks", headers={"Origin": "https://evil.example"}).status, 200)

    def test_unknown_routes_and_methods(self):
        for path in ("/api/nope", "/api", "/api/projects/outposts/nope", "/api/projects/outposts/sounds/s_1/more",
                     "/nope.html", "/web/nope.js"):
            with self.subTest(path=path):
                r = MAIN.get(path)
                self.assertEqual(r.status, 404)
                self.assertIn("error", r.json())
        for method, path, allow in (("DELETE", "/api/picks", "GET, HEAD, PUT"), ("POST", "/api/projects/outposts", "GET, HEAD, PUT"),
                                    ("PATCH", "/api/projects", "GET, HEAD, POST"), ("PUT", "/api/projects/outposts/sounds", "GET, HEAD"),
                                    ("POST", "/web/app.js", "GET, HEAD"), ("OPTIONS", "/", "GET, HEAD")):
            with self.subTest(method=method, path=path):
                r = MAIN.request(method, path, body=b"{}", headers={"Content-Type": "application/json"})
                self.assertEqual(r.status, 405)
                self.assertEqual(r.header("Allow"), allow)
                self.assertIn("error", r.json())
        r = MAIN.request("BREW", "/")
        self.assertEqual(r.status, 501)
        self.assertIn("error", r.json())

    def test_traversal(self):
        (MAIN.root / "kit" / "blob.bin").write_bytes(b"\0")
        for path, status in (("/kit/../server.py", 404), ("/web/%2e%2e/server.py", 404), ("/sounds/..%5cserver.py", 404),
                             ("/web/..%2F..%2Fserver.py", 404), ("/kit/%00", 404), ("/kit/", 404), ("/kit/blob.bin", 403),
                             ("/web/../../data/custom.json", 404)):
            with self.subTest(path=path):
                r = MAIN.get(path)
                self.assertEqual(r.status, status, r.body[:200])
                self.assertIn("error", r.json())

    def test_length_rules(self):
        status, headers, body = MAIN.raw(
            f"PUT /api/picks HTTP/1.1\r\nHost: 127.0.0.1:{MAIN.port}\r\nContent-Type: application/json\r\n\r\n".encode())
        self.assertEqual(status, 411)
        status, headers, body = MAIN.raw(
            f"PUT /api/picks HTTP/1.1\r\nHost: 127.0.0.1:{MAIN.port}\r\nContent-Type: application/json\r\n"
            "Transfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n".encode())
        self.assertEqual(status, 411)
        self.assertEqual(headers.get("connection"), "close")
        self.assertIn("error", json.loads(body))

    def test_keep_alive_after_refusals(self):
        conn = http.client.HTTPConnection("127.0.0.1", MAIN.port, timeout=30)
        try:
            self.assertEqual(MAIN.get("/api/picks", conn=conn).status, 200)
            sock = conn.sock
            steps = [
                ("PUT", "/api/picks", b'{"tap": "tap-a"}', {"Content-Type": "text/plain"}, 415),
                ("PUT", "/api/projects/outposts/sounds/s_ka", b"[" * 5000, {"Content-Type": "application/json"}, 400),
                ("POST", "/api/nope", b"x" * 100000, {"Content-Type": "application/json"}, 404),
                ("DELETE", "/api/picks", b"y" * 1000, {"Content-Type": "application/json"}, 405),
                ("PUT", "/api/projects/outposts/sounds/s_ka", b" " * (2 * MB + 10), {"Content-Type": "application/json"}, 413),
                ("PUT", "/api/picks", b'{"tap": "tap-b"}', {"Content-Type": "application/json"}, 200),
            ]
            for method, path, body, headers, status in steps:
                with self.subTest(method=method, path=path):
                    r = MAIN.request(method, path, body=body, headers=headers, conn=conn)
                    self.assertEqual(r.status, status, r.body[:200])
                    r = MAIN.get("/api/picks", conn=conn)
                    self.assertEqual(r.status, 200)
                    self.assertIs(conn.sock, sock)
            self.assertEqual(MAIN.get("/api/picks", conn=conn).json()["tap"], "tap-b")
        finally:
            conn.close()

    def test_second_server_on_a_busy_port_fails(self):
        root = copy_app(TMP / "second-app")
        with open(root / "server.log", "ab") as logf:
            proc = subprocess.Popen([sys.executable, "-B", "server.py", "--port", str(MAIN.port), "--no-reveal"],
                                    cwd=str(root), stdin=subprocess.DEVNULL, stdout=logf, stderr=subprocess.STDOUT,
                                    creationflags=NO_WINDOW)
            try:
                code = proc.wait(20)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(10)
                self.fail("a second server started on a port already serving")
        self.assertEqual(code, 1)
        self.assertIn("already in use", (root / "server.log").read_text("utf-8", "replace"))
        self.assertEqual(MAIN.get("/api/status").status, 200)

    def test_many_at_once(self):
        files = ["/kit/moments.js", "/kit/render.js", "/web/app.css", "/api/projects", "/api/picks", "/"] * 10
        with ThreadPoolExecutor(30) as pool:
            statuses = list(pool.map(lambda p: MAIN.get(p).status, files))
        self.assertEqual(statuses, [200] * len(files))


# ------------------------------------------------------------ migration ----

class Migration(unittest.TestCase):
    """custom.json recipes become Outposts sounds on the first start, and never again."""

    RECIPES = [
        {"id": "checkin-x1", "moment": "checkin", "label": "My run",
         "notes": [{"v": "pan", "n": "Bb4", "at": 0, "len": 0.09, "lv": 1}, {"v": "pan", "n": "Eb5", "at": 0.07, "len": 0.2, "lv": 0.8}]},
        {"id": "sheetOpen-x1", "moment": "sheetOpen", "label": "Page",
         "notes": [{"v": "paper", "n": "up", "at": 0, "len": 0.16, "lv": 1}]},
        {"id": "odd-x1", "moment": "nomoment", "label": "", "notes": []},
    ]

    def test_once(self):
        root = copy_app(TMP / "migrate-app")
        (root / "data").mkdir()
        custom = root / "data" / "custom.json"
        custom.write_text(json.dumps(self.RECIPES, indent=2), encoding="utf-8")
        before = custom.read_bytes()
        srv = Server(root).start()
        try:
            sounds = {s["id"]: s for s in srv.get("/api/projects/outposts/sounds").json()}
            self.assertEqual(set(sounds), {"s_checkin-x1", "s_sheetopen-x1", "s_odd-x1"})
            s = sounds["s_checkin-x1"]
            self.assertEqual((s["v"], s["project"], s["slot"], s["tier"], s["from"], s["name"]),
                             (2, "outposts", "checkin", "big", "checkin-x1", "My run"))
            self.assertEqual(len(s["layers"]), 1)
            layer = s["layers"][0]
            self.assertEqual((layer["kind"], layer["start"], layer["gainDb"], layer["fx"]), ("notes", 0, 0, []))
            self.assertEqual(layer["notes"], self.RECIPES[0]["notes"])
            self.assertEqual(s["fx"], [])
            self.assertTrue(s["created"] and s["updated"])
            self.assertEqual((sounds["s_sheetopen-x1"]["slot"], sounds["s_sheetopen-x1"]["tier"]), ("sheetOpen", "tap"))
            self.assertEqual((sounds["s_odd-x1"]["slot"], sounds["s_odd-x1"]["tier"], sounds["s_odd-x1"]["name"]),
                             ("nomoment", None, "odd-x1"))
            # A migrated sound is a valid sound: it saves back unchanged.
            self.assertEqual(srv.put("/api/projects/outposts/sounds/s_checkin-x1", s).status, 200)
            # custom.json is kept, and v1 still reads it.
            self.assertEqual(custom.read_bytes(), before)
            self.assertEqual(srv.get("/api/custom").json(), self.RECIPES)
            record = json.loads((root / "data" / "migrations.json").read_text("utf-8"))["customToOutposts"]
            self.assertEqual(sorted(record["sounds"]), sorted(sounds))
            self.assertEqual(srv.request("DELETE", "/api/projects/outposts/sounds/s_odd-x1").status, 200)
        finally:
            srv.stop()

        # Between runs: a new recipe in custom.json, and an older moments list in project.json.
        custom.write_text(json.dumps(self.RECIPES + [{"id": "tap-x1", "moment": "tap", "label": "New", "notes": []}]), encoding="utf-8")
        pfile = root / "data/projects/outposts/project.json"
        project = json.loads(pfile.read_text("utf-8"))
        project["slots"] = project["slots"][:20]
        pfile.write_text(json.dumps(project), encoding="utf-8")

        srv = Server(root).start()
        try:
            ids = {s["id"] for s in srv.get("/api/projects/outposts/sounds").json()}
            self.assertEqual(ids, {"s_checkin-x1", "s_sheetopen-x1"})   # not re-migrated, trash respected
            self.assertTrue((root / "data/projects/outposts/trash/s_odd-x1.json").is_file())
            self.assertEqual(len(srv.get("/api/projects/outposts").json()["slots"]), 23)   # back in step with moments.js
            self.assertEqual(srv.get("/api/projects").json()[0]["soundCount"], 2)
        finally:
            srv.stop()


if __name__ == "__main__":
    unittest.main()

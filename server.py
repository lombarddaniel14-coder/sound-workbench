"""Sound Workbench server (v2): the page, the kit, today's sounds, and the sound library.

    python server.py --port 8783              (App Shell starts it this way)
    python server.py --port 8795 --no-reveal  (tests: never opens Explorer)

Python 3 standard library only, plus ffmpeg/ffprobe as programs for audio files.
Binds 127.0.0.1 and nothing else.

v1 (unchanged)
    GET  /                       web/index.html
    GET  /web/... /kit/... /sounds/...   static files
    GET  /api/picks              data/picks.json, or {}
    PUT  /api/picks              { "<moment>": "<recipe id>" | "today" }   written atomically
    GET  /api/custom             data/custom.json, or []
    PUT  /api/custom             [ recipe, ... ]                           written atomically

v2 (CONTRACT-2.md, "Server v2")
    GET    /api/status                          { app, version, ffmpeg, ffprobe, reveal, data }
    GET    /api/projects                        [ { id, name, kind, soundCount } ]
    POST   /api/projects                        { name, slots? }  -> new game project (201)
    GET    /api/projects/<pid>                  project.json
    PUT    /api/projects/<pid>                  replace project.json (Outposts slots are fixed)
    GET    /api/projects/<pid>/sounds           every sound, newest first
    GET    /api/projects/<pid>/sounds/<sid>     one sound
    PUT    /api/projects/<pid>/sounds/<sid>     save (validated, stamped, atomic) -> the saved sound
    DELETE /api/projects/<pid>/sounds/<sid>     moves the file to the project's trash/
    POST   /api/projects/<pid>/audio?name=<f>   raw audio bytes (<= 50 MB) -> { file, name, duration, ... }
    POST   /api/projects/<pid>/export?name=<n>&format=wav|mp3|ogg   WAV bytes -> { path, file, ..., replaced }
                                                (replaced: true when an earlier export of that name was overwritten)
    POST   /api/reveal                          { path } -> Explorer with that file selected (data/ only)
    GET    /data/projects/<pid>/audio/<file>    the converted WAVs (and audio/originals/<file>)

Data layout:
    data/projects/<pid>/project.json
    data/projects/<pid>/sounds/<sid>.json
    data/projects/<pid>/audio/<hash12>.wav       (+ audio/originals/<hash12>.<ext>)
    data/projects/<pid>/exports/<file>
    data/projects/<pid>/trash/                    (deleted sounds are moved here, never deleted)
    data/migrations.json                          (which one-time migrations have run)

Every refusal is JSON: { "error": "<a plain sentence>" }.
"""
from __future__ import annotations

import argparse
import errno
import glob
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import unicodedata
import wave
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
PROJECTS = DATA / "projects"
MIGRATIONS = DATA / "migrations.json"
STATIC = {  # url prefix -> folder it may serve from
    "/web/": ROOT / "web",
    "/kit/": ROOT / "kit",
    "/sounds/": ROOT / "sounds",
}
NO_STORE = ("/", "/web/", "/kit/", "/api/")
MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/plain; charset=utf-8",
}
AUDIO_MIME = {  # what /data/projects/<pid>/audio/ may serve
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".oga": "audio/ogg",
    ".opus": "audio/ogg",
    ".flac": "audio/flac",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".aif": "audio/aiff",
    ".aiff": "audio/aiff",
    ".webm": "audio/webm",
}
# Upload extensions ffmpeg reads (the contract's six, plus their common spellings).
AUDIO_EXT = {"wav", "wave", "mp3", "ogg", "oga", "opus", "flac", "m4a", "aac", "aif", "aiff", "webm"}
AUDIO_KINDS = "WAV, MP3, OGG, FLAC, M4A and AIFF"

MAX_BODY = 4 * 1024 * 1024          # v1 /api/picks and /api/custom (unchanged)
MAX_JSON = 2 * 1024 * 1024          # v2 JSON bodies
MAX_AUDIO = 50 * 1024 * 1024        # an uploaded sound file
MAX_EXPORT = 100 * 1024 * 1024      # a rendered WAV sent for export
DRAIN_MAX = 128 * 1024 * 1024       # a refused body up to this size is read and dropped (keep-alive stays safe)
MAX_SECONDS = 600                   # longest sound an upload may hold

ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")     # v1 moment and recipe ids; slot and layer ids
SAFE_ID = re.compile(r"^[a-z0-9_-]{1,64}$")       # project and sound ids (they name folders and files)
AUDIO_FILE_RE = re.compile(r"^audio/[A-Za-z0-9_-]{1,64}\.wav$")
PITCH_RE = re.compile(r"^[A-G](?:b|#)?$")
TIERS = ("big", "small", "notice", "tap")
LAYER_KINDS = ("notes", "audio", "gen")
KINDS = ("outposts", "game")
OUTPOSTS = "outposts"
EXPORTS = {
    "wav": None,
    # VBR quality 2 (about 190 kb/s on full-band sound). CBR 160k decoded about 0.4 dB
    # quieter than the WAV it came from, which pulled every MP3 off its tier's level.
    "mp3": ["-c:a", "libmp3lame", "-q:a", "2"],
    "ogg": ["-c:a", "libvorbis", "-q:a", "5"],
}
WINDOWS_RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)  # ffmpeg must never flash a console

LOCK = threading.RLock()            # project creation, sound saves and trash moves
_hash_locks: dict[str, threading.Lock] = {}
_hash_guard = threading.Lock()


def log(line: str) -> None:
    """One line to stdout (App Shell keeps it in its log). Silent when there is no stdout."""
    if sys.stdout is None:
        return
    try:
        sys.stdout.write(f"{time.strftime('%H:%M:%S')} {line}\n")
        sys.stdout.flush()
    except (OSError, ValueError):
        pass


class ApiError(Exception):
    """A refusal: an HTTP status and one plain sentence for the person using the app."""

    def __init__(self, status: int, message: str, headers: dict | None = None):
        super().__init__(message)
        self.status = int(status)
        self.message = message
        self.headers = headers or {}


# ------------------------------------------------------------------ files --

def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def stamp_key(value) -> float:
    """Seconds since the epoch for an ISO stamp, or 0 when it is missing or unreadable."""
    if not isinstance(value, str):
        return 0.0
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def read_json(path: Path, fallback):
    try:
        with path.open("r", encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return fallback
    except (OSError, ValueError):
        return fallback


def replace_retry(src, dst) -> None:
    """os.replace, retried briefly: OneDrive can hold a file for a moment while it syncs."""
    for attempt in range(40):
        try:
            os.replace(src, dst)
            return
        except PermissionError:
            if attempt == 39:
                raise
            time.sleep(0.05)


def write_atomic(path: Path, value) -> None:
    """Temp file in the same folder, flushed, then os.replace over the old one."""
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(value, ensure_ascii=False, indent=2) + "\n"
    fd, tmp = tempfile.mkstemp(prefix="." + path.stem + "-", suffix=".tmp", dir=str(path.parent))
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
        f.flush()
        os.fsync(f.fileno())
    # (If every try fails, the temp file is left in place rather than deleted.)
    replace_retry(tmp, path)


def place_file(src: Path, dest: Path) -> None:
    """Move a finished file from the scratch folder into data/, replacing atomically.

    Scratch work happens in the system temp folder, off OneDrive, so nothing is
    ever created and then deleted inside the synced folder."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        replace_retry(src, dest)
        return
    except OSError as e:
        if getattr(e, "winerror", None) != 17 and e.errno != errno.EXDEV:
            raise
    # Another drive: copy beside the target first, then rename over it.
    fd, tmp = tempfile.mkstemp(prefix="." + dest.stem + "-", suffix=".tmp", dir=str(dest.parent))
    os.close(fd)
    shutil.copyfile(src, tmp)
    replace_retry(tmp, dest)


def wav_duration(path: Path) -> float:
    """Length in seconds of a PCM WAV, from its header."""
    try:
        with wave.open(str(path), "rb") as w:
            rate = w.getframerate()
            return w.getnframes() / rate if rate else 0.0
    except (wave.Error, EOFError):
        pass
    # Fallback: walk the RIFF chunks by hand (WAVE_FORMAT_EXTENSIBLE and friends).
    with path.open("rb") as f:
        head = f.read(12)
        if len(head) < 12 or head[:4] != b"RIFF" or head[8:12] != b"WAVE":
            raise ValueError("not a WAV file")
        block = rate = 0
        while True:
            h = f.read(8)
            if len(h) < 8:
                break
            cid, size = h[:4], int.from_bytes(h[4:], "little")
            if cid == b"fmt ":
                fmt = f.read(size)
                rate = int.from_bytes(fmt[4:8], "little")
                block = int.from_bytes(fmt[12:14], "little")
                if size % 2:
                    f.seek(1, 1)
            elif cid == b"data":
                if not (rate and block):
                    raise ValueError("WAV data comes before its format")
                return size / block / rate
            else:
                f.seek(size + (size % 2), 1)
    raise ValueError("WAV file has no sound data")


def hash_lock(key: str) -> threading.Lock:
    with _hash_guard:
        return _hash_locks.setdefault(key, threading.Lock())


# ----------------------------------------------------------------- ffmpeg --

_tools: dict[str, str | None] = {}
_soxr: list[bool] = []


def find_tool(name: str) -> str | None:
    """ffmpeg / ffprobe: SW_FFMPEG override, then PATH, then the WinGet install folders."""
    if name in _tools:
        return _tools[name]
    found = None
    override = os.environ.get("SW_" + name.upper())
    if override and Path(override).is_file():
        found = override
    if not found:
        found = shutil.which(name)
    if not found and os.name == "nt":
        local = os.environ.get("LOCALAPPDATA", "")
        candidates = [os.path.join(local, "Microsoft", "WinGet", "Links", name + ".exe")]
        candidates += sorted(glob.glob(os.path.join(local, "Microsoft", "WinGet", "Packages", "*FFmpeg*", "*", "bin", name + ".exe")), reverse=True)
        candidates += [os.path.join(p, "ffmpeg", "bin", name + ".exe") for p in ("C:\\", os.environ.get("ProgramFiles", "C:\\Program Files"))]
        found = next((c for c in candidates if c and os.path.isfile(c)), None)
    _tools[name] = found
    return found


def run_tool(args: list[str], timeout: float = 180) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout,
                              creationflags=NO_WINDOW)
    except subprocess.TimeoutExpired:
        raise ApiError(HTTPStatus.GATEWAY_TIMEOUT, "Converting that sound took too long, so it was stopped.")


def tool_error(proc: subprocess.CompletedProcess) -> str:
    text = (proc.stderr or b"").decode("utf-8", "replace").strip().splitlines()
    return text[-1][:200] if text else f"exit code {proc.returncode}"


def has_soxr(ffmpeg: str) -> bool:
    """The high-quality resampler, if this ffmpeg build has it (checked once)."""
    if not _soxr:
        try:
            out = subprocess.run([ffmpeg, "-hide_banner", "-buildconf"], stdin=subprocess.DEVNULL,
                                 capture_output=True, timeout=20, creationflags=NO_WINDOW)
            _soxr.append(b"libsoxr" in out.stdout + out.stderr)
        except (OSError, subprocess.TimeoutExpired):
            _soxr.append(False)
    return _soxr[0]


def need_ffmpeg() -> str:
    ffmpeg = find_tool("ffmpeg")
    if not ffmpeg:
        raise ApiError(HTTPStatus.SERVICE_UNAVAILABLE,
                       "Converting sounds needs ffmpeg, and it isn't installed on this computer.")
    return ffmpeg


def probe_seconds(path: Path) -> float | None:
    """Duration ffprobe reports, None when there's no ffprobe. Refuses a file with no sound in it."""
    ffprobe = find_tool("ffprobe")
    if not ffprobe:
        return None
    proc = run_tool([ffprobe, "-v", "error", "-show_entries", "stream=codec_type:format=duration",
                     "-of", "json", str(path)], timeout=60)
    try:
        info = json.loads(proc.stdout.decode("utf-8", "replace") or "{}")
    except ValueError:
        info = {}
    streams = info.get("streams") or []
    if proc.returncode != 0 or not any(s.get("codec_type") == "audio" for s in streams):
        raise ApiError(HTTPStatus.BAD_REQUEST, "That file has no sound in it that the workbench can read.")
    try:
        return float((info.get("format") or {}).get("duration"))
    except (TypeError, ValueError):
        return None


def sniff_ext(path: Path) -> str | None:
    """The audio type from a file's first bytes, for uploads whose name has no usable extension."""
    with path.open("rb") as f:
        b = f.read(16)
    if b[:4] == b"RIFF" and b[8:12] == b"WAVE":
        return "wav"
    if b[:4] == b"OggS":
        return "ogg"
    if b[:4] == b"fLaC":
        return "flac"
    if b[:4] == b"FORM" and b[8:12] in (b"AIFF", b"AIFC"):
        return "aiff"
    if b[4:8] == b"ftyp":
        return "m4a"
    if b[:4] == b"\x1a\x45\xdf\xa3":
        return "webm"
    if b[:3] == b"ID3" or (len(b) > 1 and b[0] == 0xFF and (b[1] & 0xE0) == 0xE0 and (b[1] & 0x06)):
        return "mp3"
    if len(b) > 1 and b[0] == 0xFF and (b[1] & 0xF6) == 0xF0:
        return "aac"
    return None


# ---------------------------------------------------- reading kit/*.js ------

_JS_TOKEN = re.compile(r"""
    (?P<space>\s+)
  | (?P<line>//[^\n]*)
  | (?P<block>/\*.*?\*/)
  | (?P<str>'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\$]|\\.|\$(?!\{))*`)
  | (?P<num>-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)
  | (?P<name>[A-Za-z_$][\w$]*)
  | (?P<punct>[{}\[\]():,])
""", re.S | re.X)


def js_unquote(token: str) -> str:
    def esc(m):
        s = m.group(1)
        if s.startswith("u{"):
            return chr(int(s[2:-1], 16))
        if s[0] in "ux" and len(s) > 1:
            return chr(int(s[1:], 16))
        return {"n": "\n", "t": "\t", "r": "\r", "b": "\b", "f": "\f", "v": "\v", "0": "\0", "\n": ""}.get(s, s)
    return re.sub(r"\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)", esc, token[1:-1], flags=re.S)


class JSReader:
    """Reads one JavaScript literal (arrays, objects, strings, numbers, true/false/null)
    from a source file, skipping comments. A call such as deepFreeze([...]) reads as its
    first argument; any other bare name reads as None. Enough for kit/moments.js."""

    def __init__(self, text: str, pos: int):
        self.text, self.pos = text, pos
        self.next()

    def next(self):
        while True:
            if self.pos >= len(self.text):
                self.tok = ("end", "")
                return
            m = _JS_TOKEN.match(self.text, self.pos)
            if not m:
                raise ValueError(f"can't read the JavaScript at character {self.pos}")
            self.pos = m.end()
            if m.lastgroup not in ("space", "line", "block"):
                self.tok = (m.lastgroup, m.group())
                return

    def is_punct(self, ch: str) -> bool:
        return self.tok == ("punct", ch)

    def after_item(self, close: str):
        if self.is_punct(","):
            self.next()
        elif not self.is_punct(close):
            raise ValueError(f"expected ',' or '{close}' at character {self.pos}")

    def value(self):
        kind, text = self.tok
        if kind == "punct" and text == "[":
            self.next()
            out = []
            while not self.is_punct("]"):
                out.append(self.value())
                self.after_item("]")
            self.next()
            return out
        if kind == "punct" and text == "{":
            self.next()
            out = {}
            while not self.is_punct("}"):
                kkind, ktext = self.tok
                if kkind == "name" or kkind == "num":
                    key = ktext
                elif kkind == "str":
                    key = js_unquote(ktext)
                else:
                    raise ValueError(f"expected a key at character {self.pos}")
                self.next()
                if not self.is_punct(":"):
                    raise ValueError(f"expected ':' at character {self.pos}")
                self.next()
                out[key] = self.value()
                self.after_item("}")
            self.next()
            return out
        if kind == "str":
            self.next()
            return js_unquote(text)
        if kind == "num":
            self.next()
            return float(text) if any(c in text for c in ".eE") else int(text)
        if kind == "name":
            self.next()
            if text in ("true", "false"):
                return text == "true"
            if text in ("null", "undefined"):
                return None
            if self.is_punct("("):
                self.next()
                first = None if self.is_punct(")") else self.value()
                while not self.is_punct(")"):
                    if self.tok[0] == "end":
                        raise ValueError("unclosed '('")
                    self.next() if self.is_punct(",") else self.value()
                self.next()
                return first
            return None
        raise ValueError(f"unexpected {text!r} at character {self.pos}")


def read_export(path: Path, name: str):
    """The value of `export const <name> = ...` in a kit file."""
    text = path.read_text(encoding="utf-8")
    m = re.search(r"export\s+const\s+" + re.escape(name) + r"\s*=", text)
    if not m:
        raise ValueError(f"{path.name} has no export {name}")
    return JSReader(text, m.end()).value()


def outposts_slots() -> list[dict]:
    """The Outposts project's slots: the 23 moments of kit/moments.js."""
    moments = read_export(ROOT / "kit" / "moments.js", "MOMENTS")
    if not isinstance(moments, list) or not moments:
        raise ValueError("MOMENTS is not a list")
    slots = []
    for m in moments:
        if not isinstance(m, dict) or not isinstance(m.get("id"), str) or not ID_RE.match(m["id"]):
            raise ValueError(f"a moment without a usable id: {m!r}")
        slots.append({
            "id": m["id"],
            "name": str(m.get("name") or m["id"]),
            "what": str(m.get("what") or ""),
            "tier": m.get("tier") if m.get("tier") in TIERS else None,
            "family": m.get("family") if isinstance(m.get("family"), str) else None,
        })
    return slots


def outposts_key() -> list[str] | None:
    try:
        key = read_export(ROOT / "kit" / "language.js", "KEY")
        pcs = key.get("pitchClasses") if isinstance(key, dict) else None
        if isinstance(pcs, list) and pcs and all(isinstance(p, str) and PITCH_RE.match(p) for p in pcs):
            return pcs
    except (OSError, ValueError) as e:
        log(f"could not read the key from kit/language.js: {e}")
    return None


# ----------------------------------------------------------- validation ----

def strict_json(raw: bytes):
    """json.loads that refuses NaN and Infinity (a browser can't read them back)."""
    def no_constant(name):
        raise ValueError(f"{name} is not a number JSON allows")

    def finite(text):
        v = float(text)
        if not math.isfinite(v):
            raise ValueError("a number is too large")
        return v
    return json.loads(raw.decode("utf-8"), parse_constant=no_constant, parse_float=finite)


def is_num(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def valid_picks(value) -> str | None:
    if not isinstance(value, dict):
        return "picks must be a JSON object"
    for k, v in value.items():
        if not isinstance(k, str) or not ID_RE.match(k):
            return f"not a moment id: {k!r}"
        if not isinstance(v, str) or not ID_RE.match(v):
            return f"pick for {k!r} must be a recipe id or \"today\""
    return None


def valid_custom(value) -> str | None:
    if not isinstance(value, list):
        return "custom recipes must be a JSON array"
    seen = set()
    for i, r in enumerate(value):
        if not isinstance(r, dict):
            return f"item {i} is not an object"
        rid, moment, label, notes = r.get("id"), r.get("moment"), r.get("label"), r.get("notes")
        if not isinstance(rid, str) or not ID_RE.match(rid):
            return f"item {i}: id must be letters, digits and dashes"
        if rid in seen:
            return f"item {i}: id {rid!r} is used twice"
        seen.add(rid)
        if not isinstance(moment, str) or not ID_RE.match(moment):
            return f"item {i}: moment must be a moment id"
        if not isinstance(label, str) or len(label) > 80:
            return f"item {i}: label must be text of 80 characters or fewer"
        if not isinstance(notes, list) or len(notes) > 512:
            return f"item {i}: notes must be an array"
        for j, n in enumerate(notes):
            if not isinstance(n, dict):
                return f"item {i}, note {j} is not an object"
    return None


def check_ops(ops, where: str) -> str | None:
    if not isinstance(ops, list):
        return f"{where}: the effect list must be a list."
    if len(ops) > 128:   # kit/sound.js SOUND_LIMITS.steps: every part edit is one step
        return f"{where}: a chain holds at most 128 effects."
    seen = set()
    for i, op in enumerate(ops):
        at = f"{where}, effect {i + 1}"
        if not isinstance(op, dict):
            return f"{at} is not an object."
        if not isinstance(op.get("id"), str) or not ID_RE.match(op["id"]):
            return f"{at} needs an id of letters, digits, - and _."
        if op["id"] in seen:
            return f"{at}: the id {op['id']!r} is used twice."
        seen.add(op["id"])
        if not isinstance(op.get("type"), str) or not 0 < len(op["type"]) <= 64:
            return f"{at} needs a type, such as 'reverb'."
        if "on" in op and not isinstance(op["on"], bool):
            return f"{at}: 'on' must be true or false."
        for k in ("from", "to"):
            if op.get(k) is not None and not is_num(op[k]):
                return f"{at}: '{k}' must be a time in seconds."
        if "params" in op and not isinstance(op["params"], dict):
            return f"{at}: params must be an object."
    return None


def validate_sound(s, pid: str, sid: str) -> str | None:
    """The first problem with a sound document, as a plain sentence, or None."""
    if not isinstance(s, dict):
        return "A sound must be a JSON object."
    if s.get("v") != 2:
        return "This isn't a version 2 sound (v must be 2)."
    if s.get("id") != sid:
        return f"The sound's id ({s.get('id')!r}) doesn't match the address ({sid!r})."
    if s.get("project") != pid:
        return f"The sound belongs to project {s.get('project')!r}, not {pid!r}."
    if not isinstance(s.get("name"), str) or len(s["name"]) > 120:
        return "The sound's name must be text of 120 characters or fewer."
    if s.get("slot") is not None and (not isinstance(s["slot"], str) or not ID_RE.match(s["slot"])):
        return "The slot must be a slot id or null."
    if s.get("tier") is not None and s["tier"] not in TIERS:
        return "The loudness tier must be big, small, notice, tap or null."
    if s.get("from") is not None and (not isinstance(s["from"], str) or len(s["from"]) > 128):
        return "'from' must be the id of the draft or sound it came from, or null."
    layers = s.get("layers")
    if not isinstance(layers, list):
        return "The sound's layers must be a list."
    if len(layers) > 64:
        return "A sound holds at most 64 layers."
    seen = set()
    for i, layer in enumerate(layers):
        at = f"Layer {i + 1}"
        if not isinstance(layer, dict):
            return f"{at} is not an object."
        if isinstance(layer.get("name"), str) and layer["name"]:
            at = f"Layer {i + 1} ({layer['name'][:40]})"
        lid = layer.get("id")
        if not isinstance(lid, str) or not ID_RE.match(lid):
            return f"{at} needs an id of letters, digits, - and _."
        if lid in seen:
            return f"{at}: the id {lid!r} is used twice."
        seen.add(lid)
        if "name" in layer and (not isinstance(layer["name"], str) or len(layer["name"]) > 120):
            return f"{at}: the name must be text of 120 characters or fewer."
        kind = layer.get("kind")
        if kind not in LAYER_KINDS:
            return f"{at}: kind must be notes, audio or gen."
        for k in ("start", "gainDb"):
            if k in layer and not is_num(layer[k]):
                return f"{at}: {k} must be a number."
        for k in ("mute", "solo"):
            if k in layer and not isinstance(layer[k], bool):
                return f"{at}: {k} must be true or false."
        if kind == "notes":
            notes = layer.get("notes")
            if not isinstance(notes, list) or len(notes) > 4096:
                return f"{at}: notes must be a list (4096 at most)."
            if any(not isinstance(n, dict) for n in notes):
                return f"{at}: every note must be an object."
        elif kind == "audio":
            a = layer.get("audio")
            if not isinstance(a, dict):
                return f"{at}: an audio layer needs its audio file."
            if not isinstance(a.get("file"), str) or not AUDIO_FILE_RE.match(a["file"]):
                return f"{at}: the audio file must look like 'audio/<name>.wav'."
            if "duration" in a and not is_num(a["duration"]):
                return f"{at}: the audio duration must be a number of seconds."
        else:
            g = layer.get("gen")
            if not isinstance(g, dict) or not isinstance(g.get("type"), str) or not g["type"]:
                return f"{at}: a generated layer needs its generator type."
            if "params" in g and not isinstance(g["params"], dict):
                return f"{at}: the generator's params must be an object."
            if g.get("seed") is not None and not is_num(g["seed"]):
                return f"{at}: the generator's seed must be a number."
        if "fx" in layer:
            problem = check_ops(layer["fx"], at)
            if problem:
                return problem
    return check_ops(s.get("fx", []), "The master chain")


def slugify(name: str, fallback: str = "game") -> str:
    s = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode("ascii").lower()
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")[:48].strip("-")
    return s or fallback


def clean_slots(value) -> list[dict]:
    """A game project's slots: objects {id, name, what, tier} (a bare string is a name)."""
    if value is None:
        return []
    if not isinstance(value, list):
        raise ApiError(400, "Slots must be a list.")
    if len(value) > 500:
        raise ApiError(400, "A project holds at most 500 slots.")
    out, seen = [], set()
    for i, s in enumerate(value):
        if isinstance(s, str):
            s = {"name": s}
        if not isinstance(s, dict):
            raise ApiError(400, f"Slot {i + 1} must be a name or an object.")
        name = s.get("name")
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 80:
            raise ApiError(400, f"Slot {i + 1} needs a name of 1 to 80 characters.")
        name = name.strip()
        sid = s.get("id")
        if sid is None:
            base = slugify(name, "slot")
            sid, n = base, 2
            while sid in seen:
                sid, n = f"{base}-{n}", n + 1
        elif not isinstance(sid, str) or not ID_RE.match(sid):
            raise ApiError(400, f"Slot {i + 1} ({name}): the id must be letters, digits, - and _.")
        if sid in seen:
            raise ApiError(400, f"Slot {i + 1} ({name}): the id {sid!r} is used twice.")
        seen.add(sid)
        what = s.get("what", "")
        if what is None:
            what = ""
        if not isinstance(what, str) or len(what) > 300:
            raise ApiError(400, f"Slot {i + 1} ({name}): the description must be text of 300 characters or fewer.")
        tier = s.get("tier")
        if tier is not None and tier not in TIERS:
            raise ApiError(400, f"Slot {i + 1} ({name}): the tier must be big, small, notice, tap or null.")
        extra = {k: v for k, v in s.items() if k not in ("id", "name", "what", "tier")}
        out.append({"id": sid, "name": name, "what": what, "tier": tier, **extra})
    return out


def clean_key(value):
    if value is None:
        return None
    if not isinstance(value, list) or len(value) > 12 or not all(isinstance(p, str) and PITCH_RE.match(p) for p in value):
        raise ApiError(400, "The key must be a list of note names like Eb, F, G, or null.")
    return value


def export_stem(name: str) -> str:
    """A safe file name (no folders, no odd characters) for an export."""
    name = name.replace("\\", "/").split("/")[-1]
    stem, ext = os.path.splitext(name)
    if ext.lower().lstrip(".") in EXPORTS:
        name = stem
    name = "".join(ch for ch in name if unicodedata.category(ch)[0] != "C")
    name = re.sub(r"[^\w ()\[\].,'&+-]+", "-", name)
    name = re.sub(r"\s+", " ", name).strip(" .-")[:80].strip(" .")
    if not name:
        name = "sound"
    if name.split(".")[0].upper() in WINDOWS_RESERVED:
        name = "_" + name
    return name


def display_name(name: str) -> str:
    name = name.replace("\\", "/").split("/")[-1]
    name = "".join(ch for ch in name if unicodedata.category(ch)[0] != "C").strip()
    return name[:120] or "sound"


# ------------------------------------------------------------- projects ----

def project_dir(pid: str) -> Path:
    return PROJECTS / pid


def load_project(pid: str) -> dict:
    p = read_json(project_dir(pid) / "project.json", None)
    if not isinstance(p, dict):
        raise ApiError(404, f"There's no project called {pid!r}.")
    return p


def sound_files(pid: str) -> list[Path]:
    d = project_dir(pid) / "sounds"
    try:
        return sorted(p for p in d.iterdir() if p.suffix == ".json" and SAFE_ID.match(p.stem) and p.is_file())
    except FileNotFoundError:
        return []


def list_projects() -> list[dict]:
    out = []
    try:
        dirs = [d for d in PROJECTS.iterdir() if d.is_dir() and SAFE_ID.match(d.name)]
    except FileNotFoundError:
        dirs = []
    for d in dirs:
        p = read_json(d / "project.json", None)
        if not isinstance(p, dict):
            continue
        out.append({"id": d.name, "name": p.get("name") or d.name, "kind": p.get("kind") or "game",
                    "soundCount": len(sound_files(d.name))})
    out.sort(key=lambda p: (p["kind"] != OUTPOSTS, str(p["name"]).lower(), p["id"]))
    return out


def recipe_sound_id(rid: str, taken: set) -> str:
    base = "s_" + re.sub(r"[^a-z0-9_-]+", "-", rid.lower()).strip("-")[:56]
    sid, n = base, 2
    while sid in taken:
        sid, n = f"{base}-{n}", n + 1
    return sid


def sound_from_recipe(recipe: dict, sid: str, slots: dict, stamp: str) -> dict:
    """A v1 recipe as a v2 sound: one notes layer, its moment as the slot."""
    rid, moment = recipe["id"], recipe.get("moment")
    slot = moment if isinstance(moment, str) and ID_RE.match(moment) else None
    tier = (slots.get(slot) or {}).get("tier") if slot else None
    label = recipe.get("label") if isinstance(recipe.get("label"), str) and recipe.get("label").strip() else rid
    return {
        "v": 2, "id": sid, "name": label[:120], "project": OUTPOSTS, "slot": slot,
        "tier": tier if tier in TIERS else None,
        "layers": [{"id": "l_1", "name": "Notes", "kind": "notes", "start": 0, "gainDb": 0,
                    "mute": False, "solo": False, "notes": recipe.get("notes") or [], "fx": []}],
        "fx": [], "from": rid, "created": stamp, "updated": stamp,
    }


def migrate_custom(project: dict) -> None:
    """Once ever: every recipe in data/custom.json becomes an Outposts sound. custom.json is kept."""
    done = read_json(MIGRATIONS, {})
    if not isinstance(done, dict):
        done = {}
    if "customToOutposts" in done:
        return
    source = DATA / "custom.json"
    record = {"at": now_iso(), "from": "data/custom.json", "found": source.is_file(), "sounds": []}
    recipes = read_json(source, None) if source.is_file() else []
    if not isinstance(recipes, list):
        record["error"] = "custom.json could not be read as a list of recipes; nothing was migrated"
        recipes = []
    slots = {s["id"]: s for s in project.get("slots") or [] if isinstance(s, dict) and "id" in s}
    sounds = project_dir(OUTPOSTS) / "sounds"
    taken = {p.stem for p in sound_files(OUTPOSTS)}
    stamp = now_iso()
    for r in recipes:
        if not isinstance(r, dict) or not isinstance(r.get("id"), str) or not r["id"] or not isinstance(r.get("notes", []), list):
            continue
        sid = recipe_sound_id(r["id"], taken)
        taken.add(sid)
        write_atomic(sounds / f"{sid}.json", sound_from_recipe(r, sid, slots, stamp))
        record["sounds"].append(sid)
    done["customToOutposts"] = record
    write_atomic(MIGRATIONS, done)
    log(f"migrated {len(record['sounds'])} custom recipe(s) into Outposts sounds")


def bootstrap() -> None:
    """First run: the Outposts project from kit/moments.js, then the one-time custom.json migration.
    Later runs keep the Outposts slots in step with kit/moments.js."""
    PROJECTS.mkdir(parents=True, exist_ok=True)
    try:
        slots = outposts_slots()
    except (OSError, ValueError) as e:
        log(f"could not read kit/moments.js, so the Outposts project waits for the next start: {e}")
        slots = None
    pfile = project_dir(OUTPOSTS) / "project.json"
    with LOCK:
        project = read_json(pfile, None)
        if not pfile.exists():
            if slots is None:
                return
            project = {"id": OUTPOSTS, "name": "Outposts", "kind": OUTPOSTS, "slots": slots, "key": outposts_key()}
            write_atomic(pfile, project)
            (project_dir(OUTPOSTS) / "sounds").mkdir(parents=True, exist_ok=True)
            log(f"created the Outposts project with {len(slots)} slots")
        elif not isinstance(project, dict):
            log("data/projects/outposts/project.json can't be read; left as it is")
            return
        elif project.get("kind") == OUTPOSTS and slots is not None and project.get("slots") != slots:
            project["slots"] = slots
            write_atomic(pfile, project)
            log("updated the Outposts slots from kit/moments.js")
        migrate_custom(project)


# -------------------------------------------------------------- handler ----

class Handler(BaseHTTPRequestHandler):
    server_version = "SoundWorkbench/2.0"
    sys_version = ""
    protocol_version = "HTTP/1.1"
    timeout = 120             # an idle kept-alive connection is closed after this many seconds
    reveal_enabled = True     # --no-reveal: /api/reveal checks the path but opens nothing

    _unread = 0               # request body bytes not read yet (-1: unknown length)
    _sent = False

    # ------------------------------------------------------------ plumbing --
    def log_message(self, fmt, *args):
        log(fmt % args)

    def send_response(self, code, message=None):
        self._sent = True
        super().send_response(code, message)

    def host_ok(self) -> bool:
        host = (self.headers.get("Host") or "").lower()
        port = self.server.server_address[1]
        return host in (f"127.0.0.1:{port}", f"localhost:{port}", "127.0.0.1", "localhost")

    def origin_ok(self) -> bool:
        origin = self.headers.get("Origin")
        if origin is None:
            return True
        port = self.server.server_address[1]
        return origin.lower() in (f"http://127.0.0.1:{port}", f"http://localhost:{port}")

    def body_length(self) -> int:
        te = (self.headers.get("Transfer-Encoding") or "").strip().lower()
        if te and te != "identity":
            return -1
        cl = self.headers.get("Content-Length")
        if cl is None:
            return 0
        try:
            n = int(cl)
        except ValueError:
            return -1
        return n if n >= 0 else -1

    def keep_alive_ok(self) -> bool:
        """After this response, can the connection serve another request?"""
        return 0 <= self._unread <= DRAIN_MAX

    def drain(self) -> None:
        """Read and drop a body nobody read, so it is never taken for the next request."""
        left, self._unread = self._unread, 0
        if left < 0 or left > DRAIN_MAX:
            self.close_connection = True
            return
        try:
            while left > 0:
                chunk = self.rfile.read(min(left, 1 << 20))
                if not chunk:
                    self.close_connection = True
                    return
                left -= len(chunk)
        except OSError:
            self.close_connection = True

    def send_body(self, status: int, body: bytes, ctype: str, path: str = "", extra: dict | None = None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        if not self.keep_alive_ok():
            self.close_connection = True
            self.send_header("Connection", "close")
        if any(path == p or (p != "/" and path.startswith(p)) for p in NO_STORE):
            self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, status: int, value, extra: dict | None = None):
        body = (json.dumps(value, ensure_ascii=False) + "\n").encode("utf-8")
        self.send_body(status, body, "application/json; charset=utf-8", "/api/", extra)

    def refuse(self, status: int, message: str, extra: dict | None = None):
        self.send_json(status, {"error": message}, extra)

    def send_error(self, code, message=None, explain=None):
        """http.server's own refusals (bad request line, unknown method...) as JSON too."""
        self.close_connection = True
        self._unread = -1
        text = {
            HTTPStatus.NOT_IMPLEMENTED: f"The workbench doesn't answer {self.command or 'that'} requests.",
            HTTPStatus.REQUEST_URI_TOO_LONG: "That address is too long.",
            HTTPStatus.REQUEST_HEADER_FIELDS_TOO_LARGE: "That request's headers are too large.",
        }.get(code) or (message if message and message.isascii() else None) or "That request couldn't be read."
        try:
            self.refuse(code, text)
        except OSError:
            pass

    def handle_expect_100(self):
        """Refuse an over-size upload before its body is sent (curl and friends ask first)."""
        n = self.body_length()
        limit = self.limit_for(urlsplit(self.path).path)
        if n > limit:
            self._unread = -1   # the body never comes: answer, then close
            self.close_connection = True
            self.refuse(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, self.too_big_message(limit))
            return False
        return super().handle_expect_100()

    @staticmethod
    def limit_for(path: str) -> int:
        if path.startswith("/api/projects/") and path.endswith("/audio"):
            return MAX_AUDIO
        if path.startswith("/api/projects/") and path.endswith("/export"):
            return MAX_EXPORT
        if path in ("/api/picks", "/api/custom"):
            return MAX_BODY
        return MAX_JSON

    @staticmethod
    def too_big_message(limit: int) -> str:
        if limit == MAX_AUDIO:
            return "That file is over 50 MB, the largest sound the workbench takes."
        if limit == MAX_EXPORT:
            return "That sound is too long to export (over 100 MB as a WAV)."
        return "body too large" if limit == MAX_BODY else "That request is larger than 2 MB."

    # ----------------------------------------------------------- dispatch --
    def do_GET(self):
        self.dispatch()

    do_HEAD = do_PUT = do_POST = do_DELETE = do_PATCH = do_OPTIONS = do_GET

    def dispatch(self):
        self._unread = self.body_length()
        self._sent = False
        try:
            if not self.host_ok():
                raise ApiError(HTTPStatus.FORBIDDEN, "wrong host")
            if self.command not in ("GET", "HEAD") and not self.origin_ok():
                raise ApiError(HTTPStatus.FORBIDDEN, "Only the workbench's own page may change its files.")
            parts = urlsplit(self.path)
            path = parts.path
            if path == "/api" or path.startswith("/api/"):
                self.api(path, parts.query)
            elif path.startswith("/data/"):
                self.data_file(path)
            else:
                self.static(path)
        except ApiError as e:
            if self._sent:
                self.close_connection = True
            else:
                self.refuse(e.status, e.message, e.headers)
        except (ConnectionError, TimeoutError):
            self.close_connection = True
        except Exception as e:  # never leave a request without an answer
            log("error: " + "".join(traceback.format_exception(e)).strip())
            if self._sent:
                self.close_connection = True
            else:
                self.refuse(HTTPStatus.INTERNAL_SERVER_ERROR,
                            f"Something went wrong inside the workbench server ({type(e).__name__}: {e}).")
        finally:
            self.drain()

    def methods(self, table: dict, *args):
        """Run the handler for this method; HEAD runs GET (send_body leaves the body off)."""
        method = "GET" if self.command == "HEAD" else self.command
        fn = table.get(method)
        if fn is None:
            allow = ", ".join(sorted(set(table) | ({"HEAD"} if "GET" in table else set())))
            raise ApiError(HTTPStatus.METHOD_NOT_ALLOWED,
                           f"{self.command} isn't allowed here; this address takes {allow}.", {"Allow": allow})
        return fn(*args)

    def api(self, path: str, query: str):
        segs = path.split("/")[2:]
        if segs and segs[-1] == "":
            segs = segs[:-1]
        segs = [unquote(s) for s in segs]   # an encoded "/" or ".." is then refused by the id check
        q = parse_qs(query, keep_blank_values=True)
        n = len(segs)
        head = segs[0] if segs else ""
        if n == 1 and head == "picks":
            return self.methods({"GET": self.get_picks, "PUT": self.put_picks})
        if n == 1 and head == "custom":
            return self.methods({"GET": self.get_custom, "PUT": self.put_custom})
        if n == 1 and head == "status":
            return self.methods({"GET": self.get_status})
        if n == 1 and head == "reveal":
            return self.methods({"POST": self.post_reveal})
        if head == "projects":
            if n == 1:
                return self.methods({"GET": self.get_projects, "POST": self.post_project})
            pid = self.need_id(segs[1], "project")
            if n == 2:
                return self.methods({"GET": self.get_project, "PUT": self.put_project}, pid)
            if n == 3 and segs[2] == "sounds":
                return self.methods({"GET": self.get_sounds}, pid)
            if n == 4 and segs[2] == "sounds":
                sid = self.need_id(segs[3], "sound")
                return self.methods({"GET": self.get_sound, "PUT": self.put_sound, "DELETE": self.delete_sound}, pid, sid)
            if n == 3 and segs[2] == "audio":
                return self.methods({"POST": self.post_audio}, pid, q)
            if n == 3 and segs[2] == "export":
                return self.methods({"POST": self.post_export}, pid, q)
        raise ApiError(HTTPStatus.NOT_FOUND, "no such endpoint")

    @staticmethod
    def need_id(value: str, what: str) -> str:
        if not SAFE_ID.match(value):
            raise ApiError(HTTPStatus.BAD_REQUEST,
                           f"A {what} id is 1 to 64 lower-case letters, digits, - or _ ({value[:70]!r} isn't).")
        return value

    # --------------------------------------------------------- body input --
    def need_type(self, allowed: tuple[str, ...], message: str, allow_empty: bool = False):
        ctype = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if not ctype and allow_empty:
            return
        ok = any(ctype == a or (a.endswith("/*") and ctype.startswith(a[:-1])) for a in allowed)
        if not ok:
            raise ApiError(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, message)

    def need_length(self, limit: int) -> int:
        if self._unread < 0:
            raise ApiError(HTTPStatus.LENGTH_REQUIRED, "Content-Length required")
        if self.headers.get("Content-Length") is None:
            raise ApiError(HTTPStatus.LENGTH_REQUIRED, "Content-Length required")
        if self._unread > limit:
            raise ApiError(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, self.too_big_message(limit))
        return self._unread

    def read_body(self, limit: int) -> bytes:
        length = self.need_length(limit)
        raw = self.rfile.read(length)
        self._unread = length - len(raw)
        if self._unread:
            self.close_connection = True
            self._unread = 0
            raise ApiError(HTTPStatus.BAD_REQUEST, "The request stopped before it finished.")
        return raw

    def read_json_body(self, limit: int = MAX_JSON):
        self.need_type(("application/json",), "send application/json")
        raw = self.read_body(limit)
        try:
            return strict_json(raw)
        except (UnicodeDecodeError, ValueError, RecursionError):
            raise ApiError(HTTPStatus.BAD_REQUEST, "body is not valid JSON")

    def read_body_to_file(self, limit: int, dest: Path) -> tuple[int, str]:
        """Stream the body into a file, returning (size, sha1 hex)."""
        length = self.need_length(limit)
        h = hashlib.sha1()
        left = length
        with dest.open("wb") as f:
            while left > 0:
                chunk = self.rfile.read(min(left, 1 << 20))
                if not chunk:
                    break
                f.write(chunk)
                h.update(chunk)
                left -= len(chunk)
                self._unread = left
        if left:
            self.close_connection = True
            self._unread = 0
            raise ApiError(HTTPStatus.BAD_REQUEST, "The upload stopped before it finished.")
        return length, h.hexdigest()

    BINARY_TYPES = ("application/octet-stream", "audio/*", "video/*")

    # ------------------------------------------------------------ v1 API --
    def get_picks(self):
        self.send_json(200, read_json(DATA / "picks.json", {}))

    def get_custom(self):
        self.send_json(200, read_json(DATA / "custom.json", []))

    def put_v1(self, problem_of, file: Path):
        value = self.read_json_body(MAX_BODY)
        problem = problem_of(value)
        if problem:
            raise ApiError(HTTPStatus.BAD_REQUEST, problem)
        try:
            write_atomic(file, value)
        except OSError as e:
            raise ApiError(HTTPStatus.INTERNAL_SERVER_ERROR, f"could not write {file.name}: {e}")
        self.send_json(200, {"ok": True})

    def put_picks(self):
        self.put_v1(valid_picks, DATA / "picks.json")

    def put_custom(self):
        self.put_v1(valid_custom, DATA / "custom.json")

    # ------------------------------------------------------------ status --
    def get_status(self):
        self.send_json(200, {"app": "Sound Workbench", "version": 2,
                             "ffmpeg": bool(find_tool("ffmpeg")), "ffprobe": bool(find_tool("ffprobe")),
                             "reveal": self.reveal_enabled, "data": str(DATA)})

    # ---------------------------------------------------------- projects --
    def get_projects(self):
        self.send_json(200, list_projects())

    def post_project(self):
        body = self.read_json_body()
        if not isinstance(body, dict):
            raise ApiError(400, "Send the new project as an object: { name, slots }.")
        name = body.get("name")
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 80:
            raise ApiError(400, "A project needs a name of 1 to 80 characters.")
        name = name.strip()
        slots = clean_slots(body.get("slots"))
        key = clean_key(body.get("key"))
        with LOCK:
            base = slugify(name)
            pid, n = base, 2
            while (project_dir(pid)).exists():
                pid, n = f"{base}-{n}", n + 1
            project = {"id": pid, "name": name, "kind": "game", "slots": slots, "key": key}
            write_atomic(project_dir(pid) / "project.json", project)
            (project_dir(pid) / "sounds").mkdir(parents=True, exist_ok=True)
        log(f"created project {pid!r}")
        self.send_json(201, project)

    def get_project(self, pid):
        self.send_json(200, load_project(pid))

    def put_project(self, pid):
        body = self.read_json_body()
        if not isinstance(body, dict):
            raise ApiError(400, "A project must be a JSON object.")
        with LOCK:
            old = load_project(pid)
            if body.get("id", pid) != pid:
                raise ApiError(400, f"The project's id ({body.get('id')!r}) doesn't match the address ({pid!r}).")
            kind = body.get("kind", old.get("kind"))
            if kind != old.get("kind"):
                raise ApiError(400, "A project's kind can't be changed.")
            name = body.get("name", old.get("name"))
            if not isinstance(name, str) or not name.strip() or len(name.strip()) > 80:
                raise ApiError(400, "A project needs a name of 1 to 80 characters.")
            if kind == OUTPOSTS:
                slots = old.get("slots")
                if "slots" in body and body["slots"] != slots:
                    raise ApiError(400, "The Outposts slots are the game's moments (kit/moments.js), so they can't be edited here.")
            else:
                slots = clean_slots(body.get("slots", old.get("slots")))
            key = clean_key(body.get("key", old.get("key")))
            project = {k: v for k, v in body.items() if k not in ("id", "name", "kind", "slots", "key")}
            project = {"id": pid, "name": name.strip(), "kind": kind, "slots": slots, "key": key, **project}
            write_atomic(project_dir(pid) / "project.json", project)
        self.send_json(200, project)

    # ------------------------------------------------------------ sounds --
    def get_sounds(self, pid):
        load_project(pid)
        sounds = []
        for f in sound_files(pid):
            s = read_json(f, None)
            if isinstance(s, dict):
                sounds.append(s)
            else:
                log(f"skipped unreadable sound file {f.name} in {pid}")
        sounds.sort(key=lambda s: (stamp_key(s.get("updated")), stamp_key(s.get("created")), str(s.get("id"))), reverse=True)
        self.send_json(200, sounds)

    def get_sound(self, pid, sid):
        load_project(pid)
        s = read_json(project_dir(pid) / "sounds" / f"{sid}.json", None)
        if not isinstance(s, dict):
            raise ApiError(404, f"There's no sound {sid!r} in this project.")
        self.send_json(200, s)

    def put_sound(self, pid, sid):
        body = self.read_json_body()
        load_project(pid)
        problem = validate_sound(body, pid, sid)
        if problem:
            raise ApiError(400, problem)
        file = project_dir(pid) / "sounds" / f"{sid}.json"
        with LOCK:
            old = read_json(file, None)
            stamp = now_iso()
            created = old.get("created") if isinstance(old, dict) and isinstance(old.get("created"), str) else stamp
            body["created"], body["updated"] = created, stamp
            write_atomic(file, body)
        self.send_json(200, body)

    def delete_sound(self, pid, sid):
        load_project(pid)
        src = project_dir(pid) / "sounds" / f"{sid}.json"
        trash = project_dir(pid) / "trash"
        with LOCK:
            if not src.is_file():
                raise ApiError(404, f"There's no sound {sid!r} in this project.")
            trash.mkdir(parents=True, exist_ok=True)
            dest = trash / f"{sid}.json"
            if dest.exists():
                dest = trash / f"{sid}.{datetime.now().strftime('%Y%m%d-%H%M%S-%f')}.json"
            replace_retry(src, dest)
        log(f"moved {pid}/sounds/{sid}.json to trash/{dest.name}")
        self.send_json(200, {"ok": True, "trashed": f"trash/{dest.name}"})

    # ------------------------------------------------------------- audio --
    def post_audio(self, pid, q):
        load_project(pid)
        self.need_type(self.BINARY_TYPES, f"Send the sound file's raw bytes as application/octet-stream ({AUDIO_KINDS}).",
                       allow_empty=True)
        name = display_name((q.get("name") or [""])[0])
        ext = os.path.splitext(name)[1].lower().lstrip(".")
        audio = project_dir(pid) / "audio"
        with tempfile.TemporaryDirectory(prefix="sound-workbench-", ignore_cleanup_errors=True) as work:
            work = Path(work)
            upload = work / "upload.bin"
            size, digest = self.read_body_to_file(MAX_AUDIO, upload)
            if size == 0:
                raise ApiError(400, "That file is empty.")
            if ext not in AUDIO_EXT:
                ext = sniff_ext(upload) or ""
                if not ext:
                    raise ApiError(HTTPStatus.UNSUPPORTED_MEDIA_TYPE,
                                   f"The workbench reads {AUDIO_KINDS} files, and {name!r} isn't one of those.")
            if ext == "wave":
                ext = "wav"
            h = digest[:12]
            dest = audio / f"{h}.wav"
            with hash_lock(f"{pid}/{h}"):
                reused = dest.is_file()
                if reused:
                    try:
                        duration = wav_duration(dest)
                    except (OSError, ValueError):
                        reused = False
                if not reused:
                    duration = self.convert(upload, ext, work, dest)
                if not any((audio / "originals").glob(f"{h}.*")):
                    place_file(upload, audio / "originals" / f"{h}.{ext}")
            original = next((audio / "originals").glob(f"{h}.*"), None)
        log(f"{'reused' if reused else 'converted'} {name!r} -> {pid}/audio/{h}.wav ({duration:.3f} s)")
        self.send_json(200, {"file": f"audio/{h}.wav", "name": name, "duration": round(duration, 6),
                             "reused": reused, "original": f"audio/originals/{original.name}" if original else None})

    def convert(self, upload: Path, ext: str, work: Path, dest: Path) -> float:
        """ffmpeg: any sound file -> mono, 44.1 kHz, 16-bit WAV. Returns its length in seconds."""
        ffmpeg = need_ffmpeg()
        src = work / f"in.{ext}"
        os.replace(upload, src)
        try:
            seconds = probe_seconds(src)
            if seconds is not None and seconds > MAX_SECONDS + 0.5:
                raise ApiError(400, f"That sound is {seconds / 60:.0f} minutes long; the workbench takes sounds up to 10 minutes.")
            out = work / "out.wav"
            resample = ["-af", "aresample=44100:resampler=soxr:precision=28"] if has_soxr(ffmpeg) else []
            proc = run_tool([ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-i", str(src),
                             "-map", "0:a:0", "-vn", "-sn", "-dn", "-map_metadata", "-1", "-t", str(MAX_SECONDS + 1),
                             *resample, "-ac", "1", "-ar", "44100", "-c:a", "pcm_s16le",
                             "-fflags", "+bitexact", "-flags:a", "+bitexact", "-f", "wav", str(out)])
            if proc.returncode != 0 or not out.is_file():
                log(f"ffmpeg could not convert {src.name}: {tool_error(proc)}")
                raise ApiError(400, "That file couldn't be read as a sound. It may be damaged, or not really audio.")
            try:
                duration = wav_duration(out)
            except (OSError, ValueError):
                raise ApiError(500, "The converted sound came out unreadable.")
            if duration < 0.001:
                raise ApiError(400, "That file has no sound in it.")
            if duration > MAX_SECONDS + 0.5:
                raise ApiError(400, "That sound is longer than 10 minutes, the longest the workbench takes.")
            place_file(out, dest)
            return duration
        finally:
            if src.exists():
                os.replace(src, upload)   # the original goes on to audio/originals

    # ------------------------------------------------------------ export --
    def post_export(self, pid, q):
        load_project(pid)
        fmt = ((q.get("format") or ["wav"])[0] or "wav").lower()
        if fmt not in EXPORTS:
            raise ApiError(400, "Export as wav, mp3 or ogg.")
        self.need_type(("audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave", "application/octet-stream"),
                       "Send the rendered sound as audio/wav.", allow_empty=True)
        stem = export_stem((q.get("name") or ["sound"])[0])
        dest = project_dir(pid) / "exports" / f"{stem}.{fmt}"
        with tempfile.TemporaryDirectory(prefix="sound-workbench-", ignore_cleanup_errors=True) as work:
            work = Path(work)
            src = work / "in.wav"
            size, _ = self.read_body_to_file(MAX_EXPORT, src)
            with src.open("rb") as f:
                head = f.read(12)
            if size < 44 or head[:4] != b"RIFF" or head[8:12] != b"WAVE":
                raise ApiError(400, "The export must be sent as a WAV file.")
            if EXPORTS[fmt] is None:
                ready = src
            else:
                ffmpeg = need_ffmpeg()
                ready = work / f"out.{fmt}"
                proc = run_tool([ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-i", str(src),
                                 "-vn", "-map_metadata", "-1", *EXPORTS[fmt], str(ready)])
                if proc.returncode != 0 or not ready.is_file():
                    log(f"ffmpeg could not export {stem}.{fmt}: {tool_error(proc)}")
                    raise ApiError(500, f"The sound couldn't be written as {fmt.upper()}.")
            # Same name, same file: the new export replaces the old one, and the reply says so,
            # so the app can tell the person instead of overwriting silently.
            with hash_lock("export:" + os.path.normcase(str(dest))):
                replaced = dest.exists()
                place_file(ready, dest)
                written = dest.stat().st_size
        log(f"exported {pid}/exports/{dest.name}" + (" (replaced the earlier one)" if replaced else ""))
        self.send_json(200, {"path": str(dest), "file": f"exports/{dest.name}", "name": dest.name,
                             "format": fmt, "bytes": written, "replaced": replaced})

    # ------------------------------------------------------------ reveal --
    def post_reveal(self):
        body = self.read_json_body()
        raw = body.get("path") if isinstance(body, dict) else None
        if not isinstance(raw, str) or not raw.strip() or "\x00" in raw or len(raw) > 1024:
            raise ApiError(400, "Send { path } with the file to show.")
        p = Path(raw.strip())
        if not p.is_absolute():
            p = ROOT / p
        try:
            target = p.resolve()
            target.relative_to(DATA.resolve())
        except (ValueError, OSError):
            raise ApiError(403, "Only files inside the workbench's data folder can be shown.")
        if target == DATA.resolve():
            raise ApiError(403, "Only files inside the workbench's data folder can be shown.")
        if not target.exists():
            raise ApiError(404, "That file isn't there any more.")
        opened = False
        if self.reveal_enabled:
            if os.name != "nt":
                raise ApiError(501, "Showing files is only set up for Windows.")
            subprocess.Popen(f'explorer /select,"{target}"', close_fds=True)
            opened = True
        self.send_json(200, {"ok": True, "path": str(target), "opened": opened})

    # ------------------------------------------------------- static files --
    def static_file(self, path: str) -> Path | None:
        if path == "/" or path == "/index.html":
            return ROOT / "web" / "index.html"
        for prefix, base in STATIC.items():
            if path.startswith(prefix):
                rel = path[len(prefix):]
                if not rel or "\x00" in rel:
                    return None
                base = base.resolve()
                target = (base / rel).resolve()
                try:
                    target.relative_to(base)
                except ValueError:
                    return None  # outside its folder: refused
                return target
        return None

    def static(self, raw_path: str):
        if self.command not in ("GET", "HEAD"):
            raise ApiError(HTTPStatus.METHOD_NOT_ALLOWED, "method not allowed", {"Allow": "GET, HEAD"})
        path = unquote(raw_path)
        target = self.static_file(path)
        if target is None or not target.is_file():
            raise ApiError(HTTPStatus.NOT_FOUND, "not found")
        ctype = MIME.get(target.suffix.lower())
        if ctype is None:
            raise ApiError(HTTPStatus.FORBIDDEN, "file type not served")
        try:
            body = target.read_bytes()
        except OSError:
            raise ApiError(HTTPStatus.NOT_FOUND, "not readable")
        self.send_body(200, body, ctype, path if path != "/index.html" else "/")

    def data_file(self, raw_path: str):
        """GET /data/projects/<pid>/audio/<file> and /audio/originals/<file>; nothing else under data/."""
        if self.command not in ("GET", "HEAD"):
            raise ApiError(HTTPStatus.METHOD_NOT_ALLOWED, "method not allowed", {"Allow": "GET, HEAD"})
        segs = [unquote(s) for s in raw_path.split("/")[2:]]
        ok = (len(segs) in (4, 5) and segs[0] == "projects" and SAFE_ID.match(segs[1]) and segs[2] == "audio"
              and (len(segs) == 4 or segs[3] == "originals"))
        name = segs[-1] if ok else ""
        if not ok or not re.match(r"^[A-Za-z0-9_-]{1,64}\.[A-Za-z0-9]{1,5}$", name):
            raise ApiError(HTTPStatus.NOT_FOUND, "That isn't a sound file the workbench serves.")
        base = (project_dir(segs[1]) / "audio").resolve()
        target = (base / "/".join(segs[3:])).resolve()
        try:
            target.relative_to(base)
        except ValueError:
            raise ApiError(HTTPStatus.NOT_FOUND, "That isn't a sound file the workbench serves.")
        ctype = AUDIO_MIME.get(target.suffix.lower())
        if ctype is None or not target.is_file():
            raise ApiError(HTTPStatus.NOT_FOUND, "That sound file isn't in this project.")
        try:
            f = target.open("rb")
        except OSError:
            raise ApiError(HTTPStatus.NOT_FOUND, "That sound file can't be read.")
        with f:
            size = os.fstat(f.fileno()).st_size
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(size))
            self.send_header("X-Content-Type-Options", "nosniff")
            # Named by the hash of their bytes, so a file never changes under its name.
            self.send_header("Cache-Control", "max-age=31536000, immutable")
            if not self.keep_alive_ok():
                self.close_connection = True
                self.send_header("Connection", "close")
            self.end_headers()
            if self.command != "HEAD":
                shutil.copyfileobj(f, self.wfile, 1 << 20)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 64   # the page loads a few dozen modules at once
    # On Windows SO_REUSEADDR lets a second server bind a port that is already serving,
    # and the two then split the requests. Without it a second start fails plainly.
    allow_reuse_address = os.name != "nt"


def main():
    ap = argparse.ArgumentParser(description="Sound Workbench server")
    ap.add_argument("--port", type=int, default=8783)
    ap.add_argument("--no-reveal", action="store_true", help="check /api/reveal paths but never open Explorer (tests)")
    args = ap.parse_args()
    Handler.reveal_enabled = not args.no_reveal
    DATA.mkdir(exist_ok=True)
    try:
        bootstrap()
    except OSError as e:
        log(f"could not prepare the Outposts project: {e}")
    try:
        httpd = Server(("127.0.0.1", args.port), Handler)
    except OSError as e:
        in_use = getattr(e, "winerror", None) == 10048 or e.errno in (errno.EADDRINUSE, 10048)
        log(f"Port {args.port} is already in use, so the workbench can't start (is it already open?)." if in_use
            else f"The workbench can't use port {args.port}: {e}")
        sys.exit(1)
    if sys.stdout:
        print(f"Sound Workbench on http://127.0.0.1:{args.port}/", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()

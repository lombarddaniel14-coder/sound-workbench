<div align="center">

<img src="web/icon.png" width="120" alt="Sound Workbench icon: a yellow drum on a wooden bench">

# Sound Workbench

**A sound editor for game developers. Make sounds from scratch, or edit your own.**

Generate a coin, a jump or an explosion from nothing, write notes on a grid, or drop in a file and change just one part of it.
Layer it, check it, hear it in your game's moments, export it. No AI inside: you make every sound.

[![Windows 11](https://img.shields.io/badge/tested%20on-Windows%2011-0078D6?logo=windows11&logoColor=white)](#-getting-started)
[![Python 3.10+](https://img.shields.io/badge/server-Python%203.10%2B%2C%20no%20packages-3776AB?logo=python&logoColor=white)](#-getting-started)
[![No build step](https://img.shields.io/badge/web-plain%20JS%2C%20no%20build-F7C23C)](#-how-it-works)
[![License: MIT](https://img.shields.io/badge/license-MIT-2EA44F)](LICENSE)

[Get started](#-getting-started) &nbsp;·&nbsp; [What it does](#-what-it-does) &nbsp;·&nbsp; [How it works](#-how-it-works) &nbsp;·&nbsp; [How it was built](#-how-it-was-built)

</div>

https://github.com/user-attachments/assets/277304c5-d44f-4b5e-8536-c322a731b967

<div align="center"><sub>67 seconds, sound on. No player (in the GitHub app, say)? <a href="docs/media/demo.gif">Watch a clip as a GIF</a>.</sub></div>

> [!NOTE]
> Made for **Outposts**, a habit game in TestFlight, whose 23 game moments come built in as a sample project. It works for any game: start a project, name your moments, and make a sound for each one.

<br>

## ✨ What it does

| | |
|:--|:--|
| 🎲 **Make a sound from nothing**<br><sub>12 kinds: Coin, Jump, Laser, Explosion, Power-up, Hit, Blip, Click, Whoosh, Magic, Alarm, Bubble. Roll a new one, vary the one you like, shape pitch, length and punch, or open every setting of the synth. It snaps to your game's key.</sub> | <img src="docs/media/generate.png" alt="The generator: twelve kinds of sound and the sliders that shape one"> |
| ✂️ **Edit just one part**<br><sub>Drag across the waveform to pick a part, then Cut, Keep only, Mute, Fade in, Fade out, Reverse, Louder, Quieter, or put any effect on that part alone.</sub> | <img src="docs/media/edit-a-part.png" alt="A part of a door sound picked on the waveform, with an echo on only that part"> |
| 🎹 **Compose on a note grid**<br><sub>Nine instruments: steel pan, bell, glint, coin, stamp thump, wood block, plucked string, plus paper and wave textures. Notes can climb with the player's streak.</sub> | <img src="docs/media/note-grid.png" alt="The note grid with steel pan notes and their levels"> |
| 🧱 **Layer anything**<br><sub>One sound can hold notes, uploaded audio and generators together, each with its own level, mute and solo, mixed under shared effects.</sub> | <img src="docs/media/editor.png" alt="A coin sound made of three layers: a steel pan run, a coin sparkle and a low thud"> |
| 🎮 **Pick a sound for every moment**<br><sub>Each moment of your game gets drafts, your own sounds and a pick. Play a whole sequence of moments in context to hear how they sit together.</sub> | <img src="docs/media/moments.png" alt="The Coins in moment: today's sound, three drafts and the player's own sound, each with its checks"> |

**And:**

- **24 effects in 6 groups.** Level: Volume, Normalize, Fade in, Fade out. Edit: Trim, Cut, Mute part, Insert silence, Reverse, Repeat. Pitch & time: Speed, Pitch, Stretch. Tone: Low-pass, High-pass, Band-pass, EQ. Space: Reverb, Echo, Chorus. Colour: Tremolo, Distortion, Bitcrush, Compressor.
- **Upload** WAV, MP3, OGG, FLAC, M4A or AIFF. Files become mono 44.1 kHz, and the original is kept.
- **Seven checks on every sound:** length, loudness, phone speaker, in key, direction (does it rise or fall), ends cleanly, no crackle.
- **Hear on a phone:** one switch plays everything the way a phone speaker would.
- **Export** WAV, MP3 or OGG, straight into the project's `exports/` folder.
- **Nothing is destroyed.** Every edit is a step in the sound's recipe, so undo always works and the uploaded file is never changed. The same recipe always renders the same samples.

<br>

## 🚀 Getting started

You need **Python 3.10 or newer** (no packages to install) and a Chromium browser such as Chrome or Edge. **ffmpeg** is needed for uploads and for MP3 or OGG export; making sounds, editing them and WAV export work without it.

```powershell
git clone https://github.com/lombarddaniel14-coder/sound-workbench.git
cd sound-workbench
python server.py
```

Then open **http://127.0.0.1:8783**. Use `--port 9000` for another port. The server only listens on your own computer.

Your projects, sounds, uploads and exports are saved in `data/` next to `server.py`. Deleted sounds go to a project's `trash/` folder, never away for good.

<details>
<summary><b>Installing ffmpeg</b></summary>

| | |
|:--|:--|
| Windows | `winget install Gyan.FFmpeg` |
| macOS | `brew install ffmpeg` |
| Linux | `sudo apt install ffmpeg` (or your distro's package) |

Sound Workbench looks for it on your `PATH`, or set `SW_FFMPEG` to its full path.
</details>

**Platforms.** Built and tested on Windows 11. The server and the page are plain Python and JavaScript, so macOS and Linux should work, but they haven't been tested. "Show in folder" only opens Explorer on Windows.

**The Outposts sample.** The project's "Today in the game" rows point at the sounds Outposts ships, which aren't in this repository, so those rows won't play in a fresh copy. Everything else in the sample works: 69 drafts across 23 moments, written as recipes in E♭ major pentatonic.

<br>

## 🧰 How it works

| Part | What it is |
|:--|:--|
| `kit/` | The sound engine. Plain ES modules with no dependencies, so the same code renders in the browser and in Node. `voices.js` (the nine instruments), `gen.js` (the twelve generators), `fx/` (the 24 effects and part edits), `sound.js` (the sound document: layers plus non-destructive edits), `render.js`, `checks.js`, `wav.js`. |
| `web/` | The app. Plain JavaScript and canvas, no framework and no build step. `editor/` holds the waveform, the layers, the note grid and the effects chain; `views/` the moments and the Outposts sample; `core/` the store, the API calls and playback. |
| `server.py` | One file, Python standard library only. Serves the page, saves projects as JSON, converts uploads and encodes exports with ffmpeg. Binds `127.0.0.1` and nothing else. |
| `tests/`, `kit/test/` | The server's tests and the engine's tests. |

A sound is a small JSON document: its layers (notes, audio or a generator), then a list of edits, each with the part it applies to. Rendering replays that list from the start, which is why every edit can be undone and nothing is ever written over.

### Tests

```powershell
node --test "kit/test/*.test.mjs"      # the engine (Node 22 or newer)
python -m unittest tests.test_server   # the server, on a temporary copy
```

<br>

## 🤖 How it was built

I directed it; Claude agents built it, in one day (13 December 2026). After a research pass on how game sounds are made today and a proposal, four agents built the first version. A swarm of 33 took it from there, working against a written contract: 10 builders, each on its own part of the code, an orchestrator, an integrator, 4 QA testers (one trying to break it, one checking the audio by measurement, one using it for the first time, one on the look), fixers, and a verifier who re-ran everything. At the end, 259 engine tests, 40 server tests and 32 end-to-end checks passed.

The code was written by AI. The app has none: nothing in it calls a model, and every sound comes from what you do.

> [!NOTE]
> A personal open-source project. Claude is a product of Anthropic; this project isn't affiliated with Anthropic.

<br>

## 📄 License

[MIT](LICENSE). The fonts in `web/fonts/` (Baloo 2, Nunito, Jersey 15) are under the SIL Open Font License; their licence files are beside them.

Bug reports and ideas are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

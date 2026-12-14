# Contributing to Sound Workbench

Thanks for wanting to help. Bug reports and ideas are as welcome as code: use the issue forms.

## Running it from source

Follow [Getting started](README.md#-getting-started) in the README.

## Before you open a pull request

```powershell
node --test "kit/test/*.test.mjs"      # the engine (Node 22 or newer)
python -m unittest tests.test_server   # the server, on a temporary copy
```

- **Add a test** for anything you add or fix: engine changes in `kit/test/`, server changes in `tests/test_server.py`.
- **Keep the engine pure.** `kit/` has no dependencies, no DOM and no Node built-ins, so the same code runs in the browser and in Node. Same recipe in, same samples out.
- **Keep the server standard-library only,** with ffmpeg called as a program. It binds `127.0.0.1` and nothing else.
- **Never destroy a user's work.** Edits are steps in a recipe; uploads keep their original; deleting a sound moves it to the project's `trash/`.
- **No build step** for `web/`: plain JavaScript modules and CSS.
- **Keep personal things out:** your name, your paths, your game's private sounds. Your work lives in `data/`, which git ignores.

## Licence

By contributing you agree that your work is released under the [MIT License](LICENSE), like the rest of the project.

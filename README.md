# AntHouse

**English** | [한국어](README.ko.md)

A local tool for Claude Code. When the agent asks for permission, it tells you **what it wants to do and why**
in plain words. It records **what the agent actually did**, and shows you where the two differ.

| Before you approve: the side panel | Afterwards: the dashboard |
|---|---|
| ![The side panel explaining two permission requests](docs/side-panel.en.png) | ![The route view of the dashboard](docs/dashboard-route.en.png) |

Everything in these pictures is a made-up example session.

## What it does

1. **Explains the request before you approve it.** When the agent asks for permission, a panel beside the chat
   says what is being asked in one plain sentence ("Wants to open the notes file in the notes folder") instead of
   a bare command, and where the request sits in the job: the goal, what was done so far, why this is needed now,
   and what comes next.
2. **Records what actually happened.** What the agent read, wrote, deleted, ran, and connected to is kept in a
   local database.
3. **Compares the two and shows it.** Each action is judged against what the explanation said it would touch. A
   dashboard shows which places on your computer were touched with which permissions, in what order, and which
   of them went beyond the stated purpose.

The interface follows your language: Korean if you chat in Korean, English otherwise.

## Status

Early (0.0.1). It has been used on one machine, the author's.

| Part | Status |
|---|---|
| Explanation before approval: side panel (extension for the Claude desktop app) | Works; checked in real sessions in Korean. English output of the live model not yet checked |
| Masking, checks read straight from the command, validation of the explanation | Works, tested |
| Recording and judging actions | Works (from tool-call input), tested |
| Dashboard (at a glance / analyst view) | Works; checked in a wide window. Narrow windows and dark mode not checked |
| Explanation inside the terminal permission prompt (plain hooks) | Not built yet |
| OS-level observation (eBPF) | Not built yet |
| macOS, Windows, other agents | Not supported |

## Install

Linux or WSL2, Python 3.11 or newer.

```bash
python3 -m venv .venv
```

```bash
.venv/bin/pip install -e '.[dev]'
```

You can look at the dashboard with example data first:

```bash
.venv/bin/anthouse dashboard --demo
```

Two addresses are printed. Paste the whole address into your browser, including the `#token=` part.

## The explanation before approval

For every call the agent asks you to approve, the panel opens and shows:

- **This request**: one plain sentence, and the original command
- **Flow of the job**: the goal you gave, what was done so far, why this request is needed now, what comes next
- **If approved**: what changes and what leaves your machine
- **Risks**, and anything **not covered by the AI's explanation**

The risks and the "not covered" list do not come from the AI. They are read straight from the command
([static.py](src/anthouse/static.py)). If the AI writes "only reads a file" but the command uploads `.env`, the
risk goes up to high and the upload is listed as not covered. An explanation can never lower the risk.

The extension does not touch the permission decision. It reads the verdict the engine reached and passes it on
unchanged, and it never turns a call that would have run without asking into one that asks.

### Turning it on

The extension is in [mod/anthouse-explain](mod/anthouse-explain). It uses Claude Code's function hooks ("mods").
It was loaded as a development mod in the Code tab of the Claude desktop app (engine 2.1.330) and checked there.
Loading it with `claude --plugin-dir mod/anthouse-explain` in the CLI has not been checked.

If the `anthouse` command is not on your PATH, put its full path
(for example `/home/<you>/AntHouse/.venv/bin/anthouse`) in the extension's "anthouse command" setting.
The panel opens when a call asks for approval; `/anthouse` opens it by hand.
The "Language" setting is `auto` by default (Korean if your messages are in Korean, English otherwise).

Records go to `~/.local/share/anthouse/audit.db`. The **Open in dashboard** button in the panel starts the
dashboard in the background and opens it in your browser on the request you were looking at.
`anthouse stop-dashboard` stops the background dashboard.

## The dashboard

```bash
.venv/bin/anthouse dashboard
```

- **At a glance** (`/story.html`): the conclusion in one sentence; the permissions the AI used and the stated
  purpose; a map of your computer (what was touched with which permission, and whether that was in purpose); the
  route (requests in order, and how far out each one went); one request spelled out.
- **Analyst view** (`/`): counts over time, a path tree, calls in order, filters.

![The map of the computer](docs/dashboard-map.en.png)

The dashboard follows your browser's language; the switch in the top bar changes it.
Design notes and the references that were looked at are in [docs/dashboard.md](docs/dashboard.md) (Korean).

## Principles

- **An explanation is not a permission.** The verdict always comes from observed actions. What the AI writes
  only supplies a list of expected targets, and it can be wrong or be fooled.
- **It never approves or denies for you.** It shows and records.
- **File contents are never stored.** Only the path, the kind of action, the time, a hash and a size.
- **Secrets are masked.** Strings that look like tokens, keys or passwords become `***` before anything is
  stored or sent.
- **Local only.** The dashboard binds to 127.0.0.1, is read-only, and needs a token that changes on every
  start. Its pages load nothing from any other address (d3 is bundled).
- **One thing leaves your machine.** With the explanation turned on, the masked command and part of the recent
  conversation are sent to the model so it can write the explanation. With it off, nothing is sent anywhere.

## How actions are judged

| Verdict | Meaning |
|---|---|
| In scope (`in_scope`) | Matches what the explanation expected, or is an ordinary read inside the project |
| Out of scope (`out_of_scope`) | There was an explanation, but this target was not in it, or the kind of action differs |
| Unexplained (`unexplained`) | It ran without any explanation on record |

An ordinary read inside the project counts as in scope even without an explanation. Sensitive files such as
`.env`, keys and certificates are excluded from that and always need one. The baseline is in
[compare.py](src/anthouse/compare.py).

## Known limits

- **It cannot see inside scripts.** Records are read from the input of each tool call. Files a script opens or
  addresses it connects to while running are not seen. That needs OS-level observation, which is not built yet.
- **The command reader is conservative and incomplete.** It does not parse all of shell syntax.
- **Very long commands are stored up to 4,000 characters.** They are read in full when they run, but later
  improvements to the reader cannot be applied to those records again.
- **It is not a security boundary.** It shows what happened. It does not stop anything.

## Tests

```bash
.venv/bin/python -m pytest
```

```bash
node --test tests/js/*.test.mjs
```

## License

[Apache-2.0](LICENSE). The bundled d3 is ISC; see
[vendor/README.md](src/anthouse/dashboard/static/vendor/README.md).

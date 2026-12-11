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
| OS-level observation: `anthouse watch` | First version. Follows the programs the agent's commands start and their TCP connections, as an ordinary user, inside WSL and on the Windows side. It samples, so very short-lived programs are missed. Tried on one Windows 11 + WSL2 machine |
| Exact OS-level observation (eBPF, ETW) | Not built yet; both need administrator rights |
| Windows | Only as the host of WSL: the agent must run inside WSL. An agent running natively on Windows is not supported |
| macOS, other agents | Not supported |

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
- **Analyst view** (`/`): how many requests need a look; filters by verdict, kind of action and path; counts
  over time; a path tree; calls in order; for one call, what was said against what was done and the risk read
  from its input; and the list of what was seen but tied to no request.

![The map of the computer](docs/dashboard-map.en.png)

The dashboard follows your browser's language; the switch in the top bar changes it.

An explanation is written once, in the language of its request. Read in the other language, the dashboard
shows the translation if one is on record and the original otherwise, and says which. Translating happens only
when you ask for it, with the **Translate explanations…** button in the side panel or `/anthouse-translate`.
It first shows how many sentences there are and the expected tokens; the model is called only once you press
start. Translations are kept, so a sentence is paid for once. Only the sentences written to be read are
translated: verdicts, expected targets and risk levels stay exactly as recorded, whatever a translation says.
Design notes and the references that were looked at are in [docs/dashboard.md](docs/dashboard.md) (Korean).

## Watching at OS level

A command line does not show what a script does once it runs. `anthouse watch` follows the programs the
agent's commands actually start, and records what the command's own text did not show:

```bash
.venv/bin/anthouse watch
```

Leave it running in a terminal while you work with the agent. It prints what it sees and stores it against
the request it belongs to; the dashboard marks those rows **Seen while running**.

- **Inside WSL (or plain Linux)** it follows every program started under the agent's process, reads each
  one's arguments for file paths and addresses, and notes the TCP connections they hold.
- **On the Windows side**, when the machine is Windows with WSL: Windows cannot see into WSL, but it does
  see the Windows programs an agent starts from there (`cmd.exe`, `powershell.exe`, ...). A small probe
  run by Windows Python follows those, what they start in turn, and their connections. This needs Python
  installed on Windows; without it only the WSL side is watched.

It needs no administrator rights, only reads, and never touches the processes it follows. The price is that
it samples. Measured on the author's machine with `scripts/measure_watch.py`, which runs programs whose
lifetime is set exactly: it saw 59 to 60 of 60 programs that lived 5 ms or longer, 54 to 60 of those that
lived 3 ms, and at most a third of those that lived 1 ms; of 40 connections it saw all that stayed open
10 ms or longer. Not having seen something does not mean it did not happen. It does not see which files a
program opens, only the paths in its arguments. With no command running it used 3 to 8% of one core in WSL
(13 to 55% while a command starts programs non-stop) and about 5% on Windows. How requests are matched and
judged, what the measurement found and fixed, and the limits are in
[docs/os-observation.md](docs/os-observation.md) (Korean).

## Principles

- **An explanation is not a permission.** The verdict always comes from observed actions. What the AI writes
  only supplies a list of expected targets, and it can be wrong or be fooled.
- **It never approves or denies for you.** It shows and records.
- **File contents are never stored.** Only the path, the kind of action, the time, a hash and a size.
- **Secrets are masked.** Strings that look like tokens, keys or passwords become `***` before anything is
  stored or sent.
- **Local only.** The dashboard binds to 127.0.0.1, is read-only, and needs a token that changes on every
  start. Its pages load nothing from any other address (d3 is bundled).
- **Only model requests leave your machine, and there are two.** With the explanation turned on, the masked
  command and part of the recent conversation are sent to the model so it can write the explanation. When you
  ask for a translation, explanation sentences already stored (and already masked) are sent to the model. With
  neither, nothing is sent anywhere.
- **Those two are also where tokens are spent.** One explanation costs about 5,200 input and 640 output tokens
  (the average real use of 11 explanations on the author's machine; input ranged from 4,460 to 6,363). The count
  the model reports is recorded for each explanation and shown in the analyst view. A translation shows its
  estimate before it starts and what it really used when it ends. The estimate was checked against 6 real
  requests (168 sentences): the input came within 5%.

## How actions are judged

| Verdict | Meaning |
|---|---|
| In scope (`in_scope`) | Matches what the explanation expected, or is an ordinary read inside the project |
| Out of scope (`out_of_scope`) | There was an explanation, but this target was not in it, or the kind of action differs |
| Unexplained (`unexplained`) | It ran without any explanation on record |

An ordinary read inside the project counts as in scope even without an explanation. Sensitive files such as
`.env`, keys and certificates are excluded from that and always need one. The baseline is in
[compare.py](src/anthouse/compare.py).

An explanation that names too much names nothing. `/`, the whole home folder, or "any host" (`*`) do not
count as expected targets. A sensitive file is put in scope only by an explanation that points at that file
or its folder; a wide target such as `src/**` or the project folder does not cover it.

## Known limits

- **It sees only part of what happens inside scripts.** Without `anthouse watch`, records are read from the
  input of each tool call and nothing a script does while running is seen. With it, the programs a script
  starts and their connections are seen, but not very short-lived programs and not the files a program opens.
  Seeing those needs kernel-level observation (eBPF, ETW), which is not built yet.
- **The command reader is conservative and incomplete.** It does not parse all of shell syntax.
- **Very long commands are stored up to 4,000 characters.** They are read in full when they run, but later
  improvements to the reader cannot be applied to those records again.
- **What is written into a command is stored as part of the command.** Contents handed over by the file
  tools become a hash and a size, but a script or here-document (`<<EOF`) typed into a shell command is part
  of "what was run", so it is kept, masked, up to 4,000 characters.
- **Masking goes by shape and by name.** Known formats and names (`password`, `token`, `-u user:password`
  and the like) are masked; a secret with an ordinary name and an ordinary shape can get through.
- **The record lives under the same user as the AI.** What is being watched runs as the same account, so it
  could edit the record file or call this tool's recording commands itself. Such a command is recorded like
  any other, but the record is not tamper-proof.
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

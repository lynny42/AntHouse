# anthouse-explain

An extension ("mod") for the Claude desktop app and Claude Code. Whenever the agent asks you to approve a tool
call, a panel beside the chat explains that call in plain words. It is part of
[AntHouse](../../README.md) ([한국어](../../README.ko.md)).

The panel shows: the request as one plain sentence, the flow of the job (goal, what was done so far, now, next),
what approving changes, and the risks together with anything the AI's explanation did not cover.

- It does not change the permission decision. It reads the verdict the engine reached and passes it on unchanged.
- The risks and the "not covered" list are read straight from the call's input, not written by the AI.
- To write the explanation, the masked command and part of the recent conversation are sent to the model.
  Secrets become `***` and file contents become a hash and a size before anything is sent.
- On request only, it translates the stored explanations into the other language (Korean or English) so the
  dashboard can be read in either. It first shows the number of sentences and the expected tokens, and calls
  the model only when you start it. Only explanation sentences already stored are sent.

## Requirements

- An environment where Claude Code's function hooks (mods) are available. Checked in the Code tab of the desktop
  app with engine 2.1.330.
- The `anthouse` command (Python) from this repository, installed.

## Settings

| Setting | Meaning |
|---|---|
| anthouse command | The `anthouse` executable. Give the full path if it is not on PATH |
| Explainer model | The model that writes the explanations. A small, fast one is best |
| Language | `auto` (default), `ko` or `en`. `auto` is Korean if your recent messages are in Korean, English otherwise |

## Use

- The panel opens when a call asks for approval. `/anthouse` opens it by hand.
- **Translate explanations…** in the panel counts what this session has only in the other language and shows
  the expected cost; **Translate into …** starts, **Stop** ends it after the requests under way. Pressing it
  again later carries on with what is left.
- `/anthouse-translate` says the cost, `/anthouse-translate en` (or `ko`) starts. Add `all` to cover every
  recorded session instead of this one.
- If something seems off, ask the agent to "check the anthouse extension": its self-check tool tests the
  command, the recording step and the model's answer one by one and reports each.

## Development

Validate and test with the engine's own CLI:

```bash
claude plugin validate mod/anthouse-explain
```

```bash
claude plugin test mod/anthouse-explain
```

# slopstop

Claude Code hooks that block banned terms and phrases in Claude's output. The same list applies to final responses, subagent responses, file writes and edits, commit messages and PR bodies written through Bash, plans, questions to the user, artifacts, and MCP tool calls such as docs, Slack, and Google Workspace writes. A match blocks the response or the tool call and shows Claude the message attached to the banned term.

Requires Node 22.6 or newer. The hook is a single TypeScript file run with `node --experimental-strip-types`, so it has no dependencies and runs in Claude Code on the web.

## Install

```sh
./hooks/slopstop.ts install --user
./hooks/slopstop.ts install --project path/to/repo
```

`--user` copies the hook, config, and banned list to `~/.claude/slopstop/` and registers it in `~/.claude/settings.json`. `--project` does the same under `path/to/repo/.claude/`. Running `install` again updates the hook script and does not modify an existing config or banned list.

The hook is registered on `PreToolUse` (all tools), `Stop`, and `SubagentStop`. `slopstop.json` controls which of those perform checks.

Installing with both `--user` and `--project` registers the hook 2 times for that repo on a local machine, so each block message appears 2 times. Use only `--project` for repos that use the web setup below.

## Claude Code on the web

Cloud sessions at claude.ai/code clone the repo into a fresh VM. Files in `~/.claude/` on a local machine are not present there, so a `--user` install has no effect in the cloud. The hooks have to be committed to the repo.

1. Run `./hooks/slopstop.ts install --project path/to/repo` from a checkout of slopstop.
2. Commit `path/to/repo/.claude/settings.json` and `path/to/repo/.claude/slopstop/`, then push the branch that cloud sessions will use.
3. Optionally copy the writing instructions from this repo's `CLAUDE.md` into the target repo's `CLAUDE.md`. Cloud sessions load the repo's `CLAUDE.md`, and the instructions reduce how often the hooks block a response.
4. Start a cloud session on that repo and run `/hooks`. The slopstop command is listed under `PreToolUse`, `Stop`, and `SubagentStop` when the hooks are loaded.
5. Ask Claude to respond with a term from the list, such as "synergy". The `Stop` hook blocks the response and Claude receives the block message.

The hook command is `node --experimental-strip-types --no-warnings "$CLAUDE_PROJECT_DIR/.claude/slopstop/hooks/slopstop.ts"`. `$CLAUDE_PROJECT_DIR` is the repo root in cloud sessions, so the path resolves without changes.

Anthropic-hosted cloud environments have Node 20, 21, and 22 installed, with 22 on `PATH`. Type stripping requires Node 22.6 or newer, so the hook fails on Node 20 or 21. Run `node --version` in a cloud session to check the minor version if the hook reports a syntax error.

Repo hooks do not load in these cloud sessions:

- Sessions with multiple repositories. Anthropic-hosted environments ignore `.claude/settings.json` from all repos in a multi-repo session.
- Cloud threads in a claude.ai project. Project threads do not run hooks from the repo's `.claude/settings.json`.
- Organizations with server-managed settings that restrict hooks to managed sources.

The banned list and config are part of the commit, so changes made with `add`, `remove`, `enable`, or `disable` in a cloud session apply to that session immediately and apply to other sessions after they are committed and pushed.

## Banned list

`banned.txt` has an entry on each line in the form `pattern|message`. The pattern is a JavaScript regular expression, matched case-insensitively at term boundaries. Prefix a pattern with `!` to match case-sensitively. The message is shown to Claude when the pattern matches. A line without a message uses `defaultMessage` from the config. The first `|` separates the pattern from the message, so a pattern cannot contain `|`. Use separate lines for alternatives.

```
synergy|describe what the code does.
!AI|write "the model".
deep[\s-]dive|describe the work.
^[a-z]+\s[a-z]+\s[a-z]+:|use complete statements.
```

Edit the file directly, or use the CLI:

```sh
./hooks/slopstop.ts add 'leverage' 'write "use".'
./hooks/slopstop.ts remove leverage
./hooks/slopstop.ts list
```

## Config

`slopstop.json` is in the same directory as the banned list. Set `SLOPSTOP_CONFIG` to use a different path.

| Key | Meaning |
| --- | --- |
| `list` | Path to the banned list, relative to the config file. |
| `defaultMessage` | Message for entries without a message. |
| `footer` | Line appended to all block messages. |
| `exemptPaths` | Files that are not checked on write, relative to the config file. The banned list and config are excluded by default so they can be edited. |
| `events` | `Stop` and `SubagentStop` toggles for checking final responses. |
| `tools` | Which tool calls are checked, and which fields of their input. |

Each key in `tools` is a regular expression matched with the full tool name. The first matching key applies. A tool with no matching key is not checked. The value has the following forms:

- `true` checks all strings in the tool input.
- `false` disables checking.
- An array of field paths checks only those fields. `edits[].new_string` checks `new_string` in each element of `edits`.
- An object `{ "when": "<regex>", "fields": [...] }` checks the fields only when the input matches `when`. The default `Bash` entry uses this to check commit messages, `gh` PR and issue text, and heredocs while ignoring other commands.

`enable` and `disable` change the config from the CLI:

```sh
./hooks/slopstop.ts disable Stop
./hooks/slopstop.ts enable SubagentStop
./hooks/slopstop.ts disable 'mcp__.*'
./hooks/slopstop.ts enable Agent
```

## Checking files

`check` scans files or stdin and exits 1 on a match, for use in CI or git hooks.

```sh
./hooks/slopstop.ts check README.md docs/*.md
git log -1 --format=%B | ./hooks/slopstop.ts check
```

## Tests

```sh
node --experimental-strip-types --test hooks/slopstop.test.ts
```

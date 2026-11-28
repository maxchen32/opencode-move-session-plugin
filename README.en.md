# opencode-move-session-plugin

[中文说明](README.md)

An [opencode](https://opencode.ai) plugin that adds a `/move-session` slash command for moving the current chat session to another project directory. Everything runs directly inside the plugin process — the LLM is never involved. Works on Windows, Linux, and macOS.

This branch is the v2 implementation and requires opencode v2.0.0 or newer; for opencode v1.x use the `v1` branch.

## Usage

```text
/move-session <target | project name>
```

`<target | project name>` can be written as:

- An absolute path: `E:\repo\subdir` or `/Users/me/code/repo`
- A home-relative path: `~/Projects/foo`
- A relative path: `../sibling`
- The name of a known project — just its directory name, case-insensitive, e.g. `myrepo`

The path or project name may also be wrapped in quotes; surrounding quotes are stripped.

A known project name is first treated as a path relative to the current directory, and used if that directory exists; otherwise it is matched case-insensitively against the basename of every `worktree` in the opencode `project` table, read-only. When several projects share the name, the current project wins; if it is not among them the command fails and lists every candidate so you can use a full path. If the database cannot be read (custom backend, permissions, ...), name resolution degrades to ordinary path handling instead of failing.

The fixed phrases `here`, `home`, `projects` and friends were removed in v2; only paths and project names remain.

## The problem it solves

opencode binds every session to a project (recorded in the `project_id`, `directory`, and `path` columns). Once a session exists there is no built-in way to relocate it — the session list at the target directory never shows it, because those columns still point at the old location.

This plugin registers a server-side command through `command.transform` that does the whole move:

1. Resolve the target path (plain code, deterministic, no model needed).
2. Call opencode's native `session.move`, so opencode itself updates the database and relocates the root session and its child sessions.

The plugin never writes the database directly and never edits the conversation history. The command returns as soon as it is done in the server-side plugin process: no user message is ever recorded and the LLM is never called.

So no `/move-session` trace remains in the conversation history, and no subagent sessions are created that would need cleaning up afterwards. v2 shows no toast — the session switching to the new directory is the feedback.

## Files

| File | Purpose |
|---|---|
| `plugins/move-session.js` | All of the logic: path resolution, the read-only lookup for bare project names, and the call to native `session.move` |

v1 also needed a `commands/move-session.md` stub to register `/move-session`; v2 does not, and keeping it could shadow the command the plugin registers.

## Install

### Using the install script

On Windows:

```powershell
.\install.ps1
```

On Linux and macOS:

```sh
./install.sh            # set OPENCODE_CONFIG_DIR to use a different config directory
```

The script simply copies the file above into opencode's config directory. That directory is located the same way opencode locates it: `OPENCODE_CONFIG_DIR` → `XDG_CONFIG_HOME/opencode` → `~/.config/opencode` (`%USERPROFILE%\.config\opencode` on Windows). Note that `OPENCODE_CONFIG_DIR` replaces the default rather than adding to it: if it is set, the plugin must be installed there, because opencode will not scan `~/.config/opencode`. If files left behind by older versions are detected (the v1 branch, the earlier bash / PowerShell tools, or a command file with the same name), it prints a warning. Once you've confirmed the old version can go, re-run the script with `-RemoveLegacy` or `--remove-legacy`, or delete the old files yourself. Restart opencode afterwards.

### Manual install

Manual installation is just copying the plugin from this repository into opencode's config directory:

- `plugins/move-session.js` → `~/.config/opencode/plugins/` (`%USERPROFILE%\.config\opencode\plugins\` on Windows)

If `OPENCODE_CONFIG_DIR` or `XDG_CONFIG_HOME` is set, replace `~/.config/opencode` above with the corresponding config directory.

If you previously installed the older versions (`commands/move-session.md`, `session-env.js`, `move-session-auto-undo.js`, or their command files), remove those too, otherwise the duplicate `/move-session` commands will conflict.

## Implementation notes

- The session ID comes straight from the command arguments — no environment-variable injection needed. Bare project names use a read-only `bun:sqlite` connection; the move itself is handed to native `session.move`, which owns the read-write connection and every database update.
- `session.path` follows the official formula, and global sessions on Windows are stored without the drive letter, e.g. `test/testfolder2` — opencode now maintains this itself and the plugin no longer takes part.
- Rewriting MSYS-style drive prefixes like `/c/Users` only happens on Windows; POSIX paths are left untouched.
- v2 has no `--debug`: the native service performs the move and the reason for a failure is returned as the command error, with no extra logging.

## Relationship to previous implementations

The idea comes from [opencode-move-session](https://github.com/moha-abdi/opencode-move-session.git) (the original bash version) and its PowerShell fork: the move rules and path semantics are identical, but "prompt-driven LLM running a script" has been replaced by direct execution inside the plugin, so there is no dependency on sqlite3 or PowerShell, and no subagent sessions or pending-cleanup files to worry about. The reasons for dropping the LLM call: it can cost money; sometimes there is no usable model at hand; the LLM may not follow exactly what the skill says or may misunderstand it, causing all sorts of problems; without LLM randomness the behavior is deterministic and much easier to debug; and execution is faster. The trade-off, of course, is losing the LLM's ability to "intelligently" locate the target path.

v1 is the implementation that wrote the database directly from the plugin, kept on the `v1` branch; v2 calls opencode's native `session.move`, so cross-project moves no longer downgrade to `global`.

## Caveats

- Bare project names depend on the `project` table. If opencode changes the session/project schema or filtering rules, this needs updating accordingly.
- Requires opencode's v2 server plugin API and `ctx.session.move` (available since v2.0.0).
- In remote or server mode the plugin runs on the opencode server, so install it on that machine and make sure it can read the same database.
- A failed command surfaces server-side as a failed `session.command` request — that's expected.
- Target paths are not symlink-resolved; if your project paths contain symlinks, project-name matching may be affected.

## Uninstall

Delete this file and restart opencode:

```text
~/.config/opencode/plugins/move-session.js
```

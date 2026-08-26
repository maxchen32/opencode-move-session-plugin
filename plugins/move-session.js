/**
 * opencode-move-session-plugin
 *
 * Moves the current opencode session to another directory by rewriting the
 * `session` rows (and registering the target git project when applicable)
 * directly in opencode.db — entirely server-side, inside this plugin process.
 *
 * The model is never invoked. On `/move-session <target>`:
 *   1. the move runs in the `command.execute.before` hook,
 *   2. the result is shown as a TUI toast,
 *   3. on success a synthetic noReply system-reminder records the directory
 *      change in history (same pattern as the native session move),
 *   4. the hook throws to abort the command pipeline before any user message
 *      is created or any LLM call happens.
 *
 * Replaces the whole opencode-move-session-ps stack:
 *   - commands/move-session.ps1      → ported to JS below (bun:sqlite + Bun.spawn)
 *   - plugins/session-env.js         → not needed; sessionID comes from the hook input
 *   - plugins/move-session-auto-undo.js → not needed; no subagent session is created
 */

import fs from "node:fs"
import path from "node:path"
import os from "node:os"
import { createHash } from "node:crypto"

// NOTE: only MoveSessionPlugin may be exported — opencode's legacy plugin
// loader iterates every module export and throws on any non-function export.


const VERSION = "2026-08-26-002"

// ── path helpers ─────────────────────────────────────────────────────────

const IS_WIN = process.platform === "win32"

function normalizePath(p) {
  if (!p) return p
  // MSYS-style drive prefixes ("/c/Users") only occur in Windows git output.
  // On POSIX this rewrite would corrupt legitimate paths like "/e/data".
  if (IS_WIN) p = p.replace(/^\/([a-zA-Z])\//, "$1:/")
  return p.replace(/\\/g, "/")
}

function resolveFull(base, p) {
  return normalizePath(path.resolve(base ?? os.homedir(), p))
}

function isDirectory(p) {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

function sessionRelPath(worktree, cwd) {
  const nwt = normalizePath(worktree)
  const ncwd = normalizePath(cwd)

  if (nwt === "/") {
    const m = ncwd.match(/^[a-zA-Z]:\/(.+)$/)
    if (m) return m[1]
    return ncwd.replace(/^\/+/, "")
  }
  if (ncwd === nwt) return ""
  if (ncwd.startsWith(nwt + "/")) return ncwd.slice(nwt.length + 1)
  return ncwd
}

function sha1(text) {
  return createHash("sha1").update(text, "utf8").digest("hex")
}

// Port of Get-Normalized-Remote. The scp-like pattern is skipped for plain
// Windows drive paths ("E:\repo") which would otherwise parse as host "E".
function normalizedRemote(url) {
  if (!url) return null
  const value = url.trim()
  if (!value || /^[a-zA-Z]:/.test(value)) return null

  let host, name
  const scp = value.match(/^(?:[^@/:]+@)?([^/:]+):(.+)$/)
  if (scp && !value.includes("://")) {
    host = scp[1].toLowerCase()
    name = scp[2]
  } else {
    try {
      const uri = new URL(value)
      if (uri.protocol === "file:") return null
      host = uri.hostname.toLowerCase()
      name = decodeURIComponent(uri.pathname)
    } catch {
      return null
    }
  }

  const pathname = name.replace(/^\/+/, "").replace(/\.git\/?$/, "").replace(/\/+$/, "")
  if (!host || !pathname) return null
  return `${host}/${pathname}`
}

function dbFilePath() {
  const la = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "opencode", "opencode.db") : null
  if (la && fs.existsSync(la)) return la
  return path.join(os.homedir(), ".local", "share", "opencode", "opencode.db")
}

// Set when spawning git fails (not installed / not in PATH). The move still
// proceeds by treating the target as a non-git directory — same degradation
// as the bash original (`|| true`) and the ps fork (`2>nul`).
let gitSpawnError = null

async function git(args, cwd) {
  let proc
  try {
    proc = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "ignore" })
  } catch (err) {
    gitSpawnError = err?.message ?? String(err)
    return null
  }
  const text = await new Response(proc.stdout).text()
  await proc.exited
  return proc.exitCode === 0 ? text.trim() : null
}

// ── target resolution (port of steps 1-6 in move-session.ps1) ────────────

function resolveTarget(raw, directory, db) {
  // 1) absolute / ~ paths
  if (/^[a-zA-Z]:[\\/]/.test(raw) || raw.startsWith("\\\\") || raw.startsWith("~")) {
    const candidate = resolveFull(os.homedir(), raw.replace(/^~(?=[\\/]|$)/, os.homedir()))
    if (isDirectory(candidate)) return candidate
    return { error: `not a directory: ${candidate}` }
  }

  // 2) relative to the current opencode directory
  if (directory) {
    const candidate = resolveFull(directory, raw)
    if (isDirectory(candidate)) return candidate
  }

  // 3) single word — match a known project worktree basename
  if (!/[\\/]/.test(raw)) {
    const rows = db.query("SELECT id, worktree FROM project WHERE id != 'global'").all()
    for (const row of rows) {
      const wt = normalizePath(row.worktree)
      if (path.basename(wt).toLowerCase() === raw.toLowerCase()) return wt
    }
  }

  // 4) natural-language phrases
  const phrase = raw.toLowerCase()
  if (["here", "current dir", "this folder", "current directory"].includes(phrase) && directory) {
    return normalizePath(directory)
  }
  if (["home", "my home"].includes(phrase)) {
    return normalizePath(os.homedir())
  }
  if (/projects|code|src|dev/.test(phrase)) {
    for (const c of ["Projects", "projects", "code", "src", "dev"]) {
      const candidate = normalizePath(path.join(os.homedir(), c))
      if (isDirectory(candidate)) return candidate
    }
  }

  // 5/6) last resort — resolve against directory, then as-is
  if (directory) {
    const candidate = resolveFull(directory, raw)
    if (isDirectory(candidate)) return candidate
  }
  try {
    const candidate = normalizePath(path.resolve(raw))
    if (isDirectory(candidate)) return candidate
  } catch {}

  return { error: `cannot resolve '${raw}' to a directory` }
}

// ── main move logic ──────────────────────────────────────────────────────

async function runMove(input, directory) {
  const debugLines = []
  const dbg = (text) => debugLines.push(`DEBUG: ${text}`)
  gitSpawnError = null

  // Lazy import: keeps this module loadable outside Bun (tests), and the DB is
  // only opened when a move actually runs.
  const { Database } = await import("bun:sqlite")

  let raw = (input.arguments ?? "").trim()
  let debugEnabled = false
  const dm = raw.match(/^(--debug|-d)(?:\s+(.+))?$/s)
  if (dm) {
    debugEnabled = true
    raw = (dm[2] ?? "").trim()
  }
  if (!raw) return { kind: "error", lines: ["ERR: usage /move-session [--debug] <dir>"], debugLines, debugEnabled }
  dbg(`script version ${VERSION}`)

  const db = new Database(dbFilePath())
  db.exec("PRAGMA busy_timeout = 5000")
  let warning = null
  try {
    // Resolve target
    const resolved = resolveTarget(raw, directory, db)
    if (typeof resolved !== "string")
      return { kind: "error", lines: [`ERR: ${resolved.error}`], debugLines, debugEnabled }
    const target = resolved

    // Find root session (user's session, not subagent)
    const parentRow = db.query("SELECT parent_id FROM session WHERE id = ?").get(input.sessionID)
    const rootSession = parentRow?.parent_id || input.sessionID

    const row = db.query("SELECT directory, project_id FROM session WHERE id = ?").get(rootSession)
    if (!row?.directory)
      return { kind: "error", lines: [`ERR: root session ${rootSession} not in DB`], debugLines, debugEnabled }

    const oldDir = normalizePath(row.directory)
    const oldProject = row.project_id
    if (oldDir === target)
      return { kind: "noop", target, lines: [`noop: already at ${target}`], debugLines, debugEnabled, warning }

    const now = Date.now()

    // Determine project_id for the target (opencode precedence:
    // existing project by worktree > origin remote hash > .git/opencode cache > root commit)
    const gitTop = normalizePath((await git(["rev-parse", "--show-toplevel"], target)) ?? "")

    if (gitSpawnError) {
      warning = `git not available (${gitSpawnError}); treating target as non-git`
      dbg(warning)
    }

    let newPid = "global"
    let projWorktree = target
    let targetGitPid = null

    if (gitTop) {
      const projects = db.query("SELECT id, worktree FROM project WHERE id != 'global'").all()
      targetGitPid = projects.find((p) => normalizePath(p.worktree) === gitTop)?.id ?? null
    }

    let downgradedToGlobal = false
    if (gitTop && !targetGitPid) {
      const remote = await git(["remote", "get-url", "origin"], target)

      let commonDir = await git(["rev-parse", "--git-common-dir"], target)
      if (commonDir) {
        commonDir = path.isAbsolute(commonDir) ? commonDir : path.join(gitTop, commonDir)
        commonDir = normalizePath(path.resolve(commonDir))
      }

      let cachedId = null
      if (commonDir) {
        try {
          cachedId = fs.readFileSync(path.join(commonDir, "opencode"), "utf8").trim() || null
        } catch {}
      }

      const rootCommit = (await git(["rev-list", "--max-parents=0", "HEAD"], target))?.split("\n")[0].trim() || null

      const remoteKey = normalizedRemote(remote)
      if (remoteKey) targetGitPid = sha1(`git-remote:${remoteKey}`)
      else if (cachedId) targetGitPid = cachedId
      else if (rootCommit) targetGitPid = rootCommit
    }

    if (targetGitPid && targetGitPid !== "global") {
      if (oldProject !== "global" && oldProject !== targetGitPid) {
        downgradedToGlobal = true
      } else {
        const exists = db.query("SELECT COUNT(*) AS c FROM project WHERE id = ?").get(targetGitPid).c
        if (!exists) {
          db.query(
            "INSERT INTO project (id, worktree, vcs, time_created, time_updated, sandboxes) VALUES (?, ?, 'git', ?, ?, '[]')",
          ).run(targetGitPid, gitTop, now, now)
        }
        newPid = targetGitPid
        projWorktree = gitTop
      }
    }

    if (newPid !== "global" && !db.query("SELECT COUNT(*) AS c FROM project WHERE id = ?").get(newPid).c) {
      return {
        kind: "error",
        lines: [`ERR: project '${newPid}' not found in project table — aborting`],
        debugLines,
        debugEnabled,
      }
    }

    // Compute session.path to match opencode's session filtering rules.
    if (newPid === "global") projWorktree = "/"
    const relPath = sessionRelPath(projWorktree, target)

    dbg(
      `ROOT_SESSION=${rootSession} TARGET=${target} NEW_PID=${newPid} PROJ_WORKTREE=${projWorktree} ` +
        `REL_PATH=${relPath} OLD_DIR=${oldDir} OLD_PROJECT=${oldProject} DOWNGRADED_TO_GLOBAL=${downgradedToGlobal}`,
    )

    // Update the root session and all descendants in one transaction.
    // workspace_id is cleared like the original bash implementation: a stale
    // workspace binding must not survive a directory move.
    const ids = db
      .query(
        `WITH RECURSIVE descendants(id) AS (
           SELECT id FROM session WHERE id = ?
           UNION ALL SELECT s.id FROM session s INNER JOIN descendants d ON s.parent_id = d.id
         ) SELECT id FROM descendants`,
      )
      .all(rootSession)
      .map((r) => r.id)

    if (ids.length === 0) return { kind: "error", lines: ["ERR: no sessions found to update"], debugLines, debugEnabled }

    const update = db.query(
      "UPDATE session SET project_id = ?, directory = ?, path = ?, workspace_id = NULL, time_updated = ? WHERE id = ?",
    )
    db.transaction(() => {
      for (const sid of ids) update.run(newPid, target, relPath, now, sid)
    })()
    const suffix = downgradedToGlobal ? `; downgraded to global)` : ")"
    return {
      kind: "moved",
      target,
      rootSession,
      lines: [`moved: ${oldDir} -> ${target} (${ids.length} session(s); project ${oldProject} -> ${newPid}${suffix}`],
      debugLines,
      debugEnabled,
      warning,
    }
  } catch (err) {
    return { kind: "error", lines: [`ERR: ${err?.message ?? err}`], debugLines, debugEnabled }
  } finally {
    db.close()
  }
}

// ── plugin export ────────────────────────────────────────────────────────

async function showToast(client, variant, title, message) {
  // Best-effort: with no TUI attached (headless, IDE, `opencode run`) this
  // endpoint is a no-op or fails — the move result must not depend on it.
  try {
    await client.tui.showToast({ body: { variant, title, message } })
  } catch {}
}

export const MoveSessionPlugin = async ({ client, directory }) => {
  return {
    "command.execute.before": async (input, output) => {
      if (input.command !== "move-session") return

      const result = await runMove(input, directory)

      // --debug diagnostics go to the log, never into a model prompt.
      for (const line of (result.debugEnabled ? result.debugLines : [])) {
        await client.app
          .log({ body: { service: "move-session", level: "info", message: line } })
          .catch(() => {})
      }

      // Degrade-not-fail conditions (e.g. git missing from PATH) are logged so
      // "why is this global now" is answerable from the logs.
      if (result.warning) {
        await client.app
          .log({ body: { service: "move-session", level: "warn", message: result.warning } })
          .catch(() => {})
      }

      if (result.kind === "error") {
        const message = result.lines[0].replace(/^ERR: /, "")
        await showToast(client, "error", "Move failed", message)
        throw new Error(`move-session aborted: ${message}`)
      }

      if (result.kind === "noop") {
        await showToast(client, "info", "Move skipped", `Already at ${result.target}`)
        throw new Error("move-session noop")
      }

      await showToast(
        client,
        "success",
        "Session moved",
        `${result.target} (${result.lines[0].match(/\((\d+) session/)?.[1] ?? "?"} sessions)`,
      )

      // Record the directory change in history without an LLM reply (same
      // pattern as the native session move), so the next real turn knows the
      // working directory changed.
      try {
        await client.session.promptAsync({
          path: { id: result.rootSession },
          query: { directory: result.target },
          body: {
            noReply: true,
            parts: [
              {
                type: "text",
                synthetic: true,
                text:
                  `<system-reminder>The user has moved this session to "${result.target}". ` +
                  `This is still the same conversation but files now resolve from the new ` +
                  `working directory; take this into account when working with any files from now on.</system-reminder>`,
              },
            ],
          },
        })
      } catch {}

      // Abort the command pipeline before prompt() creates any message or
      // invokes the LLM. Throwing here surfaces as a failed session.command
      // request; the toast above already told the user what happened.
      throw new Error(`move-session ${result.kind}`)
    },
  }
}

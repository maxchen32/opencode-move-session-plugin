/**
 * /move-session <directory | project name>
 *
 * Moves the current session (and its child sessions) to another directory
 * through the native session.move API. The command runs server-side in the
 * plugin process: no user message is created and no model is called.
 *
 * A bare project name (for example `meme_cleaner`) is resolved against the
 * `project` table with a short-lived read-only SQLite connection. The move
 * itself is still performed by the native session.move service, which owns
 * the read-write connection and all database updates.
 *
 * v2 plugin format: the loader requires `export default { id, setup }`.
 */

import fs from "node:fs"
import os from "node:os"
import path from "node:path"

function normalizePath(value) {
  if (!value) return value
  // MSYS-style drive prefixes ("/c/Users") only occur in Windows git output.
  if (process.platform === "win32") value = value.replace(/^\/([a-zA-Z])\//, "$1:/")
  return value.replace(/\\/g, "/").replace(/\/+$/, "")
}

function databasePath() {
  const directory = process.env.XDG_DATA_HOME
    ? path.join(process.env.XDG_DATA_HOME, "opencode")
    : path.join(os.homedir(), ".local", "share", "opencode")
  if (process.env.OPENCODE_DB) return path.resolve(directory, process.env.OPENCODE_DB)
  const preferred = path.join(directory, "opencode.db")
  if (fs.existsSync(preferred)) return preferred
  // Channel builds use opencode-<channel>.db instead of opencode.db.
  try {
    const files = fs.readdirSync(directory).filter((file) => /^opencode.*\.db$/.test(file))
    if (files.length > 0) {
      files.sort(
        (a, b) => fs.statSync(path.join(directory, b)).mtimeMs - fs.statSync(path.join(directory, a)).mtimeMs,
      )
      return path.join(directory, files[0])
    }
  } catch {}
  return preferred
}

async function projectRows() {
  const { Database } = await import("bun:sqlite")
  const db = new Database(databasePath(), { readonly: true })
  try {
    return db.query("SELECT id, worktree FROM project WHERE id != 'global'").all()
  } finally {
    db.close()
  }
}

async function resolveBareName(raw, currentProjectID) {
  let rows
  try {
    rows = await projectRows()
  } catch {
    // No readable SQLite file (custom backend, permissions, ...): fall back to
    // treating the argument as a path.
    return undefined
  }
  const wanted = raw.toLowerCase()
  const matches = rows.filter((row) => path.basename(normalizePath(row.worktree)).toLowerCase() === wanted)
  if (matches.length === 0) return undefined
  const current = matches.find((row) => row.id === currentProjectID)
  if (current) return current.worktree
  if (matches.length === 1) return matches[0].worktree
  throw new Error(
    `Project name "${raw}" matches multiple directories:\n` +
      matches.map((row) => `  ${row.worktree}`).join("\n") +
      "\nUse the full path instead.",
  )
}

export default {
  id: "move-session",
  async setup(ctx) {
    await ctx.command.transform((editor) => {
      editor.add({
        name: "move-session",
        description: "Move the current session to a directory or project name (no model call)",
        execute: async (input) => {
          const raw = input.prompt.text.trim().replace(/^["']|["']$/g, "")
          if (!raw) throw new Error("Usage: /move-session <directory | project name>")

          let directory = raw
          const looksLikePath = /[\\/]/.test(raw) || raw.startsWith("~") || /^[A-Za-z]:/.test(raw)

          if (!looksLikePath) {
            // Match the old plugin's precedence: an existing relative directory
            // wins over a project-name match.
            const relative = path.resolve(ctx.location.directory, raw)
            if (fs.existsSync(relative) && fs.statSync(relative).isDirectory()) {
              directory = relative
            } else {
              const matched = await resolveBareName(raw, ctx.location.project.id)
              if (matched) directory = matched
            }
          }

          try {
            await ctx.session.move({ sessionID: input.sessionID, directory })
          } catch (error) {
            const tag = error?._tag
            const detail =
              tag === "Session.DestinationNotFoundError"
                ? `Directory does not exist: ${directory}`
                : tag === "Session.DestinationNotDirectoryError"
                  ? `Not a directory: ${directory}`
                  : tag === "Session.DestinationUnavailableError"
                    ? `Directory unavailable: ${directory}`
                    : (error?.message ?? String(error))
            throw new Error(`Move failed: ${detail}`)
          }
        },
      })
    })
  },
}

/*
 * Adapted from "sourceFiles" of @adonisjs/lucid
 * (c) Harminder Virk <virk@adonisjs.com>, MIT license
 */

import { extname, join } from 'node:path'
import { isScriptFile } from '@poppinss/utils'
import { fsReadAll } from '@poppinss/utils/fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { FileNode } from '../types/migration.ts'

/**
 * Lists the scripts of a folder, sorted by name. A missing folder is empty
 */
export async function sourceFiles(
  root: URL,
  directory: string,
  naturalSort: boolean = false
): Promise<FileNode[]> {
  const absoluteDirectory = fileURLToPath(new URL(directory, root))
  const files = await fsReadAll(absoluteDirectory, {
    filter: isScriptFile,
    ignoreMissingRoot: true,
  })

  if (naturalSort) {
    files.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
  } else {
    files.sort()
  }

  return files.map((file) => {
    const name = join(directory, file.slice(0, -extname(file).length)).replaceAll('\\', '/')
    const absPath = join(absoluteDirectory, file)

    return {
      name,
      absPath,
      async getSource() {
        const exports = await import(pathToFileURL(absPath).href)
        if (!exports.default) {
          throw new Error(`Missing default export from "${name}" file`)
        }
        return exports.default
      },
    }
  })
}

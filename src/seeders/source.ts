/*
 * Adapted from the seeders source of @adonisjs/lucid
 * (c) Harminder Virk <virk@adonisjs.com>, MIT license
 */

import type { ApplicationService } from '@adonisjs/core/types'

import { sourceFiles } from '../migration/files.ts'
import type { ConnectionConfig } from '../types/database.ts'
import type { FileNode, SeederConfig } from '../types/migration.ts'

export const DEFAULT_SEEDERS_PATH = 'database/mongo_seeders'

/**
 * Seeders named "index" or "main", or stored in a folder with one of these names
 */
function isMainSeeder(relativeName: string): boolean {
  return (
    /(^|\/)(index|main)\//.test(relativeName) || /(^|\/)(index|main)(_seeder)?$/.test(relativeName)
  )
}

/**
 * Reads the seeder files of a connection
 */
export class SeedersSource {
  constructor(
    private readonly config: ConnectionConfig,
    private readonly app: ApplicationService
  ) {}

  /**
   * Returns the main seeders first, then the other ones
   */
  async getSeeders(): Promise<FileNode[]> {
    const { paths, naturalSort } =
      (this.config as ConnectionConfig & { seeders?: SeederConfig }).seeders ?? {}
    const directories = paths?.length ? paths : [`./${DEFAULT_SEEDERS_PATH}`]

    const results = await Promise.all(
      directories.map(async (directory) => {
        const root = directory.replace(/^\.\//, '').replace(/\/$/, '')
        const files = await sourceFiles(this.app.appRoot, directory, naturalSort)

        return files.map((file) => ({
          file,
          isMain: isMainSeeder(file.name.slice(root.length + 1)),
        }))
      })
    )

    const seeders = results.flat()
    return [
      ...seeders.filter(({ isMain }) => isMain),
      ...seeders.filter(({ isMain }) => !isMain),
    ].map(({ file }) => file)
  }
}

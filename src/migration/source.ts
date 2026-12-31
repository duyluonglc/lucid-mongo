/*
 * Adapted from the migration source of @adonisjs/lucid
 * (c) Harminder Virk <virk@adonisjs.com>, MIT license
 */

import type { ApplicationService } from '@adonisjs/core/types'

import { sourceFiles } from './files.ts'
import type { ConnectionConfig } from '../types/database.ts'
import type { FileNode, MigratorConfig } from '../types/migration.ts'

export const DEFAULT_MIGRATIONS_PATH = 'database/mongo_migrations'

/**
 * Reads the "migrations" property of a connection
 */
export function migratorConfig(config: ConnectionConfig): MigratorConfig {
  return (config as ConnectionConfig & { migrations?: MigratorConfig }).migrations ?? {}
}

/**
 * Reads the migration files of a connection
 */
export class MigrationSource {
  constructor(
    private readonly config: ConnectionConfig,
    private readonly app: ApplicationService
  ) {}

  getMigrationsPaths(): string[] {
    const { paths } = migratorConfig(this.config)
    return paths?.length ? paths : [`./${DEFAULT_MIGRATIONS_PATH}`]
  }

  async getMigrations(): Promise<FileNode[]> {
    const { naturalSort } = migratorConfig(this.config)
    const directories = await Promise.all(
      this.getMigrationsPaths().map((directory) =>
        sourceFiles(this.app.appRoot, directory, naturalSort)
      )
    )
    return directories.flat()
  }
}

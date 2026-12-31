/*
 * Adapted from the "make:migration" command of @adonisjs/lucid
 * (c) Harminder Virk <virk@adonisjs.com>, MIT license
 */

import { args, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import stringHelpers from '@adonisjs/core/helpers/string'

import { MongoCommand } from './_base.ts'
import { stubsRoot } from '../stubs/main.ts'
import { MigrationSource } from '../src/migration/source.ts'

const CREATE_PATTERNS = [/^create_(\w+)_collection$/, /^create_(\w+)$/]
const ALTER_PATTERNS = [
  /.+_(?:to|from|in)_(\w+)_collection$/,
  /.+_(?:to|from|in)_(\w+)$/,
  /^alter_(\w+)_collection$/,
  /^alter_(\w+)$/,
]

/**
 * Reads the collection and the action from a name like "add_email_to_users"
 */
function parseIntent(name: string) {
  for (const [patterns, alter] of [
    [CREATE_PATTERNS, false],
    [ALTER_PATTERNS, true],
  ] as const) {
    for (const pattern of patterns) {
      const match = pattern.exec(name)
      if (match) {
        return { collection: match[1], alter }
      }
    }
  }
}

export default class MakeMongoMigration extends MongoCommand {
  static commandName = 'make:mongo-migration'
  static description = 'Make a new MongoDB migration file'
  static options: CommandOptions = { startApp: true, allowUnknownFlags: true }

  @args.string({ description: 'Name of the migration, or of the collection' })
  declare name: string

  @flags.string({ description: 'Database connection of the migration', alias: 'c' })
  declare connection: string

  @flags.string({ description: 'Migrations folder, when there are many of them' })
  declare folder: string

  @flags.boolean({ description: 'Create a new collection (default)' })
  declare create: boolean

  @flags.boolean({ description: 'Alter an existing collection' })
  declare alter: boolean

  @flags.string({ description: 'Use the contents of the given file as the generated output' })
  declare contentsFrom: string

  @flags.boolean({ description: 'Forcefully overwrite existing files', alias: 'f' })
  declare force: boolean

  async #getFolder(directories: string[]): Promise<string> {
    if (this.folder) {
      return this.folder
    }
    if (directories.length === 1) {
      return directories[0]
    }
    return this.prompt.choice('Select the migrations folder', directories)
  }

  async run() {
    const db = await this.database()
    if (!db) {
      return
    }
    if (this.alter && this.create) {
      this.logger.warning('--alter and --create cannot be used together. Ignoring --create')
    }

    const intent = parseIntent(stringHelpers.snakeCase(this.name))
    const alter = this.alter || (!this.create && !!intent?.alter)
    const entity = this.app.generators.createEntity(intent?.collection ?? this.name)

    const { config } = db.connection(this.connection)
    const folder = await this.#getFolder(new MigrationSource(config, this.app).getMigrationsPaths())

    const action = alter ? 'alter' : 'create'
    const collectionName = this.app.generators.tableName(entity.name)

    const codemods = await this.createCodemods()
    codemods.overwriteExisting = this.force === true
    await codemods.makeUsingStub(
      stubsRoot,
      `make/migration/${action}.stub`,
      {
        entity,
        flags: this.parsed.flags,
        migration: {
          collectionName,
          folder,
          fileName: `${Date.now()}_${action}_${collectionName}_collection.ts`,
        },
      },
      { contentsFromFile: this.contentsFrom }
    )
  }
}

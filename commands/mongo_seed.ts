/*
 * Adapted from the "db:seed" command of @adonisjs/lucid
 * (c) Harminder Virk <virk@adonisjs.com>, MIT license
 */

import { flags } from '@adonisjs/core/ace'

import { MongoCommand } from './_base.ts'
import { SeedersRunner } from '../src/seeders/runner.ts'
import type { FileNode, SeederFileNode } from '../src/types/migration.ts'

export default class MongoSeed extends MongoCommand {
  static commandName = 'mongo:seed'
  static description = 'Execute the MongoDB seeders'

  @flags.string({ description: 'Define a custom database connection', alias: 'c' })
  declare connection: string

  @flags.boolean({ description: 'Choose the seeders to run', alias: 'i' })
  declare interactive: boolean

  @flags.array({ description: 'Names of the seeder files to run', alias: 'f' })
  declare files: string[]

  async run() {
    const db = await this.database()
    if (!db) {
      return
    }

    if (this.files?.length && this.interactive) {
      this.logger.warning(
        'Cannot use "--interactive" and "--files" together. Ignoring "--interactive"'
      )
    }

    const runner = new SeedersRunner(db, this.app, this.connection)
    const seeders = await runner.getList()

    for (const name of await this.#select(seeders)) {
      const file = seeders.find((seeder) => seeder.name === name)
      if (!file) {
        this.logger.error(`Invalid file "${name}". Pass the path from the application root`)
        this.exitCode = 1
        return
      }
      this.#print(await runner.run(file))
    }
  }

  async #select(seeders: FileNode[]): Promise<string[]> {
    if (this.files?.length) {
      return this.files.map((file) => file.replace(/\.(ts|js|mjs|mts)$/, '').replace(/^\.\//, ''))
    }

    const names = seeders.map(({ name }) => name)
    if (this.interactive && names.length) {
      return this.prompt.multiple('Select files to run', names)
    }
    return names
  }

  #print({ status, error, file }: SeederFileNode) {
    this.logger.log(`${status} ${file.name}`)

    if (status === 'ignored') {
      this.logger.log(`  Disabled in "${this.app.nodeEnvironment}" environment`)
    }
    if (status === 'failed') {
      this.logger.error(error.message)
      this.exitCode = 1
    }
  }
}

/*
 * Adapted from the "make:model" command of @adonisjs/lucid
 * (c) Harminder Virk <virk@adonisjs.com>, MIT license
 */

import { args, BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'

import { stubsRoot } from '../stubs/main.ts'

export default class MakeMongoModel extends BaseCommand {
  static commandName = 'make:mongo-model'
  static description = 'Make a new MongoDB model'
  static options: CommandOptions = { allowUnknownFlags: true }

  @args.string({ description: 'Name of the model class' })
  declare name: string

  @flags.boolean({ description: 'Generate the migration for the model', alias: 'm' })
  declare migration: boolean

  @flags.boolean({ description: 'Generate a factory for the model', alias: 'f' })
  declare factory: boolean

  @flags.string({ description: 'Use the contents of the given file as the generated output' })
  declare contentsFrom: string

  @flags.boolean({ description: 'Forcefully overwrite existing files' })
  declare force: boolean

  async #make(command: string) {
    if (this.exitCode) {
      return
    }

    const result = await this.kernel.exec(command, [this.name, ...(this.force ? ['--force'] : [])])
    this.exitCode = result.exitCode
    this.error = result.error
  }

  async run() {
    const codemods = await this.createCodemods()
    codemods.overwriteExisting = this.force === true
    await codemods.makeUsingStub(
      stubsRoot,
      'make/model/main.stub',
      { flags: this.parsed.flags, entity: this.app.generators.createEntity(this.name) },
      { contentsFromFile: this.contentsFrom }
    )

    if (this.migration) {
      await this.#make('make:mongo-migration')
    }
    if (this.factory) {
      await this.#make('make:mongo-factory')
    }
  }
}

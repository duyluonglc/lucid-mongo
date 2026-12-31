import { args, BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'

import { stubsRoot } from '../stubs/main.ts'

export default class MakeMongoSeeder extends BaseCommand {
  static commandName = 'make:mongo-seeder'
  static description = 'Make a new MongoDB seeder'
  static options: CommandOptions = { allowUnknownFlags: true }

  @args.string({ description: 'Name of the seeder class' })
  declare name: string

  @flags.string({ description: 'Use the contents of the given file as the generated output' })
  declare contentsFrom: string

  @flags.boolean({ description: 'Forcefully overwrite existing files', alias: 'f' })
  declare force: boolean

  async run() {
    const codemods = await this.createCodemods()
    codemods.overwriteExisting = this.force === true
    await codemods.makeUsingStub(
      stubsRoot,
      'make/seeder/main.stub',
      { flags: this.parsed.flags, entity: this.app.generators.createEntity(this.name) },
      { contentsFromFile: this.contentsFrom }
    )
  }
}

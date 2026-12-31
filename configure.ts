import string from '@poppinss/utils/string'
import type Configure from '@adonisjs/core/commands/configure'

import { stubsRoot } from './stubs/main.ts'

/**
 * Configures the package
 */
export async function configure(command: Configure) {
  const codemods = await command.createCodemods()
  const database = string.snakeCase(command.app.appName) || 'adonis'

  await codemods.makeUsingStub(stubsRoot, 'config/mongodb.stub', {})

  await codemods.defineEnvVariables({
    MONGODB_URL: `mongodb://localhost:27017/${database}`,
  })

  await codemods.defineEnvValidations({
    leadingComment: 'Variables for configuring the MongoDB connection',
    variables: {
      MONGODB_URL: 'Env.schema.string()',
    },
  })

  await codemods.updateRcFile((rcFile) => {
    rcFile.addCommand('lucid-mongo/commands')
    rcFile.addProvider('lucid-mongo/mongodb_provider')
  })

  /**
   * Applications import "ObjectId" and other BSON types from the driver, so
   * it must be a direct dependency of the application.
   */
  const packages = [{ name: 'mongodb@^8.0.0', isDevDependency: false }]
  const shouldInstall =
    command.parsedFlags.install ??
    (await command.prompt.confirm('Do you want to install the "mongodb" driver?', {
      default: true,
    }))

  if (shouldInstall) {
    await codemods.installPackages(packages)
  } else {
    await codemods.listPackagesToInstall(packages)
  }
}

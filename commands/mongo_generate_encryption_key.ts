import { randomBytes } from 'node:crypto'
import { BaseCommand } from '@adonisjs/core/ace'

export default class MongoGenerateEncryptionKey extends BaseCommand {
  static commandName = 'mongo:generate-encryption-key'
  static description = 'Print a new local master key for the encrypted columns'

  async run() {
    this.logger.log(`MONGODB_ENCRYPTION_KEY=${randomBytes(96).toString('base64')}`)
    this.logger.warning(
      'Keep a copy of the key in a safe place. The encrypted values can not be read without it'
    )
  }
}

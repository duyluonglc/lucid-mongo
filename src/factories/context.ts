import { ObjectId } from 'mongodb'
import type { Faker } from '@faker-js/faker'

import type { Connection } from '../connection/index.ts'
import type { TransactionClient } from '../client/transaction_client.ts'
import type { FactoryContext, StubIdCallback } from '../types/factory.ts'

/**
 * State shared by all the factories
 */
export class FactoryRuntime {
  #faker?: Faker
  #stubCounter = 1
  #stubId: StubIdCallback = () => new ObjectId()
  #transactions = new WeakMap<Connection, Promise<boolean>>()

  useFaker(faker: Faker): void {
    this.#faker = faker
  }

  stubId(callback: StubIdCallback): void {
    this.#stubId = callback
  }

  nextId(model: unknown): unknown {
    return this.#stubId(this.#stubCounter++, model)
  }

  /**
   * Faker is only loaded when a factory runs, it is an optional dependency
   */
  async context(isStubbed: boolean, trx?: TransactionClient): Promise<FactoryContext> {
    if (!this.#faker) {
      const { faker } = await import('@faker-js/faker')
      this.#faker = faker
    }
    return { faker: this.#faker, isStubbed, $trx: trx }
  }

  /**
   * Only a replica set and a sharded cluster support transactions
   */
  supportsTransactions(connection: Connection): Promise<boolean> {
    let supported = this.#transactions.get(connection)
    if (!supported) {
      supported = connection.db
        .admin()
        .command({ hello: 1 })
        .then((info) => !!info.setName || info.msg === 'isdbgrid')
      supported.catch(() => this.#transactions.delete(connection))
      this.#transactions.set(connection, supported)
    }
    return supported
  }
}

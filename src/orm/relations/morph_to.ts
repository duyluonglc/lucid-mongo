import type { Document } from 'mongodb'

import * as errors from '../../errors.ts'
import { MorphToClient } from './clients.ts'
import type { BaseModel } from '../base_model.ts'
import type { ModelCore } from '../model_core.ts'
import type { ModelClass } from '../../types/model.ts'
import type { MorphToOptions } from '../../types/relations.ts'
import type { QueryClient } from '../../client/query_client.ts'
import { columnNameOf, keyOf, Relation, uniqueKeys, type RelationCallback } from './relation.ts'

/**
 * Reference to a model that can be of different types
 */
export class MorphTo extends Relation<MorphToOptions> {
  readonly type = 'morphTo'
  readonly isMany = false
  declare typeKey: string
  declare idKey: string

  protected resolveKeys() {
    const name = this.options.name ?? this.name
    this.typeKey = `${name}Type`
    this.idKey = `${name}Id`
    columnNameOf(this.label, this.model, this.typeKey)
    columnNameOf(this.label, this.model, this.idKey)
  }

  modelFor(type: string): ModelClass {
    const model = (this.related() as ModelClass[]).find((candidate) => {
      candidate.boot()
      return candidate.$morphType === type
    })

    if (!model) {
      throw new errors.E_INVALID_RELATION([this.label, `There is no model for the type "${type}"`])
    }
    return model
  }

  queryFor(type: string, ids: unknown[], client: QueryClient, callback?: RelationCallback) {
    const model = this.modelFor(type)
    const query = model.query({ client })
    this.options.onQuery?.(query)
    callback?.(query)

    const { columnName } = model.$getColumn(model.primaryKey)!
    return query.$constrain({ [columnName]: { $in: ids } }).$ensureSelected(columnName)
  }

  async load(owners: ModelCore[], client: QueryClient, callback?: RelationCallback) {
    const groups = new Map<string, any[]>()
    for (const owner of owners as any[]) {
      this.assign(owner, [])
      if (owner[this.typeKey] && owner[this.idKey]) {
        groups.set(owner[this.typeKey], [...(groups.get(owner[this.typeKey]) ?? []), owner])
      }
    }

    for (const [type, group] of groups) {
      const ids = uniqueKeys(group.map((owner) => owner[this.idKey]))
      const models = await this.queryFor(type, ids, client, callback).exec()
      const byId = new Map(models.map((model) => [keyOf(model.$primaryKeyValue), model]))

      for (const owner of group) {
        const model = byId.get(keyOf(owner[this.idKey]))
        this.assign(owner, model ? [model] : [])
      }
    }
  }

  lookup(_: string, __: Document[]): never {
    throw new errors.E_INVALID_RELATION([
      this.label,
      'A "morphTo" relationship can not be used to filter or count. Use its type and id columns',
    ])
  }

  client(owner: BaseModel, client: QueryClient) {
    return new MorphToClient(this, owner, client)
  }
}

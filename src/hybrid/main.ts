import type { ModelCore } from '../orm/model_core.ts'
import { SqlRelation } from './sql_relation.ts'
import type { HybridRelationOptions, LucidModelLike } from './types.ts'

export type { SqlRelationClient } from './sql_relation.ts'
export type * from './types.ts'
export {
  loadMongo,
  mongoBelongsTo,
  mongoHasMany,
  mongoHasOne,
  relatedMongo,
} from './mongo_relation.ts'

function sqlRelation(type: 'sqlHasOne' | 'sqlHasMany' | 'sqlBelongsTo') {
  return (related: () => LucidModelLike, options: HybridRelationOptions = {}) =>
    (target: any, name: string) => {
      const Model = target.constructor as typeof ModelCore
      Model.boot()
      Model.$addRelation(new SqlRelation(name, Model, related, { ...options, type }))
    }
}

/**
 * Decorators for the properties of a MongoDB model that reference Lucid models
 */
export const sqlHasOne = sqlRelation('sqlHasOne')
export const sqlHasMany = sqlRelation('sqlHasMany')
export const sqlBelongsTo = sqlRelation('sqlBelongsTo')

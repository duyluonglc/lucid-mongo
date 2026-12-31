import string from '@poppinss/utils/string'

import type { ModelClass, NamingStrategy } from '../types/model.ts'
import { SimplePaginator, type PaginatorMetaKeys } from '../query/simple_paginator.ts'

type Case = 'snakeCase' | 'camelCase'

/**
 * Creates a naming strategy. By default, collections and fields use snake case,
 * and the serialized attributes use camel case.
 */
export function createNamingStrategy(
  options: {
    collections?: Case
    pluralizeCollections?: boolean
    columns?: Case
    serialized?: Case
  } = {}
): NamingStrategy {
  const {
    collections = 'snakeCase',
    pluralizeCollections = true,
    columns = 'snakeCase',
    serialized = 'camelCase',
  } = options

  return {
    collectionName(model: { name: string }) {
      const name = string[collections](model.name)
      return pluralizeCollections ? string.pluralize(name) : name
    },
    columnName: (_, attribute) => string[columns](attribute),
    serializedName: (_, attribute) => string[serialized](attribute),
    foreignKey: (model: ModelClass) => string.camelCase(`${model.name}_${model.primaryKey}`),
    pivotCollection: (model: ModelClass, related: ModelClass) =>
      string[collections]([related.name, model.name].sort().join('_')),
    pivotForeignKey: (model: ModelClass) => string[columns](`${model.name}_${model.primaryKey}`),
    paginationMetaKeys: () =>
      Object.fromEntries(
        Object.keys(SimplePaginator.metaKeys).map((key) => [key, string[serialized](key)])
      ) as PaginatorMetaKeys,
  }
}

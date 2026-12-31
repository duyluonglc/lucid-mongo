import * as errors from '../errors.ts'
import { SimplePaginator } from '../query/simple_paginator.ts'

export const JSON_API_MEDIA_TYPE = 'application/vnd.api+json'

export interface ResourceIdentifier {
  type: string
  id: string
}

export type JsonApiLinks = Record<string, string | null>

export interface JsonApiRelationship {
  data: ResourceIdentifier | ResourceIdentifier[] | null
}

export interface JsonApiResource extends ResourceIdentifier {
  attributes?: Record<string, unknown>
  relationships?: Record<string, JsonApiRelationship>
  links?: JsonApiLinks
}

export interface JsonApiDocument {
  jsonapi: { version: '1.1' }
  data: JsonApiResource | JsonApiResource[] | null
  included?: JsonApiResource[]
  links?: JsonApiLinks
  meta?: Record<string, unknown>
}

export interface JsonApiOptions {
  /**
   * Attributes and relationships to keep, by type of resource
   */
  fields?: Record<string, string[]>
  links?: JsonApiLinks
  meta?: Record<string, unknown>

  /**
   * Links of every resource
   */
  resourceLinks?: (resource: ResourceIdentifier, model: any) => JsonApiLinks | undefined
}

/**
 * The part of a model used by the serializer. The models of Lucid have it too, so
 * the relationships between the two packages are supported.
 */
interface SerializableModel {
  constructor: any
  $primaryKeyValue?: unknown
  $preloaded: Record<string, any>
  serializeAttributes(): Record<string, unknown>
  serializeComputed(): Record<string, unknown>
}

/**
 * A page returned by "paginate" or "cursorPaginate"
 */
type Page<Model> = SimplePaginator<Model> | { data: Model[]; meta: Record<string, any> }

const RESERVED_NAMES = ['id', 'type']
const HYBRID_RELATIONS = Symbol.for('lucid-mongo.relations')

function isCursorPage(input: any): input is { data: any[]; meta: Record<string, unknown> } {
  return Array.isArray(input?.data) && typeof input.meta === 'object' && !input.$preloaded
}

class JsonApiSerializer {
  #options: JsonApiOptions

  /**
   * Resources by type and id. A resource appears once in a document
   */
  #resources: Map<string, JsonApiResource> = new Map()
  #visited: Set<object> = new Set()

  constructor(options: JsonApiOptions) {
    this.#options = options
  }

  #identify(model: SerializableModel): ResourceIdentifier {
    const Model = model.constructor
    const id = model.$primaryKeyValue
    if (id === undefined || id === null) {
      throw new errors.E_INVALID_MODEL([
        `"${Model.name}" can not be serialized without a primary key. Save it and fetch its primary key first`,
      ])
    }

    return { type: Model.jsonApiType ?? Model.collection ?? Model.table, id: String(id) }
  }

  #isPicked(type: string, name: string): boolean {
    const { fields } = this.#options
    return !fields || !Object.hasOwn(fields, type) || fields[type].includes(name)
  }

  /**
   * Relationships that have been loaded, by serialized name
   */
  #relationsOf(model: SerializableModel): [name: string, value: any][] {
    const Model = model.constructor

    /**
     * Relationships are loaded in parallel, so they are listed in the order of
     * the model to always give the same document
     */
    const declared: Map<string, unknown> = Model.$relations ?? Model.$relationsDefinitions
    const relations = [...declared.keys()]
      .filter((name) => Object.hasOwn(model.$preloaded, name))
      .map((name) => [Model.$getRelation(name).serializeAs, model.$preloaded[name]])

    /**
     * A Lucid model stores the related MongoDB models in computed properties
     */
    for (const name of Model[HYBRID_RELATIONS]?.keys() ?? []) {
      if ((model as any)[name] !== undefined) {
        relations.push([Model.$getComputed(name)?.serializeAs, (model as any)[name]])
      }
    }

    return relations.filter(([name]) => name) as [string, any][]
  }

  /**
   * Adds a model to the document, along with its relationships
   */
  add(model: SerializableModel): ResourceIdentifier {
    const identifier = this.#identify(model)
    if (this.#visited.has(model)) {
      return identifier
    }
    this.#visited.add(model)

    const Model = model.constructor
    const { type, id } = identifier
    const relations = this.#relationsOf(model)
    const relationNames = relations.map(([name]) => name)
    const primaryKey = Model.$getColumn(Model.primaryKey)?.serializeAs

    const attributes: Record<string, unknown> = {}
    const values = { ...model.serializeAttributes(), ...model.serializeComputed() }
    for (const [name, value] of Object.entries(values)) {
      if (name === primaryKey || relationNames.includes(name) || !this.#isPicked(type, name)) {
        continue
      }
      if (RESERVED_NAMES.includes(name)) {
        throw new errors.E_INVALID_MODEL([
          `The attribute "${name}" of "${Model.name}" is reserved by JSON:API. Rename it with "serializeAs"`,
        ])
      }
      attributes[name] = value
    }

    /**
     * The same resource may be found many times, with other relationships loaded
     */
    const key = JSON.stringify([type, id])
    const resource = this.#resources.get(key) ?? { type, id }
    this.#resources.set(key, resource)

    if (Object.keys(attributes).length) {
      resource.attributes = { ...attributes, ...resource.attributes }
    }

    for (const [name, value] of relations) {
      if (this.#isPicked(type, name)) {
        resource.relationships ??= {}
        resource.relationships[name] ??= {
          data: Array.isArray(value)
            ? value.map((item) => this.add(item))
            : value
              ? this.add(value)
              : null,
        }
      }
    }

    const links = this.#options.resourceLinks?.({ type, id }, model)
    if (links) {
      resource.links = links
    }
    return identifier
  }

  toDocument(input: any): JsonApiDocument {
    const { links, meta } = this.#options
    const models = [input].flat().filter((model) => model !== null && model !== undefined)
    const identifiers = models.map((model) => this.add(model))

    /**
     * The main resources are not repeated in "included"
     */
    const primaryKeys = new Set(identifiers.map(({ type, id }) => JSON.stringify([type, id])))
    const primary = [...primaryKeys].map((key) => this.#resources.get(key)!)
    const included = [...this.#resources]
      .filter(([key]) => !primaryKeys.has(key))
      .map(([, resource]) => resource)

    return {
      jsonapi: { version: '1.1' },
      data: Array.isArray(input) ? primary : (primary[0] ?? null),
      ...(included.length && { included }),
      ...(links && { links }),
      ...(meta && { meta }),
    }
  }
}

/**
 * Converts models to a JSON:API document. The relationships that have been loaded
 * are part of the document.
 */
export function toJsonApi<Model extends object>(
  input: Model | Model[] | Page<Model> | null,
  options: JsonApiOptions = {}
): JsonApiDocument {
  if (input instanceof SimplePaginator) {
    const { total, perPage, currentPage, lastPage } = input
    return new JsonApiSerializer({
      ...options,
      links: {
        self: input.getUrl(currentPage),
        first: input.getUrl(1),
        last: input.getUrl(lastPage),
        prev: input.getPreviousPageUrl(),
        next: input.getNextPageUrl(),
        ...options.links,
      },
      meta: { total, perPage, currentPage, lastPage, ...options.meta },
    }).toDocument(input.all())
  }

  if (isCursorPage(input)) {
    return new JsonApiSerializer({
      ...options,
      meta: { ...input.meta, ...options.meta },
    }).toDocument(input.data)
  }

  return new JsonApiSerializer(options).toDocument(input)
}

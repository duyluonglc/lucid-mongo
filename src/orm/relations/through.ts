import type { Document } from 'mongodb'

import type { BaseModel } from '../base_model.ts'
import type { ModelCore } from '../model_core.ts'
import type { ModelClass } from '../../types/model.ts'
import { HasManyThroughClient, ManyToManyClient } from './clients.ts'
import type { QueryClient } from '../../client/query_client.ts'
import type {
  HasManyThroughOptions,
  ManyToManyOptions,
  RelationOptions,
} from '../../types/relations.ts'
import { columnNameOf, keyOf, Relation, uniqueKeys, type RelationCallback } from './relation.ts'

/**
 * Relationship where the models are linked by the documents of another
 * collection.
 */
abstract class ThroughRelation<Options extends RelationOptions> extends Relation<Options> {
  readonly isMany = true

  /**
   * Attributes of the models
   */
  declare localKey: string
  declare relatedKey: string

  /**
   * Fields used to join the collections
   */
  declare localColumn: string
  declare linkLocalColumn: string
  declare linkRelatedColumn: string
  declare relatedColumn: string

  abstract get linkCollection(): string

  /**
   * Fields of the link to add to the related documents
   */
  protected extrasOf(_: Document): Document {
    return {}
  }

  protected linkProjection(): Document {
    return { [this.linkLocalColumn]: 1, [this.linkRelatedColumn]: 1 }
  }

  /**
   * Fetches the documents that link the owners to the related models
   */
  fetchLinks(owners: ModelCore[], client: QueryClient): Promise<Document[]> {
    const keys = uniqueKeys(owners.map((owner) => (owner as any)[this.localKey]))
    return client
      .from(this.linkCollection)
      .whereRaw({ [this.linkLocalColumn]: { $in: keys } })
      .selectRaw(this.linkProjection())
      .exec()
  }

  /**
   * Filter for the models related to the owner
   */
  async filterFor(owner: ModelCore, client: QueryClient): Promise<Document> {
    const links = await this.fetchLinks([owner], client)
    const keys = uniqueKeys(links.map((link) => link[this.linkRelatedColumn]))
    return { [this.relatedColumn]: { $in: keys } }
  }

  async load(owners: ModelCore[], client: QueryClient, callback?: RelationCallback) {
    const links = await this.fetchLinks(owners, client)
    const query = this.newQuery(client, callback)
      .$ensureSelected(this.relatedColumn)
      .$useGroupOrder()

    const keys = uniqueKeys(links.map((link) => link[this.linkRelatedColumn]))
    const documents = keys.length
      ? await query.$constrain({ [this.relatedColumn]: { $in: keys } }).$fetch()
      : []

    const linksByOwner = new Map<string, Map<string, Document>>()
    for (const link of links) {
      const owner = keyOf(link[this.linkLocalColumn])
      linksByOwner.set(
        owner,
        (linksByOwner.get(owner) ?? new Map()).set(keyOf(link[this.linkRelatedColumn]), link)
      )
    }

    /**
     * Every owner gets its own instances, because the link may add attributes
     * to them. They are created together, to preload their relationships once.
     */
    const limit = query.$groupLimit
    const groups = owners.map((owner) => {
      const ownerLinks = linksByOwner.get(keyOf((owner as any)[this.localKey]))
      const group = documents.flatMap((document) => {
        const link = ownerLinks?.get(keyOf(document[this.relatedColumn]))
        return link ? [{ ...document, ...this.extrasOf(link) }] : []
      })
      return limit ? group.slice(0, limit) : group
    })

    const models = await query.$hydrate(groups.flat())
    let offset = 0
    for (const [index, owner] of owners.entries()) {
      this.assign(owner, models.slice(offset, offset + groups[index].length))
      offset += groups[index].length
    }
  }

  lookup(as: string, pipeline: Document[]): Document[] {
    return [
      {
        $lookup: {
          from: this.linkCollection,
          localField: this.localColumn,
          foreignField: this.linkLocalColumn,
          pipeline: [
            {
              $lookup: {
                from: this.relatedModel().collection,
                localField: this.linkRelatedColumn,
                foreignField: this.relatedColumn,
                pipeline,
                as: 'related',
              },
            },
            { $unwind: '$related' },
            { $replaceRoot: { newRoot: '$related' } },
          ],
          as,
        },
      },
    ]
  }
}

export class HasManyThrough extends ThroughRelation<HasManyThroughOptions> {
  readonly type = 'hasManyThrough'

  constructor(
    name: string,
    model: typeof ModelCore,
    related: () => [ModelClass, ModelClass],
    options: HasManyThroughOptions
  ) {
    super(name, model, related, options)
  }

  override relatedModel(): ModelClass {
    const [Model] = this.related()
    Model.boot()
    return Model
  }

  #throughModel(): ModelClass {
    const [, Model] = this.related()
    Model.boot()
    return Model
  }

  get linkCollection() {
    return this.#throughModel().collection
  }

  protected resolveKeys() {
    const model = this.model as ModelClass
    const through = this.#throughModel()
    const { foreignKey } = model.namingStrategy

    this.localKey = this.options.localKey ?? model.primaryKey
    this.relatedKey = this.options.throughForeignKey ?? foreignKey(through)

    this.localColumn = columnNameOf(this.label, model, this.localKey)
    this.linkLocalColumn = columnNameOf(
      this.label,
      through,
      this.options.foreignKey ?? foreignKey(model)
    )
    this.linkRelatedColumn = columnNameOf(
      this.label,
      through,
      this.options.throughLocalKey ?? through.primaryKey
    )
    this.relatedColumn = columnNameOf(this.label, this.relatedModel(), this.relatedKey)
  }

  client(owner: BaseModel, client: QueryClient) {
    return new HasManyThroughClient(this, owner, client)
  }
}

export class ManyToMany extends ThroughRelation<ManyToManyOptions> {
  readonly type = 'manyToMany'
  declare linkCollection: string
  declare timestamps: { createdAt: string | false; updatedAt: string | false }

  protected resolveKeys() {
    const model = this.model as ModelClass
    const related = this.relatedModel()
    const { pivotTimestamps } = this.options

    this.localKey = this.options.localKey ?? model.primaryKey
    this.localColumn = columnNameOf(this.label, model, this.localKey)
    this.relatedKey = this.options.relatedKey ?? related.primaryKey
    this.relatedColumn = columnNameOf(this.label, related, this.relatedKey)

    this.linkCollection =
      this.options.pivotCollection ?? model.namingStrategy.pivotCollection(model, related)
    this.linkLocalColumn =
      this.options.pivotForeignKey ?? model.namingStrategy.pivotForeignKey(model)
    this.linkRelatedColumn =
      this.options.pivotRelatedForeignKey ?? model.namingStrategy.pivotForeignKey(related)

    const { createdAt, updatedAt } = typeof pivotTimestamps === 'object' ? pivotTimestamps : {}
    this.timestamps = {
      createdAt: pivotTimestamps ? (createdAt ?? 'created_at') : false,
      updatedAt: pivotTimestamps ? (updatedAt ?? 'updated_at') : false,
    }
  }

  get #pivotColumns(): string[] {
    const { createdAt, updatedAt } = this.timestamps
    return [
      this.linkLocalColumn,
      this.linkRelatedColumn,
      ...(this.options.pivotColumns ?? []),
      ...[createdAt, updatedAt].filter((column) => column !== false),
    ]
  }

  protected override linkProjection() {
    return Object.fromEntries(this.#pivotColumns.map((column) => [column, 1]))
  }

  protected override extrasOf(link: Document) {
    return Object.fromEntries(
      this.#pivotColumns
        .filter((column) => link[column] !== undefined)
        .map((column) => [`pivot_${column}`, link[column]])
    )
  }

  client(owner: BaseModel, client: QueryClient) {
    return new ManyToManyClient(this, owner, client)
  }
}

import * as errors from '../errors.ts'
import type { ModelCore } from './model_core.ts'
import type { QueryClient } from '../client/query_client.ts'
import type { Relation, RelationCallback } from './relations/relation.ts'

interface Preload {
  /**
   * Embedded documents that hold the relationship
   */
  path: string[]
  relation: Relation
  callbacks: RelationCallback[]
}

/**
 * Loads relationships. A path goes through embedded documents, like
 * "items.product", and through other relationships, like "posts.comments".
 */
export class Preloader {
  #preloads: Map<string, Preload> = new Map()

  constructor(private model: typeof ModelCore) {}

  get isEmpty() {
    return this.#preloads.size === 0
  }

  clone(): Preloader {
    const clone = new Preloader(this.model)
    for (const [name, preload] of this.#preloads) {
      clone.#preloads.set(name, { ...preload, callbacks: [...preload.callbacks] })
    }
    return clone
  }

  load(name: string, callback?: RelationCallback): this {
    const segments = name.split('.')
    const path: string[] = []
    let Model = this.model

    while (segments.length > 1 && !Model.$hasRelation(segments[0])) {
      const embedded = Model.$getColumn(segments[0])?.embedded
      if (!embedded) {
        throw new errors.E_UNDEFINED_RELATIONSHIP([segments[0], Model.name])
      }
      path.push(segments.shift()!)
      Model = embedded.model()
    }

    const relation = Model.$getRelation(segments.shift()!)
    const key = [...path, relation.name].join('.')
    const preload = this.#preloads.get(key) ?? { path, relation, callbacks: [] }

    if (segments.length) {
      preload.callbacks.push((query) => query.preload(segments.join('.'), callback))
    } else if (callback) {
      preload.callbacks.push(callback)
    }

    this.#preloads.set(key, preload)
    return this
  }

  async #process({ path, relation, callbacks }: Preload, models: ModelCore[], client: QueryClient) {
    const owners = path.reduce<any[]>(
      (current, name) => current.flatMap((model) => model[name] ?? []),
      models
    )

    if (owners.length) {
      await relation.load(owners, client, (query) => {
        callbacks.forEach((callback) => callback(query))
      })
    }
  }

  async process(models: ModelCore[], client: QueryClient) {
    const preloads = [...this.#preloads.values()]

    /**
     * The operations of a transaction can not run in parallel
     */
    if (client.isTransaction) {
      for (const preload of preloads) {
        await this.#process(preload, models, client)
      }
      return
    }

    await Promise.all(preloads.map((preload) => this.#process(preload, models, client)))
  }
}

import { cloneValue, isEqual } from './values.ts'
import { ModelCore } from './model_core.ts'
import { ObjectId } from 'mongodb'
import type { Document } from 'mongodb'

/**
 * Base class of the documents stored inside another document
 */
export class EmbeddedModel extends ModelCore {
  /**
   * Creates an instance from a document of the database
   */
  static $fromDocument<T extends typeof EmbeddedModel>(
    this: T,
    document: Document
  ): InstanceType<T> {
    const instance = new this() as InstanceType<T>
    instance.$consumeDocument(document)
    instance.$isLocal = false
    instance.$hydrateOriginals()
    return instance
  }

  /**
   * True when the document has been created by the application
   */
  $isLocal = true

  /**
   * New documents get their default values, and a primary key when the model has
   * one.
   */
  override $toDocument(): Document {
    this.$normalizeEmbedded()

    if (this.$isLocal) {
      this.$applyDefaults()

      const Model = this.constructor as typeof EmbeddedModel
      if (Model.$getColumn(Model.primaryKey) && !this.$attributes[Model.primaryKey]) {
        this.$setAttribute(Model.primaryKey, new ObjectId())
      }
    }

    return super.$toDocument()
  }

  $clone(): this {
    const clone = new (this.constructor as new () => this)()
    clone.$attributes = cloneValue(this.$attributes)
    clone.$extras = cloneValue(this.$extras)
    clone.$isLocal = this.$isLocal
    return clone
  }

  $equals(other: unknown): boolean {
    return (
      other instanceof EmbeddedModel &&
      other.constructor === this.constructor &&
      isEqual(this.$attributes, other.$attributes)
    )
  }
}

import type { CherryPick } from '../types/model.ts'
import { SimplePaginator } from '../query/simple_paginator.ts'

/**
 * A page of models
 */
export class ModelPaginator<Row> extends SimplePaginator<Row> {
  serialize(cherryPick?: CherryPick) {
    return {
      meta: this.getMeta(),
      data: this.all().map((row: any) => row.serialize?.(cherryPick) ?? row),
    }
  }
}

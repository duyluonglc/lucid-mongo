/*
 * Adapted from @adonisjs/lucid
 * (c) Harminder Virk <virk@adonisjs.com>, MIT license
 */

import { stringify } from '@poppinss/qs'

export type PaginatorMetaKeys = Record<
  | 'total'
  | 'perPage'
  | 'currentPage'
  | 'lastPage'
  | 'firstPage'
  | 'firstPageUrl'
  | 'lastPageUrl'
  | 'nextPageUrl'
  | 'previousPageUrl',
  string
>

/**
 * A page of results. It behaves like an array of rows.
 */
export class SimplePaginator<Row> extends Array<Row> {
  /**
   * Methods like "map" return regular arrays
   */
  static override get [Symbol.species]() {
    return Array
  }

  /**
   * Names used by the metadata
   */
  static metaKeys: PaginatorMetaKeys = {
    total: 'total',
    perPage: 'perPage',
    currentPage: 'currentPage',
    lastPage: 'lastPage',
    firstPage: 'firstPage',
    firstPageUrl: 'firstPageUrl',
    lastPageUrl: 'lastPageUrl',
    nextPageUrl: 'nextPageUrl',
    previousPageUrl: 'previousPageUrl',
  }

  #url = '/'
  #queryString: Record<string, unknown> = {}
  metaKeys: PaginatorMetaKeys = SimplePaginator.metaKeys

  readonly firstPage = 1
  readonly lastPage: number

  constructor(
    readonly total: number,
    readonly perPage: number,
    readonly currentPage: number,
    rows: Row[]
  ) {
    super()
    for (const row of rows) {
      this.push(row)
    }
    this.lastPage = Math.max(Math.ceil(total / perPage), 1)
  }

  get isEmpty() {
    return this.length === 0
  }

  get hasTotal() {
    return this.total > 0
  }

  get hasPages() {
    return this.lastPage !== 1
  }

  get hasMorePages() {
    return this.lastPage > this.currentPage
  }

  all(): Row[] {
    return Array.from(this)
  }

  getMeta(): Record<string, unknown> {
    const keys = this.metaKeys

    return {
      [keys.total]: this.total,
      [keys.perPage]: this.perPage,
      [keys.currentPage]: this.currentPage,
      [keys.lastPage]: this.lastPage,
      [keys.firstPage]: this.firstPage,
      [keys.firstPageUrl]: this.getUrl(1),
      [keys.lastPageUrl]: this.getUrl(this.lastPage),
      [keys.nextPageUrl]: this.getNextPageUrl(),
      [keys.previousPageUrl]: this.getPreviousPageUrl(),
    }
  }

  toJSON() {
    return { meta: this.getMeta(), data: this.all() }
  }

  /**
   * Values added to the query string of the URLs
   */
  queryString(values: Record<string, unknown>): this {
    this.#queryString = values
    return this
  }

  baseUrl(url: string): this {
    this.#url = url
    return this
  }

  getUrl(page: number): string {
    return `${this.#url}?${stringify({ ...this.#queryString, page: Math.max(page, 1) })}`
  }

  getNextPageUrl(): string | null {
    return this.hasMorePages ? this.getUrl(this.currentPage + 1) : null
  }

  getPreviousPageUrl(): string | null {
    return this.currentPage > 1 ? this.getUrl(this.currentPage - 1) : null
  }

  getUrlsForRange(start: number, end: number) {
    const urls: { url: string; page: number; isActive: boolean }[] = []
    for (let page = start; page <= end; page++) {
      urls.push({ url: this.getUrl(page), page, isActive: page === this.currentPage })
    }

    return urls
  }
}

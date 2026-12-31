import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { GridFSBucket, ObjectId } from 'mongodb'
import type { Document, GridFSBucketReadStream, GridFSFile } from 'mongodb'

import { toObjectId } from '../orm/object_id.ts'
import type { Connection } from '../connection/index.ts'
import type { QueryBuilder } from '../query/query_builder.ts'

export interface UploadOptions {
  id?: ObjectId
  metadata?: Document
  chunkSizeBytes?: number
}

export interface DownloadOptions {
  /**
   * Position of the first byte, and position after the last one
   */
  start?: number
  end?: number
}

/**
 * Stores files in the database, with GridFS. GridFS does not support
 * transactions.
 */
export class FileBucket {
  /**
   * Bucket of the official driver
   */
  readonly bucket: GridFSBucket

  constructor(
    readonly connection: Connection,
    readonly name: string = 'fs'
  ) {
    this.bucket = new GridFSBucket(connection.db, { bucketName: name })
  }

  /**
   * Query builder for the files
   */
  files(): QueryBuilder<GridFSFile> {
    return this.connection.from<GridFSFile>(`${this.name}.files`)
  }

  /**
   * Stores a file and returns its id
   */
  async upload(
    filename: string,
    content: Readable | Buffer | string,
    { id = new ObjectId(), ...options }: UploadOptions = {}
  ): Promise<ObjectId> {
    const source = content instanceof Readable ? content : Readable.from([Buffer.from(content)])

    /**
     * The chunks already sent are removed when the source fails
     */
    await pipeline(source, this.bucket.openUploadStreamWithId(id, filename, options))
    return id
  }

  find(id: ObjectId | string): Promise<GridFSFile | null> {
    return this.files().where('_id', toObjectId(id)).first()
  }

  /**
   * Stream with the content of a file. It emits an error when the file does not
   * exist.
   */
  download(id: ObjectId | string, options?: DownloadOptions): GridFSBucketReadStream {
    return this.bucket.openDownloadStream(toObjectId(id) as ObjectId, options)
  }

  /**
   * Reads the whole file in memory
   */
  async read(id: ObjectId | string, options?: DownloadOptions): Promise<Buffer> {
    return Buffer.concat(await this.download(id, options).toArray())
  }

  async rename(id: ObjectId | string, filename: string): Promise<void> {
    await this.bucket.rename(toObjectId(id) as ObjectId, filename)
  }

  async delete(id: ObjectId | string): Promise<void> {
    await this.bucket.delete(toObjectId(id) as ObjectId)
  }

  /**
   * Deletes all the files
   */
  async drop(): Promise<void> {
    await this.bucket.drop()
  }
}

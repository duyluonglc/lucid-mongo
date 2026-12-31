import { readFile } from 'node:fs/promises'
import { test } from '@japa/runner'
import { BSON, type Document } from 'mongodb'

import { GeneratedStages } from '../../src/mql/main.ts'

class Stages extends GeneratedStages {
  list: Document[] = []

  protected addStage(stage: Document): this {
    this.list.push(stage)
    return this
  }
}

interface Fixtures {
  stages: Record<string, { encode: string; variadic?: string; open: boolean; arguments: string[] }>
  examples: { stage: string; name: string; pipeline: Document[] }[]
}

const fixtures: Fixtures = JSON.parse(
  await readFile(new URL('./fixtures/stages.json', import.meta.url), 'utf8')
)

test.group('MQL | examples of the specification', () => {
  test('rebuild the examples of {stage}')
    .with(Object.keys(fixtures.stages).map((stage) => ({ stage })))
    .run(({ assert }, { stage }) => {
      for (const example of fixtures.examples.filter((item) => item.stage === stage)) {
        const pipeline = BSON.EJSON.deserialize(example.pipeline) as Document
        const expected: Document[] = Object.values(pipeline)
        const builder = new Stages()

        for (const item of expected) {
          const [[name, value]] = Object.entries(item)
          const meta = fixtures.stages[name]
          const method = (builder as any)[name.slice(1)].bind(builder)

          if (meta.encode === 'object') {
            /**
             * A property missing from the signature of the method is a bug
             */
            if (!meta.open) {
              assert.includeMembers(meta.arguments, Object.keys(value), example.name)
            }
            method(...(meta.arguments.length ? [value] : []))
          } else if (meta.variadic === 'array') {
            method(...value)
          } else {
            method(value)
          }
        }

        assert.deepEqual(builder.list, expected, example.name)
      }
    })

  test('the fixtures contain examples', ({ assert }) => {
    assert.isAbove(fixtures.examples.length, 100)
  })
})

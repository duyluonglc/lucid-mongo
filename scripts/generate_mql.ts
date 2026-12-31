/*
 * Generates "src/mql/generated" from the definitions of
 * https://github.com/mongodb/mql-specifications (Apache-2.0).
 *
 * node --import=@poppinss/ts-exec scripts/generate_mql.ts [path-to-specs]
 */

import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BSON } from 'mongodb'
import { format, resolveConfig } from 'prettier'
import { parse, type ScalarTag, type CollectionTag } from 'yaml'

const REPOSITORY = 'https://github.com/mongodb/mql-specifications'
const PINNED_COMMIT = 'c311859769689ec336a72a37e24d1b7da7e9e26f'
const CATEGORIES = ['expression', 'accumulator', 'stage', 'search', 'query', 'update'] as const

type Category = (typeof CATEGORIES)[number]

interface Argument {
  name: string
  type: (string | { name: string })[]
  description?: string
  optional?: boolean
  variadic?: 'array' | 'object'
  mergeObject?: boolean
  minVersion?: string
  arguments?: Argument[]
}

interface Operator {
  name: string
  link: string
  minVersion: string
  description: string
  encode: 'single' | 'array' | 'object'
  wrapObject?: boolean
  arguments?: Argument[]
  tests?: { name: string; pipeline?: Record<string, unknown>[] }[]
}

const root = fileURLToPath(new URL('../', import.meta.url))

/**
 * Words that can not be the name of a parameter
 */
const RESERVED = new Set([
  'case',
  'default',
  'delete',
  'else',
  'function',
  'if',
  'in',
  'new',
  'switch',
  'this',
  'var',
  'with',
])

/**
 * Tags used by the examples for the BSON types
 */
const scalarTags: ScalarTag[] = [
  { tag: '!bson_utcdatetime', resolve: (value) => new Date(value === '0' ? 0 : value) },
  { tag: '!bson_objectId', resolve: (value) => new BSON.ObjectId(value) },
  { tag: '!bson_int64', resolve: (value) => BSON.Long.fromString(value) },
  { tag: '!bson_decimal128', resolve: (value) => BSON.Decimal128.fromString(value) },
  { tag: '!bson_uuid', resolve: (value) => new BSON.UUID(value).toBinary() },
  { tag: '!bson_binary', resolve: (value) => BSON.Binary.createFromBase64(value) },
  { tag: '!bson_regex', resolve: (value) => new BSON.BSONRegExp(value) },
]

const regexSequenceTag: CollectionTag = {
  tag: '!bson_regex',
  collection: 'seq',
  resolve: (sequence: any) => {
    const [pattern, flags] = sequence.toJSON()
    return new BSON.BSONRegExp(pattern, flags)
  },
}

async function readDefinitions(specs: string, category: Category): Promise<Operator[]> {
  const folder = join(specs, 'definitions', category)
  const entries = await readdir(folder)
  const files = entries.filter((file) => file.endsWith('.yaml')).sort()

  return Promise.all(
    files.map(async (file) =>
      parse(await readFile(join(folder, file), 'utf8'), {
        customTags: [...scalarTags, regexSequenceTag],
      })
    )
  )
}

const bare = (name: string) => name.replace(/^\$/, '')
const propertyName = (name: string) => (/^[$_a-zA-Z][$\w]*$/.test(name) ? name : `'${name}'`)
const parameterName = (name: string) => (RESERVED.has(bare(name)) ? `${bare(name)}_` : bare(name))
const typeNames = (argument: Argument) =>
  argument.type.map((type) => (typeof type === 'string' ? type : type.name))

const TYPES: Record<string, string> = {
  int: 'number',
  long: 'number',
  double: 'number',
  decimal: 'number',
  number: 'number',
  string: 'string',
  unprefixedFieldPath: 'string',
  bool: 'boolean',
  date: 'Date',
  null: 'null',
  object: 'Document',
  array: 'readonly unknown[]',
  binData: 'Binary',
  objectId: 'ObjectId',
  regex: 'RegExp',
  timestamp: 'Timestamp',
  javascript: 'string | Code',
  expressionMap: 'Record<string, Expression>',
  pipeline: 'Document[]',
  untypedPipeline: 'Document[]',
  updatePipeline: 'Document[]',
  query: 'Document',
  searchOperator: 'Document',
  searchScore: 'Document',
  searchPath: 'string | string[] | Document',
  geometry: 'Document',
  geoPoint: 'Document',
  range: 'Document',
  outCollection: 'Document',
  sortBy: 'Record<string, SortSpec>',
  sortSpec: 'SortSpec',
  timeUnit: 'string',
  timeGranularity: 'string',
  granularity: 'string',
  fullDocument: 'string',
  fullDocumentBeforeChange: 'string',
  accumulatorPercentile: 'string',
  whenMatched: 'string',
  whenNotMatched: 'string',
  scoreNormalization: 'string',
}

function baseType(argument: Argument): string {
  const names = typeNames(argument)
  if (names.some((name) => /^(expression|any|fieldPath)$|^resolvesTo|FieldPath$/.test(name))) {
    /**
     * The expressions cover every other type. "unprefixedFieldPath" does not
     * end with "FieldPath" in this check, since the case differs.
     */
    if (!names.includes('unprefixedFieldPath')) {
      return 'Expression'
    }
  }

  const types = names.map((name) => {
    if (!TYPES[name]) {
      throw new Error(`Unknown type "${name}" of the argument "${argument.name}"`)
    }
    return TYPES[name]
  })

  return [...new Set(types)].join(' | ')
}

function argumentType(argument: Argument): string {
  const type = argument.arguments ? objectType(argument.arguments) : baseType(argument)
  return argument.variadic === 'object' ? `Record<string, ${type}>` : type
}

function comment(lines: (string | undefined)[]): string {
  const body = lines
    .filter((line) => line !== undefined)
    .join('\n')
    .trim()
    .replaceAll('*/', '*\\/')
    .split('\n')
    .map((line) => ` * ${line.trimEnd()}`.trimEnd())

  return `/**\n${body.join('\n')}\n */\n`
}

function requirement(version?: string) {
  return version ? `Requires MongoDB ${version} or later.` : undefined
}

function operatorComment(operator: Operator) {
  return comment([
    operator.description.trim(),
    '',
    requirement(operator.minVersion),
    '',
    `@see ${operator.link}`,
  ])
}

function objectType(args: Argument[]): string {
  const properties = args.map((argument) => {
    if (argument.mergeObject) {
      return `${comment([argument.description?.trim()])}[name: string]: unknown`
    }

    const lines = [argument.description?.trim().split('\n')[0], requirement(argument.minVersion)]
    const doc = lines.some(Boolean) ? comment(lines) : ''
    const optional = argument.optional ? '?' : ''
    return `${doc}${propertyName(argument.name)}${optional}: ${argumentType(argument)}`
  })

  return `{\n${properties.join('\n')}\n}`
}

/**
 * Parameters of the method, and the value given to the operator
 */
function signature(category: Category, operator: Operator): { params: string; value: string } {
  const args = operator.arguments ?? []

  if (operator.encode === 'object') {
    if (!args.length) {
      return { params: '', value: '{}' }
    }

    const allOptional = args.every((argument) => argument.optional || argument.mergeObject)
    return {
      params: `options: ${objectType(args)}${allOptional ? ' = {}' : ''}`,
      value: 'compact(options)',
    }
  }

  if (operator.encode === 'single') {
    const [argument] = args
    const name = parameterName(argument.name)

    if (argument.variadic === 'array') {
      /**
       * In "$group", these accumulators take a single expression and not a list
       */
      const value =
        category === 'accumulator' ? `${name}.length === 1 ? ${name}[0] : ${name}` : name
      return { params: `...${name}: (${baseType(argument)})[]`, value }
    }

    const optional = argument.optional ? '?' : ''
    return { params: `${name}${optional}: ${argumentType(argument)}`, value: name }
  }

  const names = args.map((argument) => parameterName(argument.name))
  const gap = args.findIndex(
    (argument, index) => argument.optional && args.slice(index + 1).some((next) => !next.optional)
  )

  /**
   * An optional argument followed by a required one, like the position of "$slice"
   */
  if (gap !== -1) {
    const tuple = (list: Argument[]) =>
      `[${list.map((item) => `${parameterName(item.name)}: ${argumentType(item)}`).join(', ')}]`
    const head = args.slice(0, gap)
    const tail = args.slice(gap)
    const params = [
      ...head.map((item) => `${parameterName(item.name)}: ${argumentType(item)}`),
      `...rest: ${tuple(tail.filter((item) => !item.optional))} | ${tuple(tail)}`,
    ]

    return {
      params: params.join(', '),
      value: `[${[...names.slice(0, gap), '...rest'].join(', ')}]`,
    }
  }

  const params = args.map(
    (argument, index) => `${names[index]}${argument.optional ? '?' : ''}: ${argumentType(argument)}`
  )
  const list = `[${names.join(', ')}]`
  const hasOptional = args.some((argument) => argument.optional)

  return {
    params: params.join(', '),
    value: hasOptional ? `${list}.filter((value) => value !== undefined)` : list,
  }
}

function header(commit: string) {
  return [
    '/*',
    ' * Generated by "scripts/generate_mql.ts", do not edit.',
    ' *',
    ` * Source: ${REPOSITORY}`,
    ` * Commit: ${commit}`,
    ' * Copyright MongoDB, Inc. Apache License 2.0',
    ' */',
    '',
    '',
  ].join('\n')
}

function imports(body: string) {
  const lines: string[] = []
  const bson = ['Binary', 'Code', 'Document', 'ObjectId', 'Timestamp'].filter((type) =>
    new RegExp(`(:|\\||\\(|<|,) ?${type}\\b`).test(body)
  )
  const own = ['Expression', 'SortSpec'].filter((type) =>
    new RegExp(`(:|\\||\\(|<|,) ?${type}\\b`).test(body)
  )

  lines.push(`import type { ${bson.join(', ')} } from 'mongodb'`, '')
  if (body.includes('compact(')) {
    lines.push("import { compact } from '../utils.ts'")
  }
  if (own.length) {
    lines.push(`import type { ${own.join(', ')} } from '../types.ts'`)
  }

  return `${lines.join('\n')}\n\n`
}

function functions(category: Category, variable: string, operators: Operator[]) {
  const methods = operators.map((operator) => {
    const { params, value } = signature(category, operator)
    const result =
      operator.wrapObject === false ? value : `{ ${propertyName(operator.name)}: ${value} }`

    return `${operatorComment(operator)}${bare(operator.name)}(${params}): Document {
      return ${result}
    },`
  })

  return `export const ${variable} = {\n${methods.join('\n\n')}\n}\n`
}

function stageClass(operators: Operator[]) {
  const methods = operators.map((operator) => {
    const { params, value } = signature('stage', operator)
    return `${operatorComment(operator)}${bare(operator.name)}(${params}): this {
      return this.addStage({ ${operator.name}: ${value} })
    }`
  })

  return `/**
 * One chainable method per aggregation stage
 */
export abstract class GeneratedStages {
  protected abstract addStage(stage: Document): this

${methods.join('\n\n')}
}
`
}

function operatorList(definitions: Record<Category, Operator[]>) {
  const categories = CATEGORIES.map((category) => {
    const items = definitions[category].map(
      ({ name, minVersion }) => `{ name: '${name}', minVersion: '${minVersion}' },`
    )
    return `${category}: [\n${items.join('\n')}\n],`
  })

  return `/**
 * Operators known by the library, with the version of MongoDB that introduced them
 */
export const MQL_OPERATORS = {\n${categories.join('\n')}\n} as const\n`
}

async function write(path: string, content: string) {
  const filepath = join(root, path)
  const config = await resolveConfig(filepath)
  await writeFile(filepath, await format(content, { ...config, filepath }))
}

/**
 * The example pipelines of the stages, used by the tests
 */
function fixtures(stages: Operator[]) {
  return {
    stages: Object.fromEntries(
      stages.map((operator) => [
        operator.name,
        {
          encode: operator.encode,
          variadic: operator.arguments?.[0]?.variadic,
          open: operator.arguments?.some((argument) => argument.mergeObject) ?? false,
          arguments: operator.arguments?.map((argument) => argument.name) ?? [],
        },
      ])
    ),
    examples: stages.flatMap((operator) =>
      (operator.tests ?? [])
        .filter((test) => test.pipeline)
        .map((test) => ({
          stage: operator.name,
          name: test.name,
          pipeline: BSON.EJSON.serialize(test.pipeline as any, { relaxed: true }),
        }))
    ),
  }
}

async function generate(specs: string, commit: string) {
  const definitions = {} as Record<Category, Operator[]>
  for (const category of CATEGORIES) {
    definitions[category] = await readDefinitions(specs, category)
  }

  await mkdir(join(root, 'src/mql/generated'), { recursive: true })
  await mkdir(join(root, 'tests/mql/fixtures'), { recursive: true })

  const files: [string, string][] = [
    ['expressions', functions('expression', 'expr', definitions.expression)],
    ['accumulators', functions('accumulator', 'acc', definitions.accumulator)],
    ['search', functions('search', 'search', definitions.search)],
    ['stages', stageClass(definitions.stage)],
  ]

  for (const [file, body] of files) {
    await write(`src/mql/generated/${file}.ts`, header(commit) + imports(body) + body)
  }
  await write('src/mql/generated/operators.ts', header(commit) + operatorList(definitions))

  await writeFile(
    join(root, 'tests/mql/fixtures/stages.json'),
    `${JSON.stringify(fixtures(definitions.stage))}\n`
  )
}

const [path] = process.argv.slice(2)

if (path) {
  let commit = PINNED_COMMIT
  try {
    commit = execFileSync('git', ['-C', path, 'rev-parse', 'HEAD']).toString().trim()
  } catch {}

  await generate(path, commit)
} else {
  const folder = await mkdtemp(join(tmpdir(), 'mql-specifications-'))
  try {
    execFileSync('git', ['clone', '--quiet', REPOSITORY, folder], { stdio: 'inherit' })
    execFileSync('git', ['-C', folder, 'checkout', '--quiet', PINNED_COMMIT], { stdio: 'inherit' })
    await generate(folder, PINNED_COMMIT)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

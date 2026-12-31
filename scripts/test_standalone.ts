/*
 * Installs the packed version of the package in an empty folder, without
 * AdonisJS, then compiles and runs "tests/standalone/app/main.ts"
 */
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'

const root = join(import.meta.dirname, '..')
const url =
  process.env.MONGO_URL ??
  `mongodb://localhost:${process.env.MONGO_PORT ?? 27018}/?directConnection=true`

/**
 * Entry points that must not need AdonisJS
 */
const entryPoints = [
  '',
  '/database',
  '/orm',
  '/schema',
  '/migration',
  '/seeders',
  '/factories',
  '/json_api',
  '/hybrid',
  '/mql',
  '/test_utils',
  '/vine',
]

const { devDependencies } = JSON.parse(await readFile(join(root, 'package.json'), 'utf-8'))
const versionOf = (name: string) => `${name}@${devDependencies[name]}`

const folder = await mkdtemp(join(tmpdir(), 'lucid-mongo-standalone-'))
const run = (command: string, args: string[], cwd = folder) =>
  execFileSync(command, args, {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, MONGO_URL: url },
  })

try {
  run('npm', ['pack', '--silent', '--pack-destination', folder], root)
  await cp(join(root, 'tests/standalone/app'), folder, { recursive: true })
  await writeFile(
    join(folder, 'package.json'),
    JSON.stringify({ name: 'standalone', private: true, type: 'module' })
  )
  await writeFile(
    join(folder, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'NodeNext',
        strict: true,
        experimentalDecorators: true,
        types: ['node'],
      },
      files: ['main.ts'],
    })
  )

  const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf-8'))
  run('npm', [
    'install',
    '--no-audit',
    '--no-fund',
    `./lucid-mongo-${version}.tgz`,
    // Needed by the types of VineJS
    '@types/json-schema',
    ...[
      'mongodb',
      'luxon',
      '@types/luxon',
      '@types/node',
      '@vinejs/vine',
      '@faker-js/faker',
      'typescript',
    ].map(versionOf),
  ])
  if (existsSync(join(folder, 'node_modules/@adonisjs'))) {
    throw new Error('AdonisJS has been installed with the package')
  }

  const imports = entryPoints.map((name) => `await import('lucid-mongo${name}')`).join('\n')
  run('node', ['--input-type=module', '--eval', imports])
  run('npx', ['tsc'])
  run('node', ['main.js'])
} finally {
  await rm(folder, { recursive: true, force: true })
}

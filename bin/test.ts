import { assert } from '@japa/assert'
import { fileSystem } from '@japa/file-system'
import { expectTypeOf } from '@japa/expect-type'
import { configure, processCLIArgs, run } from '@japa/runner'

processCLIArgs(process.argv.slice(2))
configure({
  files: ['tests/**/*.spec.ts'],
  plugins: [
    assert(),
    expectTypeOf(),
    fileSystem({ basePath: new URL(`../tests/tmp/${process.pid}/`, import.meta.url) }),
  ],
})

run()

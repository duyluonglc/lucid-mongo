# Testing

Use a database for tests, for example `MONGODB_URL=mongodb://localhost:27017/app_test` in
`.env.test`.

## Prepare the database

```ts
// tests/bootstrap.ts
import testUtils from '@adonisjs/core/services/test_utils'

export const runnerHooks = {
  setup: [() => testUtils.mongo().migrate()], // rolled back after the run
}
```

```ts
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'

test.group('Posts', (group) => {
  group.each.setup(() => testUtils.mongo().truncate())
})
```

| Method | Does |
| --- | --- |
| `truncate()` | runs `mongo:migrate`. Its cleanup deletes the documents and keeps indexes, validators and migration history |
| `migrate()` | runs `mongo:migrate`. Its cleanup runs `mongo:reset` |
| `seed()` | runs `mongo:seed` |
| `wipe()` | drops all collections and views of the database |

`testUtils.mongo('analytics')` selects a connection. `truncate`, `migrate` and `seed` need the
[`mongo:*` commands](migrations.md#commands), which `configure` registers.

## Assertions

```ts
// tests/bootstrap.ts
import app from '@adonisjs/core/services/app'
import { assert } from '@japa/assert'
import { pluginAdonisJS } from '@japa/plugin-adonisjs'
import type { Config } from '@japa/runner/types'
import { mongoAssertions } from 'lucid-mongo/plugins/japa'

export const plugins: Config['plugins'] = [assert(), pluginAdonisJS(app), mongoAssertions(app)]
```

```ts
import { test } from '@japa/runner'

test('create a post', async ({ mongo }) => {
  const post = await Post.create({ title: 'Hello' })

  await mongo.assertHas('posts', { title: 'Hello' })
  await mongo.assertHas('posts', { title: 'Hello' }, 1) // exact count
  await mongo.assertMissing('posts', { title: 'Bye' })
  await mongo.assertCount('posts', 1)
  await mongo.assertModelExists(post)

  await post.delete()
  await mongo.assertModelMissing(post)
  await mongo.assertEmpty('posts')

  await mongo.connection('analytics').assertEmpty('events')
})
```

The collection, field names and values are the ones of the database. A hex string does not match an
`ObjectId`.

## Factories

See [Model factories](factories.md).

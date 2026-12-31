# JSON:API

`toJsonApi` converts models to [JSON:API](https://jsonapi.org) documents. The relationships that have been
loaded are part of the document, and a resource appears once.

```ts
import type { HttpContext } from '@adonisjs/core/http'
import { JSON_API_MEDIA_TYPE, toJsonApi } from 'lucid-mongo/json_api'
import User from '#models/user'

export default class UsersController {
  async index({ request, response }: HttpContext) {
    const users = await User.query().preload('posts').paginate(request.input('page', 1))

    response.header('Content-Type', JSON_API_MEDIA_TYPE)
    return toJsonApi(users.baseUrl('/users'))
  }
}
```

It accepts a model, a list, `null`, and the pages of `paginate` and `cursorPaginate`. With `paginate`, the
links to the other pages are added.

```json
{
  "jsonapi": { "version": "1.1" },
  "data": [
    {
      "type": "users",
      "id": "64b7f0000000000000000001",
      "attributes": { "email": "an@example.com" },
      "relationships": {
        "posts": { "data": [{ "type": "posts", "id": "64b7f0000000000000000002" }] }
      }
    }
  ],
  "included": [
    { "type": "posts", "id": "64b7f0000000000000000002", "attributes": { "title": "Hello" } }
  ]
}
```

## Resources

- The type is the name of the collection. Change it with `static jsonApiType = 'people'` on the model.
- Attributes use their serialized name, `serializeAs: null` hides them, and computed properties are
  included. Embedded documents are attributes.
- Foreign keys are attributes too. JSON:API recommends hiding them, with `serializeAs: null`.
- `id` and `type` are reserved. An attribute with one of these names throws an error, so rename it:
  `@column({ serializeAs: 'kind' })`.
- [Relationships with Lucid](hybrid.md) are supported, in both directions.

## Options

```ts
toJsonApi(user, {
  fields: { users: ['fullName', 'posts'], posts: ['title'] },
  links: { self: '/users/1' },
  meta: { version: 1 },
  resourceLinks: ({ type, id }) => ({ self: `/${type}/${id}` }),
})
```

`fields` keeps the given attributes and relationships, by type of resource. Check the values when they
come from the request. The same goes for `include`: only preload the relationships that you allow.

## Errors

AdonisJS renders the errors as JSON:API when the client sends `Accept: application/vnd.api+json`,
validation errors included.

The API starter kit has a `force_json_response` middleware that replaces this header, so the errors are
regular JSON. Remove it from `start/kernel.ts`, or make it keep the header of JSON:API.

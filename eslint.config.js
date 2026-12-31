import { configPkg } from '@adonisjs/eslint-config'

export default configPkg(
  { ignores: ['build', 'coverage', 'tests/tmp'] },
  {
    files: ['tests/**/*.ts'],
    rules: { '@unicorn/no-await-expression-member': 'off' },
  }
)

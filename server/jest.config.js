/** @type {import('jest').Config} */
const tsJest = ['ts-jest', { tsconfig: { module: 'commonjs', esModuleInterop: true, target: 'ES2022', isolatedModules: true, allowJs: true } }];

module.exports = {
  testEnvironment: 'node',
  testMatch: ['<rootDir>/tests/**/*.test.ts'],
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  transform: {
    '^.+\\.ts$': tsJest,
    // sanitize-html depends on ESM-only htmlparser2 v10; transpile it for Jest
    '^.+\\.js$': tsJest,
  },
  transformIgnorePatterns: ['/node_modules/(?!(sanitize-html|htmlparser2|entities|domhandler|domutils|dom-serializer|domelementtype)/)'],
  testTimeout: 60000,
  maxWorkers: 1,
};

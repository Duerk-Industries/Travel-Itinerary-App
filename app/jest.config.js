/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  maxWorkers: 2,

  // All test files are in the 'tests' directory, relative to this config file.
  roots: ['<rootDir>/tests'],

  // Look for .test.ts and .test.tsx files within the roots.
  testMatch: ['<rootDir>/tests/**/*.test.ts', '<rootDir>/tests/**/*.test.tsx'],

  // Ignore the e2e directory to prevent conflicts with Playwright.
  testPathIgnorePatterns: ['/node_modules/', '/e2e/'],

  transform: {
    '^.+\\.(ts|tsx|js|jsx)$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.jest.json' }],
  },

  moduleNameMapper: {
    '\\.(png|jpe?g|gif|webp|svg)$': '<rootDir>/tests/__mocks__/fileMock.js',
    '^canvas$': '<rootDir>/tests/__mocks__/canvas.ts',
    '^@react-native-async-storage/async-storage$': '<rootDir>/tests/__mocks__/@react-native-async-storage/async-storage.ts',
    '^@react-native-community/datetimepicker$': '<rootDir>/tests/__mocks__/@react-native-community/datetimepicker.ts',
    '^@react-navigation/native$': '<rootDir>/tests/__mocks__/@react-navigation/native.ts',
    '^@react-navigation/native-stack$': '<rootDir>/tests/__mocks__/@react-navigation/native-stack.ts',
    '^react-native-safe-area-context$': '<rootDir>/tests/__mocks__/react-native-safe-area-context.ts',
    '^socket\\.io-client$': '<rootDir>/tests/__mocks__/socket.io-client.ts',
    '^react-native-svg$': '<rootDir>/tests/__mocks__/react-native-svg.ts',
    '^@expo/metro-runtime$': '<rootDir>/tests/__mocks__/@expo/metro-runtime.ts',
    '^expo-crypto$': '<rootDir>/tests/__mocks__/expo-crypto.ts',
    '^expo-secure-store$': '<rootDir>/tests/__mocks__/expo-secure-store.ts',
    '^expo-image-picker$': '<rootDir>/tests/__mocks__/expo-image-picker.ts',
    '^expo-local-authentication$': '<rootDir>/tests/__mocks__/expo-local-authentication.ts',
    '^expo-network$': '<rootDir>/tests/__mocks__/expo-network.ts',
    '^expo-document-picker$': '<rootDir>/tests/__mocks__/expo-document-picker.ts',
    '^expo-video$': '<rootDir>/tests/__mocks__/expo-video.ts',
    '^expo-audio$': '<rootDir>/tests/__mocks__/expo-audio.ts',
    '^expo-share-intent$': '<rootDir>/tests/__mocks__/expo-share-intent.ts',
    '^@10play/tentap-editor$': '<rootDir>/tests/__mocks__/@10play/tentap-editor.ts',
    '^expo-linear-gradient$': '<rootDir>/tests/__mocks__/expo-linear-gradient.ts',
    '^@expo-google-fonts/fraunces$': '<rootDir>/tests/__mocks__/@expo-google-fonts/fraunces.ts',
  },

  // A setup file that runs before each test.
  setupFilesAfterEnv: ['<rootDir>/tests/setupTests.ts'],
};

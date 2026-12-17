const path = require('node:path');

// Package configs also run standalone, where maxWorkers is valid. When composed
// here, worker limits belong only to this root configuration.
const { maxWorkers: serverMaxWorkers, ...serverConfig } = require('./server/jest.config.js');
const { maxWorkers: appMaxWorkers, ...appConfig } = require('./app/jest.config.js');

/** @type {import('jest').Config} */
module.exports = {
  maxWorkers: serverMaxWorkers,
  projects: [
    serverConfig,
    { ...appConfig, rootDir: path.join(__dirname, 'app') },
  ],
};

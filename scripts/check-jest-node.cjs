// The project requires Node 24.9+, including Jest's VM loader for require(esm).
module.exports = function checkJestNode() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 24 || (major === 24 && minor < 9)) {
    throw new Error(
      `Server tests require Node 24.9+ for Jest require(esm); found ${process.versions.node}. ` +
      'Use the Node version in .nvmrc and run npm --prefix server test (which enables --experimental-vm-modules).',
    );
  }
};

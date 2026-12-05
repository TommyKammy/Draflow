// Packed manifests list dependencies in a fixed order. pnpm replaces `workspace:` ranges as
// each workspace package resolves, so without this the order, and with it the tarball's
// bytes, could change from one `pnpm pack` to the next.
function sorted(map) {
  return map && Object.fromEntries(Object.entries(map).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

module.exports = {
  hooks: {
    beforePacking(pkg) {
      for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
        if (pkg[field]) pkg[field] = sorted(pkg[field]);
      }
      return pkg;
    },
  },
};

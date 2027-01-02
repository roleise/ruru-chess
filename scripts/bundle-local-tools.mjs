import fs from 'node:fs';
import path from 'node:path';

// Only the embedded tools and the book reader are required by the desktop server.
export function bundleLocalTools(root, app) {
  const files = [
    'scripts/bundle-local-tools.mjs',
    'private-mcp/package.json', 'private-mcp/package-lock.json',
    'private-mcp/mcp', 'private-mcp/src/core', 'private-mcp/src/data', 'private-mcp/src/server',
    'private-mcp/node_modules',
  ];
  for (const file of files) {
    const from = path.join(root, file);
    if (!fs.existsSync(from)) throw new Error('Run npm ci in private-mcp and private-mcp/mcp first.');
    fs.cpSync(from, path.join(app, file), {
      recursive: true,
      filter: entry => !['.bin', '.package-lock.json', '.DS_Store'].includes(path.basename(entry)),
    });
  }
}

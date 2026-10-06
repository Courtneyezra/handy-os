/**
 * The dependency-boundary lint rule. The rule's data is boundaries.config.mjs; this file is only
 * the reading of it.
 *
 * For every import in a file that belongs to a workspace package it refuses:
 *   - a workspace package the importing package may not import
 *   - a path into another package that is not one of that package's declared exports
 *   - a relative path that leaves the importing package
 *   - a node builtin, in a package that is declared to do no IO
 */
import fs from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { PACKAGES, SCOPE } from '../../boundaries.config.mjs';

export const ROOT = path.resolve(import.meta.dirname, '../..');

const inside = (dir, file) => file === dir || file.startsWith(dir + path.sep);
const ownerOf = (file) => Object.entries(PACKAGES).find(([, p]) => inside(path.join(ROOT, p.dir), file));

const exportsCache = new Map();
/** The subpaths a package declares in its package.json `exports`: "." and any "./x". */
function declaredExports(name) {
  if (!exportsCache.has(name)) {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, PACKAGES[name].dir, 'package.json'), 'utf8'));
    const declared = typeof manifest.exports === 'string' ? ['.'] : Object.keys(manifest.exports ?? {});
    exportsCache.set(name, new Set(declared));
  }
  return exportsCache.get(name);
}

/** Why `file` may not import `specifier`, in words; null when it may. `file` is an absolute path. */
export function checkImport(file, specifier) {
  const owner = ownerOf(file);
  if (!owner) return null;
  const [name, pkg] = owner;
  const packageDir = path.join(ROOT, pkg.dir);

  if (specifier.startsWith('.')) {
    const target = path.resolve(path.dirname(file), specifier);
    if (inside(packageDir, target)) return null;
    return `'${specifier}' leaves ${pkg.dir}. Import another package by its name, through its declared exports.`;
  }

  if (pkg.noNodeBuiltins && (specifier.startsWith('node:') || builtinModules.includes(specifier))) {
    return `${SCOPE}/${name} does no IO, so it imports no node builtin ('${specifier}').`;
  }

  if (specifier !== SCOPE && !specifier.startsWith(`${SCOPE}/`)) return null;
  const [, target, ...rest] = specifier.split('/');
  if (!target || !Object.hasOwn(PACKAGES, target))
    return `'${specifier}' is not a workspace package (boundaries.config.mjs).`;
  if (target === name) return `'${specifier}' is this package: import its own files by relative path.`;
  if (!pkg.mayImport.includes(target)) {
    const allowed = pkg.mayImport.length ? pkg.mayImport.join(', ') : 'nothing';
    return `${SCOPE}/${name} may not import ${SCOPE}/${target}. It may import: ${allowed} (boundaries.config.mjs).`;
  }
  const subpath = rest.length ? `./${rest.join('/')}` : '.';
  if (!declaredExports(target).has(subpath)) {
    return `'${specifier}' reaches inside ${SCOPE}/${target}. Import what its package.json exports: ${[...declaredExports(target)].join(', ')}.`;
  }
  return null;
}

/** @type {import('eslint').Rule.RuleModule} */
export const boundaries = {
  meta: {
    type: 'problem',
    docs: { description: 'hold every import to the module map in boundaries.config.mjs' },
    schema: [],
    messages: { refused: '{{why}}' },
  },
  create(context) {
    const check = (source) => {
      if (!source || typeof source.value !== 'string') return;
      const why = checkImport(context.filename, source.value);
      if (why) context.report({ node: source, messageId: 'refused', data: { why } });
    };
    return {
      ImportDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
    };
  },
};

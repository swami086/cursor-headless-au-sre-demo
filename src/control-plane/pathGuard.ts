import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { resolve, relative, sep } from 'node:path';

const READ_PREFIXES = [
  'infra/',
  'scenarios/',
  'policies/',
  'agents/packed/',
] as const;

const MCP_ALLOWLIST = 'config/mcp-allowlist.json';

function rejectTraversal(segments: readonly string[]): void {
  if (segments.some((segment) => segment === '..')) {
    throw new Error('path traversal rejected');
  }
}

function rejectSensitiveSubstrings(normalized: string): void {
  if (normalized.includes('.tfstate') || normalized.includes('.orbit/graph.duckdb')) {
    throw new Error('path contains forbidden resource marker');
  }
}

function symlinkFreePath(absolutePath: string, demoRoot: string): string {
  const rootReal = realpathSync(demoRoot);
  const parts = absolutePath.startsWith(rootReal)
    ? absolutePath.slice(rootReal.length).split(sep).filter(Boolean)
  : relative(rootReal, absolutePath).split(sep).filter(Boolean);
  rejectTraversal(parts);
  let cursor = rootReal;
  for (const part of parts) {
    cursor = resolve(cursor, part);
    const stat = lstatSync(cursor);
    if (stat.isSymbolicLink()) {
      throw new Error('symlink segment rejected');
    }
  }
  const real = realpathSync(cursor);
  if (!real.startsWith(rootReal + sep) && real !== rootReal) {
    throw new Error('path resolves outside demo root');
  }
  return real;
}

function posixRel(demoRoot: string, absolute: string): string {
  const rel = relative(demoRoot, absolute).split(sep).join('/');
  rejectTraversal(rel.split('/'));
  return rel;
}

function allowsRead(relPosix: string): boolean {
  if (relPosix === MCP_ALLOWLIST) return true;
  return READ_PREFIXES.some((prefix) => relPosix.startsWith(prefix));
}

function allowsWrite(relPosix: string, realPath: string): boolean {
  if (!relPosix.startsWith('infra/') || !relPosix.endsWith('.tf')) return false;
  const base = relPosix.slice('infra/'.length);
  if (!/^[\w./-]+\.tf$/.test(base) || base.includes('..')) return false;
  return existsSync(realPath);
}

/** Resolve and enforce demo-root containment for YAML reads and infra/*.tf writes. */
export function assertSafeWorkspacePath(
  filePath: string,
  demoRoot: string,
  mode: 'read' | 'write',
): string {
  const root = resolve(demoRoot);
  const absolute = resolve(root, filePath);
  const real = symlinkFreePath(absolute, root);
  const rel = posixRel(root, real);
  rejectSensitiveSubstrings(rel);
  if (mode === 'read') {
    if (!allowsRead(rel)) throw new Error(`read denied for ${rel}`);
  } else if (!allowsWrite(rel, real)) {
    throw new Error(`write denied for ${rel}`);
  }
  return real;
}

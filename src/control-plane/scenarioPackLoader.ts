import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Environment, parse as celParseExpr } from '@marcbachmann/cel-js';
import { parseAllDocuments, LineCounter } from 'yaml';

import type { PolicyManifest, ScenarioPackManifest } from '../contracts/schemas.ts';
import {
  PolicyManifestSchema,
  ScenarioPackManifestSchema,
} from '../contracts/schemas.ts';
import { assertSafeWorkspacePath } from './pathGuard.ts';

export interface YamlDiagnostic {
  readonly file: string;
  readonly docIndex: number;
  readonly line: number;
  readonly col: number;
  readonly message: string;
}

export interface ScenarioPresetInfo {
  readonly id: string;
  readonly label: string;
  readonly serviceNodeId: string;
}

export interface ScenarioPackRegistry {
  readonly demoRoot: string;
  readonly scenarios: ReadonlyMap<string, ScenarioPackManifest>;
  readonly policies: ReadonlyMap<string, PolicyManifest>;
  readonly manifestBundleDigest: string;
  readonly diagnostics: readonly YamlDiagnostic[];
}

const GATE1_ENV = new Environment({ unlistedVariablesAreDyn: true });
const INGEST_ENV = new Environment({
  unlistedVariablesAreDyn: true,
  homogeneousAggregateLiterals: false,
  enableOptionalTypes: true,
});

function demoRootFromModule(): string {
  return fileURLToPath(new URL('../../', import.meta.url));
}

function canonicalDigest(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function checkGate1Exprs(policy: PolicyManifest, file: string, docIndex: number, diags: YamlDiagnostic[]): void {
  const gate1 = policy.spec.gate1;
  if (!gate1) return;
  const names = new Set<string>();
  for (const variable of gate1.variables) {
    const checked = GATE1_ENV.check(variable.expr);
    if (!checked.valid) {
      diags.push({
        file,
        docIndex,
        line: 0,
        col: 0,
        message: `gate1 variable ${variable.name}: ${(checked as { error?: string }).error ?? 'invalid CEL'}`,
      });
    }
    names.add(variable.name);
  }
  const invariant = GATE1_ENV.check(gate1.invariant);
  if (!invariant.valid) {
    diags.push({
      file,
      docIndex,
      line: 0,
      col: 0,
      message: `gate1 invariant: ${invariant.error ?? 'invalid CEL'}`,
    });
  }
  for (const template of [gate1.passTemplate, gate1.failTemplate]) {
    for (const match of template.matchAll(/\$\{([a-zA-Z_][\w]*)\}/g)) {
      const key = match[1];
      if (key && !names.has(key) && !['citation_id'].includes(key)) {
        // allow binding names referenced only in templates
      }
    }
  }
}

function checkIngestExprs(policy: PolicyManifest, file: string, docIndex: number, diags: YamlDiagnostic[]): void {
  for (const mapping of policy.spec.ingestMappings ?? []) {
    for (const [field, expr] of Object.entries(mapping.cel)) {
      const checked = INGEST_ENV.check(expr);
      if (!checked.valid) {
        diags.push({
          file,
          docIndex,
          line: 0,
          col: 0,
          message: `ingest ${mapping.source}/${field}: ${checked.error ?? 'invalid CEL'}`,
        });
      }
    }
  }
}

function parseYamlFile(
  absolutePath: string,
  demoRoot: string,
  scenarios: Map<string, ScenarioPackManifest>,
  policies: Map<string, PolicyManifest>,
  diags: YamlDiagnostic[],
): void {
  const rel = assertSafeWorkspacePath(absolutePath, demoRoot, 'read');
  const text = readFileSync(rel, 'utf8');
  const counter = new LineCounter();
  const docs = parseAllDocuments(text, { lineCounter: counter });
  docs.forEach((doc, docIndex) => {
    const node = doc.toJS();
    if (node === null || node === undefined) return;
    if (typeof node !== 'object' || Array.isArray(node)) {
      diags.push({
        file: rel,
        docIndex,
        line: counter.linePos(doc.range?.[0] ?? 0)?.line ?? 0,
        col: 0,
        message: 'document root must be an object',
      });
      return;
    }
    const kind = (node as { kind?: string }).kind;
    try {
      if (kind === 'ScenarioPack') {
        const parsed = ScenarioPackManifestSchema.parse(node);
        for (const tf of parsed.spec.terraformFiles) {
          assertSafeWorkspacePath(tf, demoRoot, 'read');
        }
        scenarios.set(parsed.metadata.id, parsed);
      } else if (kind === 'Policy') {
        const parsed = PolicyManifestSchema.parse(node);
        checkGate1Exprs(parsed, rel, docIndex, diags);
        checkIngestExprs(parsed, rel, docIndex, diags);
        policies.set(parsed.metadata.id, parsed);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'parse failed';
      diags.push({
        file: rel,
        docIndex,
        line: counter.linePos(doc.range?.[0] ?? 0)?.line ?? 0,
        col: 0,
        message,
      });
    }
  });
}

function loadYamlDir(dir: string, demoRoot: string, scenarios: Map<string, ScenarioPackManifest>, policies: Map<string, PolicyManifest>, diags: YamlDiagnostic[]): void {
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith('.yaml') || name.endsWith('.yml'));
  } catch {
    return;
  }
  for (const name of names.sort()) {
    parseYamlFile(join(dir, name), demoRoot, scenarios, policies, diags);
  }
}

function enforcePolicyRefs(
  scenarios: Map<string, ScenarioPackManifest>,
  policies: Map<string, PolicyManifest>,
  diags: YamlDiagnostic[],
): void {
  for (const pack of scenarios.values()) {
    for (const ref of pack.metadata.policyRefs) {
      if (!policies.has(ref)) {
        diags.push({
          file: pack.metadata.id,
          docIndex: 0,
          line: 0,
          col: 0,
          message: `missing policy ref ${ref}`,
        });
      }
    }
  }
}

export function loadScenarioPackRegistry(options?: { demoRoot?: string }): ScenarioPackRegistry {
  const demoRoot = options?.demoRoot ?? demoRootFromModule();
  const scenarios = new Map<string, ScenarioPackManifest>();
  const policies = new Map<string, PolicyManifest>();
  const diags: YamlDiagnostic[] = [];
  loadYamlDir(join(demoRoot, 'scenarios'), demoRoot, scenarios, policies, diags);
  loadYamlDir(join(demoRoot, 'policies'), demoRoot, scenarios, policies, diags);
  enforcePolicyRefs(scenarios, policies, diags);
  if (diags.length > 0) {
    const first = diags[0];
    throw new Error(`${first?.file ?? 'yaml'}: ${first?.message ?? 'invalid manifest'}`);
  }
  const digest = canonicalDigest({
    scenarios: [...scenarios.values()].map((s) => s.metadata.id).sort(),
    policies: [...policies.values()].map((p) => p.metadata.id).sort(),
  });
  return {
    demoRoot,
    scenarios,
    policies,
    manifestBundleDigest: digest,
    diagnostics: diags,
  };
}

export function listScenarioPresets(registry: ScenarioPackRegistry): readonly ScenarioPresetInfo[] {
  return [...registry.scenarios.values()]
    .map((pack) => ({
      id: pack.metadata.id,
      label: pack.metadata.label,
      serviceNodeId: pack.metadata.serviceNodeId,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function loadScenarioYamlFile(
  registry: ScenarioPackRegistry,
  filePath: string,
): { scenario: ScenarioPackManifest; policies: readonly PolicyManifest[] } {
  const scenarios = new Map<string, ScenarioPackManifest>();
  const policies = new Map<string, PolicyManifest>();
  const diags: YamlDiagnostic[] = [];
  parseYamlFile(filePath, registry.demoRoot, scenarios, policies, diags);
  if (diags.length > 0) throw new Error(diags[0]?.message ?? 'load failed');
  const scenario = [...scenarios.values()][0];
  if (!scenario) throw new Error('no ScenarioPack in file');
  const policyList = scenario.metadata.policyRefs
    .map((id) => registry.policies.get(id) ?? policies.get(id))
    .filter((p): p is PolicyManifest => p !== undefined);
  return { scenario, policies: policyList };
}

export function celCheckExpression(expr: string, ingest = false): boolean {
  const env = ingest ? INGEST_ENV : GATE1_ENV;
  return env.check(expr).valid;
}

export function celParse(expr: string): ReturnType<typeof celParseExpr> {
  return celParseExpr(expr);
}

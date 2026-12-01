import { createHash } from 'node:crypto';

export interface CredentialAttestation {
  readonly credential_realm: 'simulated_zero_cluster_creds';
  readonly attested_at: string;
  readonly signature_alg: 'sha256';
  readonly signature: string;
}

export class ZeroClusterCredentialError extends Error {
  readonly violations: readonly string[];

  constructor(violations: readonly string[]) {
    super(`refusing to boot: ${violations.join('; ')}`);
    this.name = 'ZeroClusterCredentialError';
    this.violations = violations;
  }
}

const EXACT_DENY = new Set([
  'KUBECONFIG',
  'KUBE_CONFIG',
  'KUBECONFIG_PATH',
  'KUBE_TOKEN',
  'KUBERNETES_TOKEN',
  'KUBERNETES_SERVICE_ACCOUNT_TOKEN',
  'K8S_TOKEN',
  'CLUSTER_ADMIN_TOKEN',
  'CLUSTER_MUTATION_TOKEN',
  'CLUSTER_WRITE_TOKEN',
]);

function deniedEnvKey(key: string): boolean {
  const upper = key.toUpperCase();
  if (upper === 'TF_TOKEN' || upper.startsWith('TF_TOKEN_')) return true;
  if (EXACT_DENY.has(upper)) return true;
  return /^(KUBE|KUBERNETES|K8S|CLUSTER)_(TOKEN|SECRET|CREDENTIALS|CONFIG)$/.test(upper);
}

function referencesHostOrbitGraph(value: string): boolean {
  const normalized = value.replace(/\\/g, '/').toLowerCase();
  return normalized.includes('.orbit/graph.duckdb');
}

function present(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * Scans env strings only. Does not open `~/.orbit/graph.duckdb` or any other path.
 * ADC (`GOOGLE_APPLICATION_CREDENTIALS`) is allowed: Vertex and Firestore need it.
 */
export function assertZeroClusterCredentials(
  env: NodeJS.ProcessEnv,
  now: () => Date = () => new Date(),
): CredentialAttestation {
  const violations: string[] = [];
  const keys = Object.keys(env).sort();
  for (const key of keys) {
    const value = env[key];
    if (!present(value)) continue;
    if (deniedEnvKey(key)) violations.push(key);
    if (referencesHostOrbitGraph(value)) {
      violations.push(`${key} references ~/.orbit/graph.duckdb`);
    }
  }
  if (violations.length > 0) throw new ZeroClusterCredentialError(violations);
  const attested_at = now().toISOString();
  const signature = sha256Hex(
    ['simulated_zero_cluster_creds', attested_at, keys.join('\n')].join('\n'),
  );
  return {
    credential_realm: 'simulated_zero_cluster_creds',
    attested_at,
    signature_alg: 'sha256',
    signature,
  };
}

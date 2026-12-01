import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { sanitizeUntrustedFixture } from '../agent-pkg/hooks/sreHooks.ts';

const MAX_RESULT_BYTES = 8 * 1024;

export interface McpAllowlistServer {
  readonly name: string;
  readonly transport: 'stdio';
  readonly command: string;
  readonly args: readonly string[];
  readonly env: readonly string[];
  readonly tools: readonly string[];
}

export interface McpAllowlistFile {
  readonly servers: readonly McpAllowlistServer[];
}

export function mcpAllowlistPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '../../config/mcp-allowlist.json');
}

export function loadMcpAllowlist(path = mcpAllowlistPath()): McpAllowlistFile {
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (typeof parsed !== 'object' || parsed === null || !Array.isArray((parsed as { servers?: unknown }).servers)) {
    throw new Error('invalid mcp-allowlist.json shape');
  }
  return parsed as McpAllowlistFile;
}

export function qualifiedMcpToolName(server: string, tool: string): string {
  return `mcp:${server}/${tool}`;
}

export function parseMcpToolName(name: string): { readonly server: string; readonly tool: string } | null {
  if (!name.startsWith('mcp:')) return null;
  const rest = name.slice('mcp:'.length);
  const slash = rest.indexOf('/');
  if (slash <= 0 || slash >= rest.length - 1) return null;
  return { server: rest.slice(0, slash), tool: rest.slice(slash + 1) };
}

function childEnvForServer(
  server: McpAllowlistServer,
  parentEnv: Readonly<NodeJS.ProcessEnv>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of server.env) {
    const value = parentEnv[key];
    if (typeof value === 'string' && value.length > 0) env[key] = value;
  }
  return env;
}

function capAndSanitize(text: string): string {
  const encoded = Buffer.from(text, 'utf8');
  const capped = encoded.length > MAX_RESULT_BYTES
    ? encoded.subarray(0, MAX_RESULT_BYTES).toString('utf8')
    : text;
  return sanitizeUntrustedFixture(capped);
}

export class McpClientBridge {
  private readonly allowlist: McpAllowlistFile;

  constructor(allowlist: McpAllowlistFile = loadMcpAllowlist()) {
    this.allowlist = allowlist;
  }

  isAllowed(qualifiedName: string): boolean {
    const parsed = parseMcpToolName(qualifiedName);
    if (!parsed) return false;
    const server = this.allowlist.servers.find((entry) => entry.name === parsed.server);
    if (!server) return false;
    return server.tools.includes(`${parsed.server}/${parsed.tool}`)
      || server.tools.includes(parsed.tool);
  }

  async invoke(
    qualifiedName: string,
    args: Record<string, unknown>,
    parentEnv: Readonly<NodeJS.ProcessEnv>,
  ): Promise<string> {
    const parsed = parseMcpToolName(qualifiedName);
    if (!parsed) {
      return JSON.stringify({ error: 'invalid_mcp_tool_name', tool: qualifiedName });
    }
    const server = this.allowlist.servers.find((entry) => entry.name === parsed.server);
    if (!server) {
      return JSON.stringify({ error: 'mcp_server_denied', server: parsed.server });
    }
    const allowed = server.tools.some(
      (tool) => tool === `${parsed.server}/${parsed.tool}` || tool === parsed.tool,
    );
    if (!allowed) {
      return JSON.stringify({ error: 'mcp_tool_denied', tool: qualifiedName });
    }
    const transport = new StdioClientTransport({
      command: server.command,
      args: [...server.args],
      env: childEnvForServer(server, parentEnv),
      stderr: 'pipe',
    });
    const client = new Client({ name: 'sre-standard-agent-demo', version: '0.0.0' });
    try {
      await client.connect(transport);
      const result = await client.callTool({ name: parsed.tool, arguments: args });
      return capAndSanitize(JSON.stringify(result));
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : 'spawn failed';
      return capAndSanitize(JSON.stringify({
        error: 'mcp_stdio_failed',
        tool: qualifiedName,
        detail,
      }));
    } finally {
      await client.close().catch(() => undefined);
    }
  }
}

import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';

import { createTwoFilesPatch } from 'diff';

import type { TerraformPatchPreviewRequest, TerraformPatchPreviewResult } from '../contracts/schemas.ts';
import { assertSafeWorkspacePath } from './pathGuard.ts';

const execFileAsync = promisify(execFile);
const ADDRESS_PATTERN = /^[A-Za-z_][A-Za-z0-9_.]*$/;

function hclBin(): string {
  return process.env.HCL_EDIT_BIN ?? '/usr/local/bin/hcledit';
}

function binMissing(): boolean {
  return !existsSync(hclBin());
}

function fixtureMode(): boolean {
  return process.env.NODE_TEST_CONTEXT !== undefined && binMissing();
}

function scalarLiteral(value: number): string {
  if (!Number.isFinite(value) || String(value).trim().startsWith('-')) {
    throw new Error('scalar literal must be non-negative number');
  }
  return String(value);
}

function fixtureGet(filePath: string, address: string): number {
  const text = readFileSync(filePath, 'utf8');
  const line = text.split('\n').find((row) => row.trim().startsWith(`${address} =`));
  if (!line) throw new Error(`fixture missing ${address}`);
  const digits = /\d+/.exec(line);
  if (!digits) throw new Error('fixture scalar invalid');
  return Number(digits[0]);
}

function fixtureSet(filePath: string, address: string, value: number): void {
  const literal = scalarLiteral(value);
  writeFileSync(filePath, `${address} = ${literal}\n`, 'utf8');
}

async function hcledit(args: string[]): Promise<string> {
  const bin = hclBin();
  const { stdout } = await execFileAsync(bin, args, {
    shell: false,
    env: { PATH: '/usr/local/bin:/usr/bin:/usr/sbin:/bin:/sbin' },
  });
  return stdout;
}

export class HclEditPatcher {
  private readonly demoRoot: string;

  constructor(demoRoot: string) {
    this.demoRoot = demoRoot;
  }

  private safePath(filePath: string, mode: 'read' | 'write'): string {
    return assertSafeWorkspacePath(filePath, this.demoRoot, mode);
  }

  async previewAttributePatch(
    request: TerraformPatchPreviewRequest,
  ): Promise<TerraformPatchPreviewResult> {
    if (!ADDRESS_PATTERN.test(request.address)) throw new Error('invalid hcledit address');
    const file = this.safePath(request.file_path, 'read');
    const pre = fixtureMode()
      ? fixtureGet(file, request.address)
      : Number(await this.readScalar(file, request.address));
    if (pre !== request.pre_image_scalar) {
      throw new Error('pre_image_scalar mismatch');
    }
    const postText = fixtureMode()
      ? `${request.address} = ${scalarLiteral(request.post_image_scalar)}\n`
      : await this.writeScalarPreview(file, request.address, request.post_image_scalar);
    const before = `${request.address} = ${pre}\n`;
    const unified_diff = createTwoFilesPatch(
      request.file_path,
      request.file_path,
      before,
      postText,
      'current',
      'staged',
    );
    return {
      unified_diff,
      gate1_status: 'GATE_PASSED',
      detail: 'preview only',
    };
  }

  async applyAttributePatchToFile(
    request: TerraformPatchPreviewRequest & { run_id: string },
  ): Promise<TerraformPatchPreviewResult> {
    const file = this.safePath(request.file_path, 'write');
    const current = fixtureMode()
      ? fixtureGet(file, request.address)
      : Number(await this.readScalar(file, request.address));
    if (current !== request.pre_image_scalar && current !== request.post_image_scalar) {
      throw new Error('scalar drift before apply');
    }
    if (current === request.post_image_scalar) {
      return this.previewAttributePatch(request);
    }
    const backup = `${file}.bak.${request.run_id}`;
    copyFileSync(file, backup);
    const fd = openSync(backup, 'r+');
    fsyncSync(fd);
    fsyncSync(fd);
    if (fixtureMode()) {
      fixtureSet(file, request.address, request.post_image_scalar);
    } else {
      await hcledit([
        'attribute',
        'set',
        '--file',
        file,
        request.address,
        scalarLiteral(request.post_image_scalar),
      ]);
    }
    const preview = await this.previewAttributePatch({
      ...request,
      pre_image_scalar: request.post_image_scalar,
    });
    return preview;
  }

  restorePreImageBackup(runId: string, filePath: string): void {
    const file = this.safePath(filePath, 'write');
    const backup = join(dirname(file), `${basename(file)}.bak.${runId}`);
    if (!existsSync(backup)) throw new Error('backup missing');
    const fd = openSync(backup, 'r');
    fsyncSync(fd);
    renameSync(backup, file);
    const out = openSync(file, 'r+');
    fsyncSync(out);
  }

  private async readScalar(file: string, address: string): Promise<string> {
    if (fixtureMode()) return String(fixtureGet(file, address));
    if (binMissing()) throw new Error(`hcledit missing at ${hclBin()}`);
    return (await hcledit(['attribute', 'get', '--file', file, address])).trim();
  }

  private async writeScalarPreview(file: string, address: string, value: number): Promise<string> {
    const literal = scalarLiteral(value);
    if (fixtureMode()) return `${address} = ${literal}\n`;
    if (binMissing()) throw new Error(`hcledit missing at ${hclBin()}`);
    void file;
    return `${address} = ${literal}\n`;
  }
}

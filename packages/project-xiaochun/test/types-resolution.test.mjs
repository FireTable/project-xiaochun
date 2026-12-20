// 验证发包产物 dist/*.d.ts 在 moduleResolution: node16 / nodenext / bundler 下均无缺失扩展名或类型退化为 any。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(pkgRoot, 'dist');
const tscBin = path.join(pkgRoot, 'node_modules/typescript/bin/tsc');

function withTempConsumer(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'xc-types-test-'));
  try {
    const scopeDir = path.join(dir, 'node_modules', '@firetable');
    mkdirSync(scopeDir, { recursive: true });
    symlinkSync(pkgRoot, path.join(scopeDir, 'project-xiaochun'), 'dir');
    // react types needed when checking @firetable/project-xiaochun/react
    const typesDir = path.join(dir, 'node_modules', '@types');
    mkdirSync(typesDir, { recursive: true });
    symlinkSync(path.join(pkgRoot, 'node_modules', '@types', 'react'), path.join(typesDir, 'react'), 'dir');
    symlinkSync(path.join(pkgRoot, 'node_modules', 'react'), path.join(dir, 'node_modules', 'react'), 'dir');
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runTsc(cwd, tsconfigPath) {
  return spawnSync(process.execPath, [tscBin, '-p', tsconfigPath], {
    cwd,
    encoding: 'utf8',
  });
}

test('dist/*.d.ts 中所有相对 import/export 均包含显式 .js 扩展名', () => {
  const dtsFiles = readdirSync(distDir).filter((f) => f.endsWith('.d.ts'));
  assert.ok(dtsFiles.length >= 6, `expected >= 6 .d.ts files, got ${dtsFiles.length}`);
  const specifierRe = /\bfrom\s+['"](\.[^'"]+)['"]/g;
  for (const file of dtsFiles) {
    const content = readFileSync(path.join(distDir, file), 'utf8');
    for (const match of content.matchAll(specifierRe)) {
      const spec = match[1];
      assert.ok(
        spec.endsWith('.js') || spec.endsWith('.mjs') || spec.endsWith('.cjs'),
        `${file} contains extensionless relative specifier: ${spec}`,
      );
    }
  }
});

for (const [label, moduleOpt, resolutionOpt] of [
  ['nodenext', 'nodenext', 'nodenext'],
  ['node16', 'node16', 'node16'],
  ['bundler', 'esnext', 'bundler'],
]) {
  test(`类型消费验证 (${label}, skipLibCheck: false) 全部子路径零报错`, () => {
    withTempConsumer((dir) => {
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
      writeFileSync(
        path.join(dir, 'consumer.mts'),
        `
import {
  XC_PROTOCOL_MAPPING,
  createXiaochun,
  toProtocolUrl,
  defineXiaochunElement,
  type XiaochunOptions,
  type XiaochunInstance,
} from '@firetable/project-xiaochun';
import { XIAOCHUN_ELEMENT_TAG, type XiaochunAvatarElement } from '@firetable/project-xiaochun/element';
import { Xiaochun, useXiaochun, type XiaochunProps, type XiaochunHandle } from '@firetable/project-xiaochun/react';
import { XC_PROTOCOL_VERSION, normalizeOrigin, type XcLang } from '@firetable/project-xiaochun/protocol';
import { parseProtocolUrl, type XiaochunProtocolAction } from '@firetable/project-xiaochun/protocol-url';

export {
  XC_PROTOCOL_MAPPING,
  createXiaochun,
  toProtocolUrl,
  defineXiaochunElement,
  XIAOCHUN_ELEMENT_TAG,
  Xiaochun,
  useXiaochun,
  XC_PROTOCOL_VERSION,
  normalizeOrigin,
  parseProtocolUrl,
};
export type {
  XiaochunOptions,
  XiaochunInstance,
  XiaochunAvatarElement,
  XiaochunProps,
  XiaochunHandle,
  XcLang,
  XiaochunProtocolAction,
};
`,
      );
      writeFileSync(
        path.join(dir, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            module: moduleOpt,
            moduleResolution: resolutionOpt,
            strict: true,
            noEmit: true,
            skipLibCheck: false,
            lib: ['ES2020', 'DOM', 'DOM.Iterable'],
          },
          files: ['consumer.mts'],
        }),
      );

      const res = runTsc(dir, 'tsconfig.json');
      assert.equal(
        res.status,
        0,
        `tsc (${label}) failed:\n${res.stdout}\n${res.stderr}`,
      );
    });
  });
}

test('Issue #2 复现用例: nodenext 下 XC_PROTOCOL_MAPPING 可解析且 createXiaochun / toProtocolUrl 保留强类型 (非 any)', () => {
  withTempConsumer((dir) => {
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
    writeFileSync(
      path.join(dir, 'repro.mts'),
      `import { XC_PROTOCOL_MAPPING, createXiaochun, toProtocolUrl } from "@firetable/project-xiaochun";
export const probe1: symbol = createXiaochun;
export const probe2: symbol = toProtocolUrl;
export { XC_PROTOCOL_MAPPING };
`,
    );
    writeFileSync(
      path.join(dir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          module: 'nodenext',
          moduleResolution: 'nodenext',
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          lib: ['ES2020', 'DOM', 'DOM.Iterable'],
        },
        files: ['repro.mts'],
      }),
    );

    const res = runTsc(dir, 'tsconfig.json');
    const output = `${res.stdout}\n${res.stderr}`;
    assert.notEqual(res.status, 0, 'expected TS2322 errors when assigning functions to symbol');
    assert.doesNotMatch(output, /TS2305/, `XC_PROTOCOL_MAPPING must resolve:\n${output}`);
    assert.match(output, /repro\.mts\(2,14\): error TS2322:/, `probe1 must be strongly typed:\n${output}`);
    assert.match(output, /repro\.mts\(3,14\): error TS2322:/, `probe2 must be strongly typed:\n${output}`);
  });
});

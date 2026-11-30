import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkBoundaries } from '../scripts/check-boundaries.mjs';
import { checkCodeHygiene } from '../scripts/check-code-hygiene.mjs';
import { checkDocs } from '../scripts/check-docs.mjs';

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

test('boundary gate rejects forbidden cross-layer imports', () => {
  const dir = makeTempDir('studio-boundary-');
  try {
    mkdirSync(join(dir, 'packages/engine/src'), { recursive: true });
    mkdirSync(join(dir, 'apps/server/src'), { recursive: true });
    mkdirSync(join(dir, 'apps/web/src'), { recursive: true });

    writeFileSync(
      join(dir, 'packages/engine/src/bad.ts'),
      "import { DatabaseSync } from 'node:sqlite';\nexport const x = DatabaseSync;\n",
    );
    writeFileSync(
      join(dir, 'apps/server/src/bad.ts'),
      "import React from 'react';\nexport const y = React;\n",
    );
    writeFileSync(
      join(dir, 'apps/web/src/bad.ts'),
      "import { Hono } from 'hono';\nexport const z = Hono;\n",
    );

    assert.throws(
      () => checkBoundaries(dir),
      (err) => {
        assert.match(err.message, /packages\/engine\/src\/bad\.ts/);
        assert.match(err.message, /apps\/server\/src\/bad\.ts/);
        assert.match(err.message, /apps\/web\/src\/bad\.ts/);
        return true;
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('boundary gate restricts @earendil-works/pi-ai to packages/engine/src/models.ts only', () => {
  const dir = makeTempDir('studio-models-');
  try {
    mkdirSync(join(dir, 'packages/engine/src'), { recursive: true });
    writeFileSync(
      join(dir, 'packages/engine/src/models.ts'),
      "import { createModels } from '@earendil-works/pi-ai';\nexport const m = createModels;\n",
    );
    assert.equal(checkBoundaries(dir).checkedFiles, 1);

    writeFileSync(
      join(dir, 'packages/engine/src/other.ts'),
      "import { createModels } from '@earendil-works/pi-ai';\nexport const m = createModels;\n",
    );
    assert.throws(() => checkBoundaries(dir), /仅 packages\/engine\/src\/models\.ts 允许导入/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('boundary gate permits the server subpath but rejects root, transitive and web imports of the gateway', () => {
  const dir = makeTempDir('studio-model-boundary-');
  try {
    const files = {
      'packages/engine/src/models.ts': "export { createModels } from '@earendil-works/pi-ai';",
      'packages/engine/src/index.ts': 'export const safe = 1;',
      'apps/server/src/app.ts': "import '@eduharness-studio/engine/models';",
      'apps/web/src/App.tsx': "import '@eduharness-studio/engine';",
    };
    for (const [path, source] of Object.entries(files)) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), source);
    }
    assert.equal(checkBoundaries(dir).checkedFiles, 4);

    writeFileSync(join(dir, 'packages/engine/src/index.ts'), "export * from './models.js';");
    assert.throws(() => checkBoundaries(dir), /index\.ts: 模型网关只能经服务端专用子路径/);
    writeFileSync(join(dir, 'packages/engine/src/index.ts'), "export * from './helper.js';");
    writeFileSync(join(dir, 'packages/engine/src/helper.ts'), "import './models.js';");
    assert.throws(() => checkBoundaries(dir), /helper\.ts: 模型网关只能经服务端专用子路径/);
    rmSync(join(dir, 'packages/engine/src/helper.ts'));
    writeFileSync(join(dir, 'packages/engine/src/index.ts'), files['packages/engine/src/index.ts']);

    for (const statement of [
      "import '@eduharness-studio/engine/models';",
      'void import(`@eduharness-studio/engine/models`);',
      "type Gateway = import('@eduharness-studio/engine/models').ModelGateway;",
      "import '@earendil-works/pi-ai';",
    ]) {
      writeFileSync(join(dir, 'apps/web/src/App.tsx'), statement);
      assert.throws(() => checkBoundaries(dir), /前端 apps\/web 禁止导入/);
    }
    writeFileSync(
      join(dir, 'apps/web/src/App.tsx'),
      "import '@/../../../packages/engine/src/models.ts';",
    );
    assert.throws(() => checkBoundaries(dir), /越出 web 源码边界/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('docs gate rejects stray root markdown and broken local links', () => {
  const dir = makeTempDir('studio-docs-');
  try {
    mkdirSync(join(dir, 'docs/plans'), { recursive: true });
    mkdirSync(join(dir, 'docs/archive'), { recursive: true });
    mkdirSync(join(dir, 'docs/learnings'), { recursive: true });

    writeFileSync(join(dir, 'AGENTS.md'), '# Agents\n');
    writeFileSync(join(dir, 'README.md'), `${'# Studio\n'.repeat(26)}[broken](docs/missing.md)\n`);
    writeFileSync(join(dir, 'STRAY.md'), '# Not allowed\n');
    writeFileSync(join(dir, 'docs/README.md'), '# Docs\n');
    for (const file of [
      'docs/status.md',
      'docs/scenarios.md',
      'docs/runbook.md',
      'docs/glossary.md',
      'docs/history.md',
      'docs/plans/roadmap.md',
      'docs/archive/README.md',
      'docs/learnings/README.md',
    ]) {
      writeFileSync(join(dir, file), '# Doc\n');
    }

    assert.throws(
      () => checkDocs(dir),
      (err) => {
        assert.match(err.message, /STRAY\.md/);
        assert.match(err.message, /链接目标不存在/);
        assert.match(err.message, /未收录到 docs\/README\.md/);
        return true;
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('code hygiene gate rejects stray root files, @ts-ignore, and explicit any while allowing cohesive large modules', () => {
  const dir = makeTempDir('studio-hygiene-');
  try {
    mkdirSync(join(dir, 'apps/web/src'), { recursive: true });
    writeFileSync(join(dir, 'package.json'), '{}\n');
    writeFileSync(join(dir, '.git'), 'gitdir: ../.git/worktrees/example\n');
    writeFileSync(
      join(dir, 'apps/web/src/cohesive.ts'),
      Array.from({ length: 420 }, (_, i) => `export const line${i} = ${i};`).join('\n'),
    );
    assert.doesNotThrow(() => checkCodeHygiene(dir));
    writeFileSync(join(dir, 'stray.txt'), 'oops\n');
    writeFileSync(
      join(dir, 'apps/web/src/bloated.ts'),
      ['// @ts-ignore', 'export const bad = (1 as any);'].join('\n'),
    );

    assert.throws(
      () => checkCodeHygiene(dir),
      (err) => {
        assert.match(err.message, /stray\.txt/);
        assert.match(err.message, /@ts-ignore/);
        assert.match(err.message, /显式 any/);
        return true;
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

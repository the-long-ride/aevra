import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runLocalCodeMode } from '../src/local-code-mode.js';

test('Code Mode executes up to four read-only status calls and returns only projected data', async () => {
  let calls = 0;
  const result = await runLocalCodeMode(
    { code: 'const state = await tools.aevra_status({});\nreturn state.workspaceCount;' },
    () => {
      calls++;
      return {
        workspaceCount: 1,
        fileReadGrantCount: 0,
        fileReadToolVisible: false,
        selection: 'single',
      };
    },
  );
  assert.deepEqual(result, { result: 1 });
  assert.equal(calls, 1);
  assert.deepEqual(
    await runLocalCodeMode(
      { code: 'const status = await tools.aevra_status({});\nreturn status;' },
      () => ({
        workspaceCount: 0,
        fileReadGrantCount: 0,
        fileReadToolVisible: false,
        selection: 'none',
      }),
    ),
    { result: { ready: true, workspaceCount: 0 } },
  );
});

test('Code Mode validates all statements before making a status call', async () => {
  const first = 'const x = await tools.aevra_status({});';
  for (const code of [
    `${first}\nconst y = await tools.workspace_list({});\nreturn y;`,
    `${first}\nreturn x.sessionId;`,
    `${first}\nreturn missing;`,
    `${first}\nreturn x.workspaceCount + 1;`,
    `${first}\n${first}\nreturn x;`,
    `${first}\nreturn x;\n${first}`,
    `const x = await tools.aevra_status({"workspace":"other"});\nreturn x;`,
    `${Array.from({ length: 5 }, (_, i) => first.replace('const x', 'const x' + i)).join('\n')}\nreturn x0;`,
    ' '.repeat(1025),
  ]) {
    await assert.rejects(
      runLocalCodeMode({ code }, () => {
        assert.fail('invalid programs must not query status');
      }),
      /Code Mode/,
    );
  }
});

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { installApiFixtures } from '../../test/api-fixtures';
import { ExecutionSettings } from './ExecutionSettings';

test('Execution settings submits safe defaults while advanced controls stay collapsed', async () => {
  const fetchMock = installApiFixtures();
  const onChanged = vi.fn().mockResolvedValue(undefined);
  const user = userEvent.setup();

  render(<ExecutionSettings execution={{}} onChanged={onChanged} />);

  expect(screen.queryByLabelText('Drain timeout (ms)')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Parallel search values (N)')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Save execution' }));

  await waitFor(() => {
    const call = fetchMock.mock.calls.find(
      ([input, init]) => input === '/api/execution-settings' && init?.method === 'PATCH',
    );
    expect(call).toBeTruthy();
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({
      sandboxBackend: 'auto',
      cachePolicy: 'workspace',
      workspaceDrainMs: 60000,
      searchMaxQueries: 8,
      codeModeEnabled: false,
    });
  });
  expect(onChanged).toHaveBeenCalledOnce();
});

test('Local Code Mode can be enabled and disabled with a boolean setting', async () => {
  const fetchMock = installApiFixtures();
  const user = userEvent.setup();
  render(<ExecutionSettings execution={{}} onChanged={vi.fn().mockResolvedValue(undefined)} />);

  const mode = screen.getByRole('switch', { name: 'Local Code Mode (experimental)' });
  expect(mode).not.toBeChecked();
  expect(mode).toHaveAccessibleDescription(
    'Allow connected MCP clients to check gateway readiness and their current workspace leases.',
  );
  for (const codeModeEnabled of [true, false]) {
    mode.focus();
    await user.keyboard(' ');
    expect(mode).toHaveAttribute('aria-checked', String(codeModeEnabled));
    await user.click(screen.getByRole('button', { name: 'Save execution' }));
    await waitFor(() => {
      const patch = fetchMock.mock.calls
        .filter(([input, init]) => input === '/api/execution-settings' && init?.method === 'PATCH')
        .at(-1);
      expect(JSON.parse(String(patch?.[1]?.body)).codeModeEnabled).toBe(codeModeEnabled);
    });
  }
});

test('Local Code Mode switch reflects a saved opt-in', () => {
  render(
    <ExecutionSettings
      execution={{ codeModeEnabled: true }}
      onChanged={vi.fn().mockResolvedValue(undefined)}
    />,
  );
  expect(screen.getByRole('switch', { name: 'Local Code Mode (experimental)' })).toBeChecked();
});

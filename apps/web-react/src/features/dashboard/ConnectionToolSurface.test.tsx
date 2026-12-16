import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectionToolSurface } from './ConnectionToolSurface';

const fetchConnectorProfiles = vi.fn();
const saveConnectorProfile = vi.fn();
const fetchToolSwitches = vi.fn();
vi.mock('../../services/connector-profile-service', () => ({
  fetchConnectorProfiles: () => fetchConnectorProfiles(),
  saveConnectorProfile: (...args: unknown[]) => saveConnectorProfile(...args),
}));
vi.mock('../../services/tool-switch-service', () => ({
  fetchToolSwitches: () => fetchToolSwitches(),
}));

const GROUPS = [
  'files',
  'commands',
  'git',
  'changes',
  'skills',
  'browser',
  'desktop',
  'control',
  'code_mode',
  'upstream',
];
const response = (profile = {}) => ({
  groups: GROUPS,
  groupTokens: {
    core: 3200,
    files: 1700,
    commands: 3000,
    git: 900,
    changes: 350,
    skills: 600,
    browser: 2500,
    desktop: 2200,
    control: 650,
    upstream: 0,
  },
  entries: [{ actor: 'oauth:Beta', label: 'Beta', kind: 'oauth', profile }],
});

beforeEach(() => {
  fetchConnectorProfiles.mockReset().mockResolvedValue(response());
  fetchToolSwitches.mockReset().mockResolvedValue({
    tools: [
      {
        name: 'aevra_status',
        group: 'core',
        source: 'aevra',
        description: 'Status',
        enabled: true,
        available: true,
        locked: true,
      },
      {
        name: 'git_status',
        group: 'git',
        source: 'aevra',
        description: 'Git status',
        enabled: false,
        available: false,
        locked: false,
      },
      {
        name: 'file_list',
        group: 'files',
        source: 'aevra',
        description: 'List files',
        enabled: true,
        available: true,
        locked: false,
      },
    ],
  });
  saveConnectorProfile
    .mockReset()
    .mockImplementation(async (actor, profile) => ({ actor, profile }));
});

describe('ConnectionToolSurface', () => {
  it('lists every group with its token estimate; core is fixed on', async () => {
    render(<ConnectionToolSurface actor="oauth:Beta" />);
    expect(await screen.findByRole('switch', { name: /browser/i })).toBeChecked();
    expect(screen.getByText(/2\.5k tokens/)).toBeInTheDocument();
    const core = screen.getByRole('switch', { name: /core/i });
    expect(core).toBeChecked();
    expect(core).toBeDisabled();
  });

  it('reflects a saved profile', async () => {
    fetchConnectorProfiles.mockResolvedValue(
      response({ toolGroups: ['files'], resultFormat: 'text' }),
    );
    render(<ConnectionToolSurface actor="oauth:Beta" />);
    expect(await screen.findByRole('switch', { name: /files/i })).toBeChecked();
    expect(screen.getByRole('switch', { name: /browser/i })).not.toBeChecked();
  });

  it('saves the chosen groups and tells the user when it applies', async () => {
    render(<ConnectionToolSurface actor="oauth:Beta" />);
    await userEvent.click(await screen.findByRole('switch', { name: /browser/i }));
    await userEvent.click(screen.getByRole('switch', { name: /desktop/i }));
    await userEvent.click(screen.getByRole('button', { name: /save tool surface/i }));
    await waitFor(() => expect(saveConnectorProfile).toHaveBeenCalledTimes(1));
    const [actor, profile] = saveConnectorProfile.mock.calls[0]!;
    expect(actor).toBe('oauth:Beta');
    expect(profile.toolGroups).toEqual(GROUPS.filter((g) => g !== 'browser' && g !== 'desktop'));
    expect(
      await screen.findByText(/applies the next time this client lists tools/i),
    ).toBeInTheDocument();
  });

  it('shows the estimated saving for the groups switched off', async () => {
    render(<ConnectionToolSurface actor="oauth:Beta" />);
    await userEvent.click(await screen.findByRole('switch', { name: /browser/i }));
    expect(screen.getByText(/saves about 2\.5k tokens/i)).toBeInTheDocument();
  });

  it('shows an error when saving fails', async () => {
    saveConnectorProfile.mockRejectedValue(new Error('nope'));
    render(<ConnectionToolSurface actor="oauth:Beta" />);
    await userEvent.click(await screen.findByRole('switch', { name: /git/i }));
    await userEvent.click(screen.getByRole('button', { name: /save tool surface/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not save/i);
  });

  it('supports per-tool overrides that win over global Settings > Tools and reset', async () => {
    render(<ConnectionToolSurface actor="oauth:Beta" />);
    await userEvent.click(await screen.findByRole('button', { name: /per-tool overrides/i }));
    const gitOverride = screen.getByRole('switch', { name: 'Tool override git_status' });
    const fileOverride = screen.getByRole('switch', { name: 'Tool override file_list' });
    expect(gitOverride).not.toBeChecked();
    expect(fileOverride).toBeChecked();

    await userEvent.click(gitOverride);
    await userEvent.click(fileOverride);
    expect(screen.getAllByText('Overrides global')).toHaveLength(2);

    await userEvent.click(screen.getByRole('button', { name: /save tool surface/i }));
    await waitFor(() => expect(saveConnectorProfile).toHaveBeenCalledTimes(1));
    expect(saveConnectorProfile.mock.calls[0]![1]).toMatchObject({
      enabledTools: ['git_status'],
      disabledTools: ['file_list'],
    });

    await userEvent.type(screen.getByPlaceholderText('Search tool names'), 'git');
    expect(
      screen.queryByRole('switch', { name: 'Tool override file_list' }),
    ).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /reset overrides/i }));
    expect(screen.queryByText('Overrides global')).not.toBeInTheDocument();
  });
});

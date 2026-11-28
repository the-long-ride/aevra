import type { ToolGroup, ToolSwitchEntry } from '@aevra/admin-contracts';
import { useMemo, useState } from 'react';
import { Switch } from '../../components/Switch';

export interface ToolOverrideSelection {
  enabledTools: string[];
  disabledTools: string[];
}

function isInheritedEnabled(tool: ToolSwitchEntry, groups: readonly ToolGroup[]): boolean {
  if (tool.locked || tool.group === 'core') return true;
  return tool.enabled && groups.includes(tool.group as ToolGroup);
}

function buildGroups(tools: ToolSwitchEntry[]) {
  const builtin = new Map<string, ToolSwitchEntry[]>();
  const upstream = new Map<string, ToolSwitchEntry[]>();
  for (const tool of tools) {
    const target = tool.source === 'aevra' ? builtin : upstream;
    const key = tool.source === 'aevra' ? tool.group : tool.source;
    target.set(key, [...(target.get(key) ?? []), tool]);
  }
  return [
    ...[...builtin].map(([key, list]) => ({ title: `Aevra: ${key}`, list })),
    ...[...upstream].map(([key, list]) => ({ title: key, list })),
  ];
}

export function ConnectionToolOverrides({
  tools,
  groups,
  enabledTools,
  disabledTools,
  onChange,
}: {
  tools: ToolSwitchEntry[];
  groups: ToolGroup[];
  enabledTools: string[];
  disabledTools: string[];
  onChange(next: ToolOverrideSelection): void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');

  const enabledSet = useMemo(() => new Set(enabledTools), [enabledTools]);
  const disabledSet = useMemo(() => new Set(disabledTools), [disabledTools]);
  const overrideCount = enabledTools.length + disabledTools.length;
  const query = search.trim().toLowerCase();

  const visible = useMemo(
    () => tools.filter((tool) => tool.name.toLowerCase().includes(query)),
    [tools, query],
  );
  const grouped = useMemo(() => buildGroups(visible), [visible]);

  const toggleTool = (tool: ToolSwitchEntry) => {
    if (tool.locked) return;
    const inherited = isInheritedEnabled(tool, groups);
    const current = disabledSet.has(tool.name)
      ? false
      : enabledSet.has(tool.name)
        ? true
        : inherited;
    const desired = !current;
    const nextEnabled = new Set(enabledSet);
    const nextDisabled = new Set(disabledSet);
    nextEnabled.delete(tool.name);
    nextDisabled.delete(tool.name);
    if (desired !== inherited) {
      if (desired) nextEnabled.add(tool.name);
      else nextDisabled.add(tool.name);
    }
    onChange({
      enabledTools: [...nextEnabled].sort(),
      disabledTools: [...nextDisabled].sort(),
    });
  };

  return (
    <div className="tool-overrides" data-surface-id="connections:tool-overrides">
      <div className="tool-overrides-bar">
        <button
          type="button"
          className="compact-button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? 'Hide per-tool overrides' : 'Per-tool overrides'}
          {overrideCount > 0 ? ` (${overrideCount})` : ''}
        </button>
        {overrideCount > 0 ? (
          <button
            type="button"
            className="compact-button"
            onClick={() => onChange({ enabledTools: [], disabledTools: [] })}
          >
            Reset overrides
          </button>
        ) : null}
      </div>
      {open ? (
        <div className="tool-overrides-body">
          <p className="token-usage-note">
            Connector overrides win over global Settings &gt; Tools and group switches.
          </p>
          <label className="tool-switch-search">
            Search tools
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search tool names"
            />
          </label>
          <div className="tool-switch-groups">
            {grouped.map((group) => (
              <section key={group.title} className="tool-switch-group" aria-label={group.title}>
                <div className="tool-switch-group-head">
                  <span className="tool-switch-group-title">{group.title}</span>
                </div>
                <ul className="tool-switch-list">
                  {group.list.map((tool) => {
                    const inherited = isInheritedEnabled(tool, groups);
                    const explicitOn = enabledSet.has(tool.name);
                    const explicitOff = disabledSet.has(tool.name);
                    const checked = tool.locked
                      ? true
                      : explicitOff
                        ? false
                        : explicitOn
                          ? true
                          : inherited;
                    const isOverride = !tool.locked && (explicitOn || explicitOff);
                    return (
                      <li
                        key={tool.name}
                        className={`tool-switch-row${tool.available ? '' : ' is-unavailable'}`}
                      >
                        <Switch
                          containerClassName="tool-switch-row-switch"
                          aria-label={`Tool override ${tool.name}`}
                          title={tool.description || undefined}
                          checked={checked}
                          disabled={tool.locked}
                          onChange={() => toggleTool(tool)}
                          label={<span className="tool-switch-name">{tool.name}</span>}
                        />
                        {isOverride ? (
                          <span className="badge good">Overrides global</span>
                        ) : !tool.enabled ? (
                          <span className="tool-switch-hint">Globally off</span>
                        ) : !tool.available ? (
                          <span className="tool-switch-hint">Server not active</span>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

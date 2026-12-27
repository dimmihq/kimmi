import { describe, expect, it } from 'vitest';
import { PROJECT_PAGES, PROJECT_SETTINGS, projectGroups, visiblePages } from './nav';

const keys = (pages: { key: string }[]) => pages.map((page) => page.key);
const REPLAY = ['recordings', 'live', 'visitors'];
// Flags work from the recorder alone, so they show with or without analytics.
const ALWAYS = [...REPLAY, 'flags'];

describe('project navigation', () => {
  it('shows only the replay pages and flags while analytics is off', () => {
    expect(keys(visiblePages(PROJECT_PAGES, false))).toEqual(ALWAYS);
    const groups = projectGroups(false);
    expect(groups.map((group) => group.label)).toEqual(['Replay', 'Release']);
    expect(keys(groups[0].pages)).toEqual(REPLAY);
  });

  it('treats a project that is still loading as off', () => {
    expect(keys(visiblePages(PROJECT_PAGES, undefined))).toEqual(ALWAYS);
    expect(projectGroups(undefined).map((group) => group.label)).toEqual(['Replay', 'Release']);
  });

  it('shows every page in four groups once analytics is on', () => {
    expect(visiblePages(PROJECT_PAGES, true)).toEqual(PROJECT_PAGES);
    const groups = projectGroups(true);
    expect(groups.map((group) => group.label)).toEqual(['Replay', 'Analytics', 'Release', 'Quality']);
    expect(keys(groups[1].pages)).toEqual(['analytics', 'users', 'funnels', 'heatmaps']);
    expect(keys(groups[2].pages)).toEqual(['flags']);
    expect(keys(groups[3].pages)).toEqual(['errors', 'friction', 'performance', 'feedback']);
    expect(groups.flatMap((group) => group.pages)).toHaveLength(PROJECT_PAGES.length);
  });

  it('hides Alerts and Source maps from the settings while analytics is off', () => {
    const off = keys(visiblePages(PROJECT_SETTINGS, false));
    expect(off).not.toContain('alerts');
    // Errors are counted with visits: without them there is no stack to map.
    expect(off).not.toContain('source-maps');
    expect(off).toContain('analytics-settings');
    expect(off).toContain('sharing');
    expect(off).toHaveLength(PROJECT_SETTINGS.length - 2);
    expect(visiblePages(PROJECT_SETTINGS, true)).toEqual(PROJECT_SETTINGS);
  });
});

// Desk and tablet settings keep You and Account on /settings. The section lives in the query
// so a reload or a shared link opens the same place. Household is the bare /settings URL.

export type SettingsQuerySection = 'you' | 'account';
export type SettingsInPageSection = 'household' | SettingsQuerySection;

export function settingsSectionFromParam(section: string | string[] | undefined): SettingsInPageSection {
  const raw = Array.isArray(section) ? section[0] : section;
  return raw === 'you' || raw === 'account' ? raw : 'household';
}

/** `undefined` drops the query, which is the Household URL. */
export function settingsSectionToParam(section: SettingsInPageSection): SettingsQuerySection | undefined {
  return section === 'household' ? undefined : section;
}

export type DeskSection = SettingsInPageSection | 'people' | 'data' | 'agents' | 'import' | 'cards';

/**
 * You and Account stay on this screen and are written to the URL. People, Data and AI agents are other
 * screens, so this returns false and the caller navigates.
 */
export function applySettingsSection(
  current: SettingsInPageSection,
  next: DeskSection,
  write: (section: SettingsQuerySection | undefined) => void,
): boolean {
  if (next !== 'household' && next !== 'you' && next !== 'account') return false;
  const param = settingsSectionToParam(next);
  if (param !== settingsSectionToParam(current)) write(param);
  return true;
}

/** The section list on tablet and desk. Every settings screen a phone reaches from a row needs a place here too. */
export const SETTINGS_NAV = [
  { key: 'household', label: 'Household', href: '/settings' },
  { key: 'people', label: 'People and groups', href: '/settings/people' },
  { key: 'you', label: 'You', href: '/settings?section=you' },
  { key: 'data', label: 'Export CSV', href: '/settings/export' },
  { key: 'import', label: 'Import a Google Sheet', href: '/import' },
  { key: 'cards', label: 'Card sync', href: '/settings/card-sync' },
  { key: 'agents', label: 'AI agents', href: '/settings/agents' },
  { key: 'account', label: 'Account', href: '/settings?section=account' },
] as const;

export function settingsNav(shared: boolean) {
  return SETTINGS_NAV.filter((item) => shared || item.key !== 'cards');
}

import { firstMatchEmpty } from './firstmatch-empty.ts';
import { missingElement } from './missing-element.ts';
import { settingsSmoke } from './settings-smoke.ts';
import type { Scenario } from './types.ts';

export const SCENARIOS: Record<string, Scenario> = {
  [settingsSmoke.name]: settingsSmoke,
  [missingElement.name]: missingElement,
  [firstMatchEmpty.name]: firstMatchEmpty,
};

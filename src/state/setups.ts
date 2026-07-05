// Named setup save/load (localStorage) for A/B comparison.

import type { CarParams } from '../car/params';
import type { SavedSnapshot } from '../ui/hud';

export interface Setup {
  params: CarParams;
  cd: number;
  clDown: number;
  savedAt: string;
}

const KEY = 'cfdvis.setups.v1';

type Store = Partial<Record<'A' | 'B', Setup>>;

function read(): Store {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Store;
  } catch {
    return {};
  }
}

export function saveSetup(slot: 'A' | 'B', params: CarParams, cd: number, clDown: number) {
  const store = read();
  store[slot] = { params: { ...params }, cd, clDown, savedAt: new Date().toISOString() };
  localStorage.setItem(KEY, JSON.stringify(store));
}

export function loadSetup(slot: 'A' | 'B'): Setup | undefined {
  return read()[slot];
}

export function snapshots(): SavedSnapshot[] {
  const store = read();
  const out: SavedSnapshot[] = [];
  for (const slot of ['A', 'B'] as const) {
    const s = store[slot];
    if (s) out.push({ label: slot, cd: s.cd, clDown: s.clDown });
  }
  return out;
}

export function exportJSON(params: CarParams): string {
  return JSON.stringify(params, null, 2);
}

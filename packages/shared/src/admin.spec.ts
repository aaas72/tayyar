import { describe, expect, it } from 'vitest';
import { storageLevel } from './admin.js';

describe('storageLevel (Phase 9 plan §3: 80 % warning, 90 % critical)', () => {
  it('maps the boundaries', () => {
    expect([0, 79.9, 80, 89.9, 90, 100].map(storageLevel)).toEqual(['ok', 'ok', 'warning', 'warning', 'critical', 'critical']);
  });
});

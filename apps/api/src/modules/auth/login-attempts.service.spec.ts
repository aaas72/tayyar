import { lockMinutes } from './login-attempts.service.js';

describe('lockMinutes (SECURITY §5.1)', () => {
  it('allows 4 free failures, then 1, 2, 4, 8 and at most 15 minutes', () => {
    expect([1, 2, 3, 4].map(lockMinutes)).toEqual([0, 0, 0, 0]);
    expect([5, 6, 7, 8, 9, 10, 50].map(lockMinutes)).toEqual([1, 2, 4, 8, 15, 15, 15]);
  });
});

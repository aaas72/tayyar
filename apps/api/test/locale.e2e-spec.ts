import { SessionInfoSchema, UserPreferencesSchema } from '@tayyar/shared';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';

/** Interface language on the account (ADR-084). */
describe('Account language (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  it('starts unset, is saved through the preferences and shows in the session', async () => {
    const user = await createUser(t);
    const u = as(t, await activeSession(t, user));
    expect(SessionInfoSchema.parse((await u.get('/api/v1/auth/session').expect(200)).body).user.locale).toBeNull();
    expect(UserPreferencesSchema.parse((await u.get('/api/v1/user/preferences').expect(200)).body).locale).toBeNull();

    const saved = UserPreferencesSchema.parse((await u.patch('/api/v1/user/preferences', { locale: 'en' }).expect(200)).body);
    expect(saved).toMatchObject({ locale: 'en', emailNotifications: true });
    expect(SessionInfoSchema.parse((await u.get('/api/v1/auth/session').expect(200)).body).user.locale).toBe('en');
    // other preferences leave it alone
    await u.patch('/api/v1/user/preferences', { emailMentions: false }).expect(200);
    await expect(t.prisma.user.findUniqueOrThrow({ where: { id: user.id } })).resolves.toMatchObject({ locale: 'en', emailMentions: false });
  });

  it('refuses a language that does not exist, in the API and in the database', async () => {
    const user = await createUser(t);
    const u = as(t, await activeSession(t, user));
    await u.patch('/api/v1/user/preferences', { locale: 'de' }).expect(400);
    await u.patch('/api/v1/user/preferences', {}).expect(400);
    await expect(t.prisma.user.update({ where: { id: user.id }, data: { locale: 'xx' } })).rejects.toThrow();
  });
});

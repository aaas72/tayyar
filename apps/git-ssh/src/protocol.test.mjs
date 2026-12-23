import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { validateConfig } from './config.mjs';
import { authorizedKeysLine, clientIp, gitArgs, gitEnv, parseCommand, repositoryDir } from './protocol.mjs';

const ID = '0193a5b2-7c4d-7e8f-9a0b-1c2d3e4f5a6b';
const config = { internalApi: 'http://api-internal:3101', token: 'x'.repeat(32), storageRoot: '/srv/git', gitBinary: '/usr/bin/git', pushMaxBytes: 1024 };

describe('parseCommand', () => {
  it('accepts what git clients send', () => {
    assert.deepEqual(parseCommand("git-upload-pack '/ayse/app.git'"), { service: 'upload-pack', path: '/ayse/app.git' });
    assert.deepEqual(parseCommand("git-receive-pack 'ayse/app.git'"), { service: 'receive-pack', path: 'ayse/app.git' });
    assert.deepEqual(parseCommand("git upload-pack 'ayse/app'"), { service: 'upload-pack', path: 'ayse/app' });
  });

  for (const hostile of [
    undefined,
    '',
    'sh',
    'git-upload-archive \'ayse/app.git\'',
    "git-upload-pack 'a/b.git'; id",
    "git-upload-pack 'a/b.git' && id",
    "git-upload-pack '$(id)'x",
    "git-upload-pack 'a/b'\\''c'",
    'git-upload-pack ayse/app.git',
    "git-upload-pack 'a/b.git' 'c'",
    "git-upload-pack --upload-pack=id 'a/b.git'",
    "git-upload-pack 'a/b.git'\n",
    "git-upload-pack 'a/b\0.git'",
    "  git-upload-pack 'a/b.git'",
    "git-receive-pack '" + 'a'.repeat(2000) + "'",
    "scp -t 'a/b.git'",
  ]) {
    it(`refuses ${JSON.stringify(hostile)?.slice(0, 60)}`, () => assert.equal(parseCommand(hostile), null));
  }
});

describe('repositoryDir', () => {
  it('joins only a well-formed relative repository path', () => {
    assert.equal(repositoryDir('/srv/git', `repositories/5a/6b/${ID}.git`), `/srv/git/repositories/5a/6b/${ID}.git`);
    for (const bad of ['/etc', `../repositories/5a/6b/${ID}.git`, `repositories/5a/6b/${ID}.git/..`, `trash/${ID}.git`, 'repositories/5a/6b/x.git', null]) {
      assert.equal(repositoryDir('/srv/git', bad), null);
    }
  });
});

describe('git invocation', () => {
  it('hardens every command and forces platform hooks and the push limit on receive-pack', () => {
    const up = gitArgs('upload-pack', '/srv/git/repositories/x.git', config);
    assert.ok(up.includes('protocol.allow=never'));
    assert.ok(!up.some((a) => a.startsWith('core.hooksPath')));
    assert.deepEqual(up.slice(-2), ['upload-pack', '/srv/git/repositories/x.git']);
    const rp = gitArgs('receive-pack', '/srv/git/repositories/x.git', config);
    assert.ok(rp.includes('core.hooksPath=/srv/git/hooks'));
    assert.ok(rp.includes('receive.maxInputSize=1024'));
    assert.ok(rp.includes('receive.autogc=false'));
  });

  it('builds the environment from scratch', () => {
    const env = gitEnv('upload-pack', config, { gitProtocol: 'version=2', hookToken: 'secret' });
    assert.equal(env.GIT_PROTOCOL, 'version=2');
    assert.equal(env.TAYYAR_HOOK_TOKEN, undefined);
    assert.equal(env.GIT_CONFIG_GLOBAL, '/dev/null');
    assert.equal(gitEnv('upload-pack', config, { gitProtocol: 'version=2:x' }).GIT_PROTOCOL, undefined);
    const push = gitEnv('receive-pack', config, { gitProtocol: 'version=2', hookToken: 'secret' });
    assert.equal(push.GIT_PROTOCOL, undefined);
    assert.equal(push.TAYYAR_HOOK_TOKEN, 'secret');
    assert.equal(push.TAYYAR_INTERNAL_API, 'http://api-internal:3101');
  });

  it('takes the client IP from SSH_CONNECTION', () => {
    assert.equal(clientIp('10.0.0.5 51234 172.20.0.3 2222'), '10.0.0.5');
    assert.equal(clientIp('$(id) 1 2 3'), null);
    assert.equal(clientIp(undefined), null);
  });
});

describe('authorizedKeysLine', () => {
  it('restricts the key to the forced command', () => {
    assert.equal(
      authorizedKeysLine({ keyId: ID, publicKey: 'ssh-ed25519 AAAAC3Nza' }, '/usr/local/bin/tayyar-serve'),
      `restrict,command="/usr/local/bin/tayyar-serve ${ID}" ssh-ed25519 AAAAC3Nza`,
    );
  });

  it('refuses answers that could inject options', () => {
    for (const answer of [
      { keyId: `${ID}" x`, publicKey: 'ssh-ed25519 AAAA' },
      { keyId: ID, publicKey: 'ssh-ed25519 AAAA\ncommand="sh" ssh-ed25519 BBBB' },
      { keyId: ID, publicKey: 'environment="X=1" ssh-ed25519 AAAA' },
      null,
    ]) {
      assert.equal(authorizedKeysLine(answer, '/usr/local/bin/tayyar-serve'), null);
    }
  });
});

describe('validateConfig', () => {
  it('accepts a complete config and refuses bad fields by name', () => {
    assert.deepEqual(validateConfig({ ...config, storageRoot: '/srv/git/' }), config);
    assert.throws(() => validateConfig({ ...config, token: 'short' }), /config: token/);
    assert.throws(() => validateConfig({ ...config, storageRoot: '/srv/../etc' }), /storageRoot/);
    assert.throws(() => validateConfig({ ...config, internalApi: 'http://x/y?z' }), /internalApi/);
  });
});

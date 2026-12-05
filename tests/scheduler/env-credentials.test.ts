import { describe, expect, it } from 'vitest';
import { EnvCredentialStore } from '../../src/core/security/credential-store.js';

describe('클라우드 러너용 환경 변수 자격 증명', () => {
  it('키 → REPOVAULT_SECRET_* 매핑, 쓰기는 메모리에만', async () => {
    const env = { REPOVAULT_SECRET_GOOGLE_REFRESH_TOKEN: ' 1//abc ', REPOVAULT_SECRET_GITHUB_TOKEN: 'tok' };
    const s = new EnvCredentialStore(env);
    expect(await s.get('google-refresh-token')).toBe('1//abc');
    expect(await s.get('github-token')).toBe('tok');
    expect(await s.get('google-client-secret')).toBeNull();
    await s.set('upload-session:job:file', 'https://session');
    expect(await s.get('upload-session:job:file')).toBe('https://session');
    expect(Object.keys(env)).toHaveLength(2);
    await s.delete('upload-session:job:file');
    expect(await s.get('upload-session:job:file')).toBeNull();
  });
});

describe('클라우드 러너 HQ 보고 설정', () => {
  it('REPOVAULT_HQ_URL + REPOVAULT_SECRET_HQ_HEARTBEAT_SECRET 이 있으면 HQ 보고가 켜진다', async () => {
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { RuntimeContext } = await import('../../src/core/context.js');
    const { loadHqSettings } = await import('../../src/core/agent/hq-reporter.js');
    const { resolveAppPaths } = await import('../../src/core/utils/paths.js');
    const home = mkdtempSync(join(tmpdir(), 'rv-hq-'));
    const saved = process.env.REPOVAULT_HQ_URL;
    process.env.REPOVAULT_HQ_URL = 'https://hq.example/';
    try {
      const creds = new EnvCredentialStore({ REPOVAULT_SECRET_HQ_HEARTBEAT_SECRET: 'hqhb_x' });
      const ctx = new RuntimeContext({ paths: resolveAppPaths({ REPOVAULT_HOME: home }), creds });
      expect(await loadHqSettings(ctx)).toEqual({ url: 'https://hq.example', projectKey: 'cloudrepo', secret: 'hqhb_x' });
      const off = new RuntimeContext({ paths: resolveAppPaths({ REPOVAULT_HOME: join(home, 'b') }), creds: new EnvCredentialStore({}) });
      expect(await loadHqSettings(off)).toBeNull();
      ctx.close();
      off.close();
    } finally {
      if (saved === undefined) delete process.env.REPOVAULT_HQ_URL;
      else process.env.REPOVAULT_HQ_URL = saved;
    }
  });
});

describe('Git 인증 헤더 (CI 회귀)', () => {
  it('토큰 헤더 앞에 빈 extraHeader로 기존 헤더(checkout 토큰 등)를 초기화해 중복 Authorization(400)을 막는다', async () => {
    const { GitEngine } = await import('../../src/core/git/git-engine.js');
    const env = new GitEngine({ auth: [{ urlPrefix: 'https://github.com/', username: 'x-access-token', token: 't' }] }).env();
    const pairs = Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, i) => [env[`GIT_CONFIG_KEY_${i}`], env[`GIT_CONFIG_VALUE_${i}`]]);
    const idx = pairs.findIndex(([k]) => k === 'http.https://github.com/.extraHeader');
    expect(pairs[idx]![1]).toBe('');
    expect(pairs[idx + 1]![1]).toMatch(/^Authorization: Basic /);
  });
});

describe('GitHub 토큰 Contents 권한 진단', () => {
  it('commits API 403/404 → 권한 없음, 200/409(빈 저장소) → 권한 있음', async () => {
    const { GitHubAdapter } = await import('../../src/core/providers/github.js');
    const make = (status: number) => new GitHubAdapter('t', { apiBase: 'https://api.test', fetchImpl: (async () => new Response('[]', { status })) as typeof fetch });
    expect(await make(403).checkContentsAccess('o', 'r')).toBe(false);
    expect(await make(404).checkContentsAccess('o', 'r')).toBe(false);
    expect(await make(200).checkContentsAccess('o', 'r')).toBe(true);
    expect(await make(409).checkContentsAccess('o', 'r')).toBe(true);
  });
});

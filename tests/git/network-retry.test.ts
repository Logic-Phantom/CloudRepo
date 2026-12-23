import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { FakeRemote, tmp } from '../helpers/env.js';
import { classifyRemoteError, GitEngine, GitRemoteError, type GitEngineOptions } from '../../src/core/git/git-engine.js';
import type { ExecResult } from '../../src/core/utils/exec.js';

// 2026-12-15 Mac 백업 로그에 실제로 남은 오류
const RESET = `error: RPC failed; curl 56 Recv failure: Connection reset by peer
error: 6850 bytes of body are still expected
fetch-pack: unexpected disconnect while reading sideband packet
fatal: early EOF
fatal: fetch-pack: invalid index-pack output`;

/** 지정한 git 하위 명령을 처음 몇 번 실패시킨 뒤 진짜 git으로 넘긴다 */
class FlakyGit extends GitEngine {
  calls = 0;
  constructor(
    private readonly sub: string,
    private readonly failures: ExecResult[],
    opts: GitEngineOptions = {},
  ) {
    super({ retryBaseMs: 1, ...opts });
  }
  override async exec(args: string[], opts: Parameters<GitEngine['exec']>[1] = {}): Promise<ExecResult> {
    if (!args.includes(this.sub)) return super.exec(args, opts);
    this.calls++;
    return this.failures.shift() ?? super.exec(args, opts);
  }
}
const fail = (stderr: string, code = 128): ExecResult => ({ code, stdout: '', stderr });

let remote: FakeRemote;
let dir: string;
let sha: string;
beforeEach(async () => {
  remote = new FakeRemote();
  sha = remote.commit('a.txt', '1');
  remote.push();
  dir = tmp();
  await new GitEngine().initBare(join(dir, 'repo.git'));
});
afterEach(() => {
  remote.destroy();
  rmSync(dir, { recursive: true, force: true });
});

describe('원격 접근 네트워크 재시도', () => {
  it('전송 중 끊긴 fetch는 다시 시도해 성공한다', async () => {
    const notes: string[] = [];
    const g = new FlakyGit('fetch', [fail(RESET), fail(RESET)], { onRetry: (m) => notes.push(m) });
    await g.fetchAll(join(dir, 'repo.git'), remote.bare);
    expect(g.calls).toBe(3);
    expect(notes).toHaveLength(2);
    expect(await g.forEachRef(join(dir, 'repo.git'))).toEqual({ 'refs/heads/main': sha });
  });

  it('계속 끊기면 정해진 횟수 뒤 network_error로 끝난다', async () => {
    const g = new FlakyGit('fetch', Array.from({ length: 9 }, () => fail(RESET)));
    const e = await g.fetchAll(join(dir, 'repo.git'), remote.bare).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(GitRemoteError);
    expect((e as GitRemoteError).kind).toBe('network_error');
    expect(g.calls).toBe(3);
  });

  it('제한 시간을 넘긴 ls-remote는 한 번만 다시 시도한다', async () => {
    const ok = new FlakyGit('ls-remote', [fail('\n[timeout]', 124)]);
    expect((await ok.lsRemote(remote.bare)).refs).toEqual({ 'refs/heads/main': sha });
    const bad = new FlakyGit('ls-remote', [fail('\n[timeout]', 124), fail('\n[timeout]', 124)]);
    await expect(bad.lsRemote(remote.bare)).rejects.toMatchObject({ kind: 'network_error', timedOut: true });
    expect(bad.calls).toBe(2);
  });

  it('인증 오류·없는 저장소·중단된 실행은 다시 시도하지 않는다', async () => {
    const auth = new FlakyGit('ls-remote', [fail("fatal: Authentication failed for 'https://github.com/a/b.git/'")]);
    await expect(auth.lsRemote(remote.bare)).rejects.toMatchObject({ kind: 'auth_error' });
    const gone = new FlakyGit('ls-remote', [fail('remote: Repository not found.')]);
    await expect(gone.lsRemote(remote.bare)).rejects.toMatchObject({ kind: 'remote_unavailable' });
    const aborted = new FlakyGit('fetch', [fail(RESET)], { isAborted: () => true });
    await expect(aborted.fetchAll(join(dir, 'repo.git'), remote.bare)).rejects.toMatchObject({ kind: 'network_error' });
    expect([auth.calls, gone.calls, aborted.calls]).toEqual([1, 1, 1]);
  });

  it('오류 분류: 전송 끊김·서버 오류는 네트워크, 403은 인증', () => {
    expect(classifyRemoteError(RESET)).toBe('network_error');
    expect(classifyRemoteError("fatal: unable to access 'https://github.com/a/b.git/': The requested URL returned error: 503")).toBe('network_error');
    expect(classifyRemoteError('error: RPC failed; HTTP 403 curl 22 The requested URL returned error: 403')).toBe('auth_error');
    expect(classifyRemoteError('fatal: something else')).toBe('unknown');
  });
});

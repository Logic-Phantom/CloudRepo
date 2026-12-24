import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FakeRemote, makeContext, startDrive } from '../helpers/env.js';
import type { MockDriveServer } from '../helpers/mock-drive.js';
import { runBackupAgent, tallyResults } from '../../src/core/agent/backup-runner.js';
import { buildFinalHeartbeat, signHeartbeat } from '../../src/core/agent/hq-reporter.js';
import { activeTimer, caffeinateArgs, keepAwake } from '../../src/core/utils/keep-awake.js';
import { CredentialKeys } from '../../src/core/security/credential-store.js';
import type { RuntimeContext } from '../../src/core/context.js';
import type { BackupJobSummary } from '../../src/core/types.js';
import { createManualRemote } from '../../src/core/providers/generic-git.js';
import { existsSync } from 'node:fs';
import { GoogleDriveClient, DriveNetworkError } from '../../src/core/cloud/drive-client.js';
import { StaticTokenProvider } from '../../src/core/cloud/oauth.js';

interface Received {
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

const SECRET = 'hqhb_test_secret';
let drive: MockDriveServer;
let remote: FakeRemote;
let ctx: RuntimeContext;
let hq: Server;
let received: Received[];
let hqStatus = 200;

beforeEach(async () => {
  received = [];
  hqStatus = 200;
  hq = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push({ path: req.url ?? '', headers: req.headers, body });
      res.writeHead(hqStatus, { 'Content-Type': 'application/json' }).end('{"ok":true}');
    });
  });
  await new Promise<void>((r) => hq.listen(0, '127.0.0.1', r));
  drive = await startDrive();
  remote = new FakeRemote();
  ({ ctx } = makeContext(drive));
  const m = createManualRemote({ url: remote.bare, name: 'repo', owner: 'test', provider: 'custom' });
  ctx.configStore.update((c) => {
    c.manual_remotes.push(m);
    c.hq = { url: `http://127.0.0.1:${(hq.address() as AddressInfo).port}`, project_key: 'cloudrepo' };
  });
  ctx.reloadConfig();
  ctx.cfg.upload.chunk_size_mb = 0.25;
});
afterEach(async () => {
  ctx.close();
  remote.destroy();
  await drive.stop();
  await new Promise((r) => hq.close(r));
});

function summary(over: Partial<BackupJobSummary>): BackupJobSummary {
  return {
    job_id: 'job-1',
    trigger: 'schedule',
    started_at: '2026-11-22T18:00:00.000Z',
    completed_at: '2026-11-22T18:05:00.000Z',
    status: 'completed',
    repository_count: 2,
    success_count: 1,
    unchanged_count: 1,
    failed_count: 0,
    pending_count: 0,
    results: [
      { repository_id: 'a', outcome: 'created', bytes_uploaded: 100 },
      { repository_id: 'b', outcome: 'unchanged' },
    ],
    ...over,
  };
}

describe('AutoMateHQ Heartbeat 보고', () => {
  it('키가 있으면 start → complete를 서명해 보내고, 서명이 HQ 계약과 맞는다', async () => {
    await ctx.creds.set(CredentialKeys.hqHeartbeatSecret, SECRET);
    remote.commit('a.txt', 'x');
    remote.push();
    const s = await runBackupAgent(ctx, { trigger: 'manual' });
    expect(s.status).toBe('completed');
    expect(received.map((r) => r.path)).toEqual(['/api/v1/heartbeat/start', '/api/v1/heartbeat/complete']);
    for (const r of received) {
      const ts = Number(r.headers['x-hq-timestamp']);
      expect(r.headers['x-hq-project']).toBe('cloudrepo');
      expect(r.headers['x-hq-signature']).toBe(signHeartbeat(SECRET, r.body, ts));
      expect(r.body).not.toContain(SECRET);
    }
    const done = JSON.parse(received[1]!.body);
    expect(done).toMatchObject({ projectKey: 'cloudrepo', runId: s.job_id, source: 'repovault', metrics: { created: 1, failed: 0 } });
  });

  it('키가 없으면 보고하지 않고 백업은 그대로 성공한다', async () => {
    remote.commit('a.txt', 'x');
    remote.push();
    const s = await runBackupAgent(ctx, { trigger: 'manual' });
    expect(s.status).toBe('completed');
    expect(received).toEqual([]);
  });

  it('HQ가 오류를 돌려줘도 백업 결과는 바뀌지 않는다', async () => {
    await ctx.creds.set(CredentialKeys.hqHeartbeatSecret, SECRET);
    hqStatus = 500;
    remote.commit('a.txt', 'x');
    remote.push();
    const s = await runBackupAgent(ctx, { trigger: 'manual' });
    expect(s.status).toBe('completed');
    expect(received).toHaveLength(2);
  });

  it('요약 → 보고 종류 판정', () => {
    expect(buildFinalHeartbeat(summary({}))!.kind).toBe('complete');
    expect(buildFinalHeartbeat(summary({ status: 'skipped' }))).toBeNull();
    const failed = buildFinalHeartbeat(summary({ status: 'failed', message: 'Google 재인증이 필요합니다' }))!;
    expect(failed.kind).toBe('fail');
    expect(failed.payload.errorCode).toBe('DRIVE_REAUTH');
    const partial = buildFinalHeartbeat(
      summary({ status: 'completed_with_errors', results: [{ repository_id: 'a', outcome: 'created' }, { repository_id: 'c', outcome: 'pending_upload', message: '업로드 미완료' }] }),
    )!;
    expect(partial.kind).toBe('fail');
    expect(partial.payload.errorCode).toBe('UPLOAD_PENDING');
    // 원격에서 지운 저장소는 실패로 보지 않는다
    const missing = buildFinalHeartbeat(
      summary({ status: 'completed_with_errors', results: [{ repository_id: 'a', outcome: 'unchanged' }, { repository_id: 'gone', outcome: 'remote_unavailable', message: '원격 목록에서 사라짐 — Drive 백업 유지' }] }),
    )!;
    expect(missing.kind).toBe('complete');
    expect((missing.payload.message as string).length).toBeLessThanOrEqual(500);
  });

  it('원격에서 사라진 저장소는 실패 수에 넣지 않고, 접근 실패와 전부 사라진 경우는 실패로 센다', () => {
    const gone = { repository_id: 'gone', outcome: 'remote_unavailable' as const, message: '원격 목록에서 사라짐 — Drive 백업 유지' };
    const ok = { repository_id: 'a', outcome: 'unchanged' as const };
    const partly = summary({ results: [ok, gone] });
    tallyResults(partly);
    expect(partly).toMatchObject({ unchanged_count: 1, failed_count: 0, pending_count: 0 });

    const denied = summary({ results: [ok, gone, { repository_id: 'b', outcome: 'remote_unavailable', message: 'Repository not found' }, { repository_id: 'c', outcome: 'failed' }] });
    tallyResults(denied);
    expect(denied.failed_count).toBe(2);

    const all = summary({ results: [gone] });
    tallyResults(all);
    expect(all.failed_count).toBe(1);
    expect(buildFinalHeartbeat(all)!.kind).toBe('fail');
  });

  it('잠자기를 뺀 실제 작업 시간을 metrics.activeSeconds로 보낸다(없으면 생략)', () => {
    const withActive = buildFinalHeartbeat(summary({ active_seconds: 640 }))!;
    expect((withActive.payload.metrics as Record<string, number>).activeSeconds).toBe(640);
    const without = buildFinalHeartbeat(summary({}))!;
    expect('activeSeconds' in (without.payload.metrics as Record<string, number>)).toBe(false);
  });

  it('실제 작업 시간 측정은 macOS·Linux에서만 값을 내고, 잠자기 방지는 macOS가 아니면 아무것도 하지 않는다', () => {
    expect(typeof activeTimer('darwin')()).toBe('number');
    expect(typeof activeTimer('linux')()).toBe('number');
    expect(activeTimer('win32')()).toBeNull();
    // -s가 없으면 새벽 예약(dark wake)에서 백업 도중 다시 잠든다
    expect(caffeinateArgs(123)).toEqual(['-i', '-s', '-w', '123']);
    const release = keepAwake('win32');
    expect(() => release()).not.toThrow();
  });

  // 2026-12-15·16: 예약 백업이 start만 보내고 응답 없는 대기에 걸려 HQ에서 몇 시간째 running으로 남음
  describe('멈춘 실행도 반드시 complete/fail로 끝난다', () => {
    const hang = () => new Promise<never>(() => undefined);

    it('최대 실행 시간을 넘기면 중단하고 fail(RUN_TIMEOUT)을 보내며 락을 푼다', async () => {
      await ctx.creds.set(CredentialKeys.hqHeartbeatSecret, SECRET);
      ctx.folders.ensureStructure = hang as never;
      const t0 = Date.now();
      const s = await runBackupAgent(ctx, { trigger: 'schedule', maxRunMs: 300, handleSignals: false });
      expect(Date.now() - t0).toBeLessThan(10_000);
      expect(s.status).toBe('failed');
      expect(s.error_code).toBe('RUN_TIMEOUT');
      expect(received.map((r) => r.path)).toEqual(['/api/v1/heartbeat/start', '/api/v1/heartbeat/fail']);
      const fail = JSON.parse(received[1]!.body);
      expect(fail).toMatchObject({ runId: s.job_id, stage: 'failed', errorCode: 'RUN_TIMEOUT' });
      expect(existsSync(ctx.paths.lockFile)).toBe(false);
    });

    it('종료 신호를 받으면 fail(RUN_KILLED)을 보내고 끝난다', async () => {
      await ctx.creds.set(CredentialKeys.hqHeartbeatSecret, SECRET);
      ctx.folders.ensureStructure = hang as never;
      const run = runBackupAgent(ctx, { trigger: 'schedule', maxRunMs: 60_000 });
      await new Promise((r) => setTimeout(r, 200));
      process.emit('SIGTERM', 'SIGTERM');
      const s = await run;
      expect(s.error_code).toBe('RUN_KILLED');
      expect(received.map((r) => r.path)).toEqual(['/api/v1/heartbeat/start', '/api/v1/heartbeat/fail']);
      expect(process.listenerCount('SIGTERM')).toBe(0);
    });

    it('마무리의 Drive 로그 보관이 멈춰도 complete/fail은 먼저 나가고 실행은 끝난다', async () => {
      await ctx.creds.set(CredentialKeys.hqHeartbeatSecret, SECRET);
      const orig = ctx.drive.createSmallFile.bind(ctx.drive);
      ctx.drive.createSmallFile = ((...args: Parameters<typeof orig>) =>
        args[4]?.repovault_role === 'backup-log' ? hang() : orig(...args)) as typeof orig;
      const s = await runBackupAgent(ctx, { trigger: 'manual', finalizeTimeoutMs: 300, handleSignals: false });
      expect(s.status).not.toBe('running');
      expect(received).toHaveLength(2);
      expect(received[1]!.path).toMatch(/\/api\/v1\/heartbeat\/(complete|fail)$/);
    });

    it('Drive 요청은 응답이 없으면 제한 시간 뒤 네트워크 오류로 끝난다', async () => {
      const never: typeof fetch = (_u, init) =>
        new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)));
      const client = new GoogleDriveClient(new StaticTokenProvider('t'), { fetchImpl: never, maxRetries: 1, retryBaseMs: 1, requestTimeoutMs: 100 });
      await expect(client.about()).rejects.toBeInstanceOf(DriveNetworkError);
    });
  });
});

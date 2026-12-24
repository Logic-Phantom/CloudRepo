import { spawn, type ChildProcess } from 'node:child_process';

/**
 * -i: 깨어 있는 Mac이 유휴 잠자기에 들어가지 않게 한다.
 * -s: 자던 Mac이 예약 때문에 화면을 끈 채 잠깐 깬 상태(dark wake)에서 다시 잠들지 않게 한다(전원 연결 중에만 유효).
 *     -i만으로는 이 상태를 막지 못해 2026-12-15·16 새벽 백업이 7.6시간·10.9시간 걸렸다(실제 작업은 약 20분).
 */
export function caffeinateArgs(pid: number): string[] {
  return ['-i', '-s', '-w', String(pid)];
}

/**
 * 백업 중 기기가 잠들지 않게 한다(macOS 전용, 실패해도 백업은 계속).
 * 예약 백업(03:00)이 진행 중일 때 Mac이 유휴 잠자기에 들어가면 깨어날 때까지 몇 시간 멈춰
 * 소요 시간이 크게 늘고 HQ에서 ‘실행 시간 급증’으로 보였다(2026-12-01: 03:02 시작 → 10:33 완료).
 * `-w <pid>`라 이 프로세스가 끝나면 caffeinate도 스스로 종료하므로 비정상 종료에도 남지 않는다.
 * 배터리 사용 중에 시스템이 강제로 재우는 경우는 막지 못한다 → activeSeconds로 보정한다.
 */
export function keepAwake(platform: NodeJS.Platform = process.platform): () => void {
  if (platform !== 'darwin' || process.env.REPOVAULT_NO_CAFFEINATE) return () => undefined;
  let child: ChildProcess | null = null;
  try {
    child = spawn('/usr/bin/caffeinate', caffeinateArgs(process.pid), { stdio: 'ignore' });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    child = null;
  }
  return () => {
    try {
      child?.kill();
    } catch {
      /* 이미 종료됨 */
    }
  };
}

/**
 * 실제로 깨어 있던 시간(잠자기 제외) 측정기.
 * process.hrtime은 macOS(mach 절대 시간)·Linux(CLOCK_MONOTONIC)에서 잠자기 중 멈춘다.
 * Windows의 성능 카운터는 잠자기 중에도 흐를 수 있어 값을 내지 않는다(HQ는 벽시계 소요로만 판단).
 */
export function activeTimer(platform: NodeJS.Platform = process.platform): () => number | null {
  const start = process.hrtime.bigint();
  const reliable = platform === 'darwin' || platform === 'linux';
  return () => (reliable ? Math.round(Number(process.hrtime.bigint() - start) / 1e9) : null);
}

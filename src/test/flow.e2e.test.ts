import { vi, describe, it, expect } from 'vitest';
import type { LauncherService, ScreenName } from '../types';
import { CHECK_DEFS } from '../types';

vi.mock('electron', () => ({ app: { isPackaged: false } }));

import { Flow, PREFLIGHT_MIN_MS } from '../main/flow';
import { devSamples } from '../mock/scenario';

// ── Minimal service: every step resolves immediately ─────────────────────────

const fastService: LauncherService = {
  async boot(onStep) {
    onStep(100, 'done');
    return { ok: true, value: undefined };
  },
  async login() {
    return { ok: true, value: { user: 'test#0001' } };
  },
  async checkGuild() {
    return {
      ok: true,
      value: { isMember: true, inviteUrl: '', licence: { status: 'none', expiresAt: null } },
    };
  },
  async redeem() {
    return { ok: true, value: { expiresInDays: 7 } };
  },
  async requestLicence() {
    return { ok: false, error: { code: 'E_INTERNAL', message: 'x' } };
  },
  async preflight(onCheck) {
    for (const { id, label } of CHECK_DEFS) {
      onCheck({ id, label, detail: 'ok', status: 'pass' });
    }
    return { ok: true, value: undefined };
  },
  async download(_onProgress, _signal) {
    return { ok: true, value: undefined };
  },
  async waitForTarget(_signal) {
    return { ok: true, value: undefined };
  },
  async launch(onSessionEnd) {
    setTimeout(() => onSessionEnd({ code: 'E_SESSION_LOST', message: 'Sitzung beendet.' }), 50);
    return { ok: true, value: undefined };
  },
};

// ── Helper: resolves once flow reaches the target screen ─────────────────────

function waitForScreen(flow: Flow, target: ScreenName): Promise<void> {
  if (flow.getState().screen === target) return Promise.resolve();
  return new Promise(resolve => {
    const unsub = flow.subscribe(s => {
      if (s.screen === target) {
        unsub();
        resolve();
      }
    });
  });
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('Flow e2e', () => {
  it('happy path boot → launch → E_SESSION_LOST arrives → screen becomes login', async () => {
    const flow = new Flow(fastService, false, 'success', devSamples);

    await flow.start();

    void flow.login();
    await waitForScreen(flow, 'license');
    // runGuildCheck completed: status 'none' → license screen

    void flow.redeem('ABCD-ABCD-ABCD');
    await waitForScreen(flow, 'ready');
    // preflight (at least PREFLIGHT_MIN_MS on screen) → download (500 ms timer) → ready

    const loginArrived = waitForScreen(flow, 'login');
    void flow.launch();
    // waitForTarget resolves immediately; onSessionEnd fires after 50 ms real time
    await loginArrived;

    expect(flow.getState().screen).toBe('login');
  });

  it('cancelWait during waitForTarget → screen returns to ready without hanging', () => {
    const abortableService: LauncherService = {
      ...fastService,
      waitForTarget: signal =>
        new Promise(resolve => {
          signal.addEventListener('abort', () =>
            resolve({ ok: false, error: { code: 'E_ABORTED', message: 'cancelled' } }),
          );
        }),
    };
    const flow = new Flow(abortableService, false, 'success', devSamples);
    flow.jumpTo('ready');

    void flow.launch();
    expect(flow.getState().screen).toBe('waiting');

    flow.cancelWait();
    expect(flow.getState().screen).toBe('ready');
  });

  it('waitForTarget returns E_TARGET_TIMEOUT → error screen', async () => {
    const timeoutService: LauncherService = {
      ...fastService,
      async waitForTarget() {
        return { ok: false, error: { code: 'E_TARGET_TIMEOUT', message: 'timeout' } };
      },
    };
    const flow = new Flow(timeoutService, false, 'success', devSamples);
    flow.jumpTo('ready');

    await flow.launch();

    expect(flow.getState().screen).toBe('error');
    expect(flow.getState().error?.code).toBe('E_TARGET_TIMEOUT');
  });

  it('preflight stays on screen long enough to be seen, then the download starts', async () => {
    const flow = new Flow(fastService, false, 'success', devSamples);
    await flow.start();
    void flow.login();
    await waitForScreen(flow, 'license');
    const started = Date.now();
    void flow.redeem('ABCD-ABCD-ABCD');
    await waitForScreen(flow, 'preflight');
    await waitForScreen(flow, 'download');
    expect(Date.now() - started).toBeGreaterThanOrEqual(PREFLIGHT_MIN_MS - 20);
  });

  it('download not on the server: plain message, logged by code, back leads to the start button', async () => {
    const logged: unknown[] = [];
    const missing: LauncherService = {
      ...fastService,
      async download() {
        return { ok: false, error: { code: 'E_NOT_FOUND', message: 'Unerwartete Antwort vom Server.' } };
      },
    };
    const flow = new Flow(missing, false, 'success', devSamples, (level, msg, fields) => logged.push({ level, msg, fields }));
    await flow.start();
    void flow.login();
    await waitForScreen(flow, 'license');
    void flow.redeem('ABCD-ABCD-ABCD');
    await waitForScreen(flow, 'error');
    const err = flow.getState().error;
    expect(flow.getState().screen).toBe('error');
    expect(err?.code).toBe('E_NOT_FOUND');
    expect(err?.message).toMatch(/gerade nicht verfügbar/);
    expect(logged).toContainEqual({ level: 'error', msg: 'fehler angezeigt', fields: { code: 'E_NOT_FOUND', from: 'download' } });

    flow.errorBack();
    expect(flow.getState().screen).toBe('ready');
  });

  it('launch service returns error → error screen, no crash', async () => {
    const failService: LauncherService = {
      ...fastService,
      async launch() {
        return { ok: false, error: { code: 'E_INTERNAL', message: 'crash' } };
      },
    };
    const flow = new Flow(failService, false, 'success', devSamples);
    flow.jumpTo('ready');

    await flow.launch();

    expect(flow.getState().screen).toBe('error');
    expect(flow.getState().error?.code).toBe('E_INTERNAL');
  });
});

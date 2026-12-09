import { ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import type { IpcChannel, IpcContract, ScenarioName, ScreenName } from '../types';
import { SCENARIOS, SCREENS, STATE_CHANNEL } from '../types';

const LICENSE_MAX_LENGTH = 14;

const ALLOWED_EXTERNAL_HOSTS = new Set(['discord.gg', 'discord.com']);

function isAllowedExternalUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    return ALLOWED_EXTERNAL_HOSTS.has(u.hostname.toLowerCase().replace(/\.$/, ''));
  } catch {
    return false;
  }
}
import type { Flow } from './flow';

type Args<C extends IpcChannel> = IpcContract[C]['args'];
type Ret<C extends IpcChannel> = IpcContract[C]['result'];
type Validator<C extends IpcChannel> = (args: unknown[]) => args is Args<C>;

const noArgs = (a: unknown[]): a is [] => a.length === 0;
// Format errors are reported to the user by the flow; here we only bound the input.
const licenseArg = (a: unknown[]): a is [string] =>
  a.length === 1 && typeof a[0] === 'string' && a[0].length <= LICENSE_MAX_LENGTH;
const scenarioArg = (a: unknown[]): a is [ScenarioName] =>
  a.length === 1 && SCENARIOS.includes(a[0] as ScenarioName);
const screenArg = (a: unknown[]): a is [ScreenName] =>
  a.length === 1 && SCREENS.includes(a[0] as ScreenName);

/** `applyScenario` is null outside development; the dev routes are then never registered. */
export function registerIpc(
  win: BrowserWindow,
  flow: Flow,
  indexUrl: string,
  applyScenario: ((s: ScenarioName) => void) | null,
): () => void {
  const channels: IpcChannel[] = [];

  /** Accept calls only from our own window and our own page, with validated arguments. */
  function handle<C extends IpcChannel>(
    channel: C,
    valid: Validator<C>,
    fn: (...args: Args<C>) => Ret<C> | Promise<Ret<C>>,
  ): void {
    channels.push(channel);
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      if (event.sender !== win.webContents || event.senderFrame?.url !== indexUrl) {
        throw new Error(`IPC ${channel}: unbekannter Absender`);
      }
      if (!valid(args)) throw new Error(`IPC ${channel}: ungültige Argumente`);
      return fn(...args);
    });
  }

  handle('app:get-state', noArgs, () => flow.getState());
  handle('app:login', noArgs, () => { void flow.login(); });
  handle('app:open-invite', noArgs, () => {
    const { inviteUrl } = flow.getState().guild;
    if (inviteUrl && isAllowedExternalUrl(inviteUrl)) {
      void shell.openExternal(inviteUrl);
    }
  });
  handle('app:redeem', licenseArg, key => { void flow.redeem(key); });
  // The thread URL comes from the Worker: open it only if it passes the same allowlist as the invite.
  handle('app:request-licence', noArgs, async () => {
    const url = await flow.requestLicence();
    if (url && isAllowedExternalUrl(url)) void shell.openExternal(url);
  });
  handle('app:preflight-retry', noArgs, () => flow.retryPreflight());
  handle('app:launch', noArgs, () => { void flow.launch(); });
  handle('app:error-retry', noArgs, () => flow.errorRetry());
  handle('app:error-back', noArgs, () => flow.errorBack());
  handle('window:minimize', noArgs, () => win.minimize());
  handle('window:close', noArgs, () => win.close());

  if (applyScenario) {
    handle('dev:set-scenario', scenarioArg, s => {
      applyScenario(s);
      flow.setScenario(s);
    });
    handle('dev:jump', screenArg, s => flow.jumpTo(s));
  }

  const unsubscribe = flow.subscribe(state => {
    if (!win.isDestroyed()) win.webContents.send(STATE_CHANNEL, state);
  });

  // before-quit + win.on('closed') can both fire before the process exits.
  // Guard so the second call is a no-op rather than operating on already-removed handlers.
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    for (const c of channels) ipcMain.removeHandler(c);
  };
}

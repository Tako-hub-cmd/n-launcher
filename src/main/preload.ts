import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { AppState, Bridge, IpcChannel, IpcContract } from '../types';
import { STATE_CHANNEL } from '../types';

// The only path from renderer to main. Each method maps to exactly one named channel;
// ipcRenderer itself is never handed to the page.
function invoke<C extends IpcChannel>(channel: C, ...args: IpcContract[C]['args']): Promise<IpcContract[C]['result']> {
  return ipcRenderer.invoke(channel, ...args);
}

const bridge: Bridge = {
  getState: () => invoke('app:get-state'),
  login: () => invoke('app:login'),
  openInvite: () => invoke('app:open-invite'),
  redeem: key => invoke('app:redeem', key),
  requestLicence: () => invoke('app:request-licence'),
  retryPreflight: () => invoke('app:preflight-retry'),
  launch: () => invoke('app:launch'),
  cancelWait: () => invoke('app:launch-cancel'),
  retryFromError: () => invoke('app:error-retry'),
  backFromError: () => invoke('app:error-back'),
  minimize: () => invoke('window:minimize'),
  close: () => invoke('window:close'),
  setScenario: s => invoke('dev:set-scenario', s),
  jumpTo: s => invoke('dev:jump', s),
  onState(cb) {
    const listener = (_e: IpcRendererEvent, state: AppState) => cb(state);
    ipcRenderer.on(STATE_CHANNEL, listener);
    return () => ipcRenderer.removeListener(STATE_CHANNEL, listener);
  },
};

contextBridge.exposeInMainWorld('bridge', bridge);

import { createSignal } from './signals';

export const MAX_CONCURRENT_DOWNLOADS = 2;

const ALERT_WINDOW_MS = 60 * 1000;
const JOIN_ALERT_THRESHOLD = 5;
const STRANGER_MESSAGE_ALERT_THRESHOLD = 15;
const ALERT_DURATION_MS = 6000;
const FLOOD_WAIT_PATTERN = /FLOOD_WAIT/i;
const JOIN_METHODS = new Set(['joinChannel', 'importChatInvite', 'joinChatlistInvite']);

export type RiskAlertKind = 'highFrequencyJoin' | 'highFrequencyMessages' | 'floodWait';

export type RiskAlert = {
  id: number;
  kind: RiskAlertKind;
  text: string;
};

export type DownloadQueueState = {
  activeCount: number;
  pendingCount: number;
};

type DownloadTask = {
  key: string;
  run: () => Promise<void>;
  onCancel?: NoneToVoidFunction;
  isCanceled: boolean;
  resolve: NoneToVoidFunction;
  promise: Promise<void>;
};

const queue: DownloadTask[] = [];
const activeTasks = new Map<string, DownloadTask>();
const queuedTasks = new Map<string, DownloadTask>();
const trustedChatIds = new Set<string>();

const [getRiskAlert, setRiskAlert] = createSignal<RiskAlert | undefined>();
const [getDownloadQueueState, setDownloadQueueState] = createSignal<DownloadQueueState>({
  activeCount: 0,
  pendingCount: 0,
});

const joinTimestamps: number[] = [];
const strangerMessageTimestamps: number[] = [];

let alertId = 0;
let alertTimer: number | undefined;

export { getRiskAlert, getDownloadQueueState };

export function enqueueDownload(
  key: string,
  run: () => Promise<void>,
  onCancel?: NoneToVoidFunction,
): Promise<void> {
  const existing = activeTasks.get(key) || queuedTasks.get(key);
  if (existing) {
    existing.onCancel = onCancel;
    return existing.promise;
  }

  let resolveTask!: NoneToVoidFunction;
  const promise = new Promise<void>((resolve) => {
    resolveTask = resolve;
  });

  const task: DownloadTask = {
    key,
    run,
    onCancel,
    isCanceled: false,
    resolve: resolveTask,
    promise,
  };

  queuedTasks.set(key, task);
  queue.push(task);
  updateDownloadState();
  processQueue();

  return promise;
}

export function cancelDownload(key: string) {
  const queued = queuedTasks.get(key);
  if (queued) {
    queued.isCanceled = true;
    queuedTasks.delete(key);
    const index = queue.indexOf(queued);
    if (index >= 0) queue.splice(index, 1);
    queued.onCancel?.();
    queued.resolve();
    updateDownloadState();
    return;
  }

  const active = activeTasks.get(key);
  if (active) {
    active.isCanceled = true;
    active.onCancel?.();
  }
}

export function cancelDownloadsByPrefix(prefix: string) {
  [...queuedTasks.keys(), ...activeTasks.keys()]
    .filter((key) => key.startsWith(prefix))
    .forEach(cancelDownload);
}

export function isDownloadPending(key: string) {
  return queuedTasks.has(key) || activeTasks.has(key);
}

export function setTrustedChatIds(chatIds: string[]) {
  trustedChatIds.clear();
  chatIds.forEach((chatId) => trustedChatIds.add(chatId));
}

export function reportRiskEvent(kind: RiskAlertKind) {
  const now = Date.now();

  if (kind === 'floodWait') {
    showRiskAlert('floodWait', '服务器提示操作过于频繁（FLOOD_WAIT），已自动放慢操作，请稍候再试');
    return;
  }

  if (kind === 'highFrequencyJoin') {
    pushTimestamp(joinTimestamps, now);
    if (joinTimestamps.length >= JOIN_ALERT_THRESHOLD) {
      joinTimestamps.length = 0;
      showRiskAlert('highFrequencyJoin', '短时间内加入了多个群组，已暂停高频操作以防账号受限');
    }
    return;
  }

  pushTimestamp(strangerMessageTimestamps, now);
  if (strangerMessageTimestamps.length >= STRANGER_MESSAGE_ALERT_THRESHOLD) {
    strangerMessageTimestamps.length = 0;
    showRiskAlert('highFrequencyMessages', '短时间内向陌生人发送了大量消息，建议稍后再试，避免触发风控');
  }
}

export function observeApiCall(fnName: string, args: unknown[]) {
  if (JOIN_METHODS.has(fnName)) {
    reportRiskEvent('highFrequencyJoin');
    return;
  }

  if (fnName !== 'sendMessage') return;

  const params = args[0] as { chat?: { id?: string; type?: string } } | undefined;
  const chat = params?.chat;
  if (chat?.type === 'chatTypePrivate' && chat.id && !trustedChatIds.has(chat.id)) {
    reportRiskEvent('highFrequencyMessages');
  }
}

export function observeApiError(err: unknown) {
  const message = (err as { message?: string } | undefined)?.message
    || (typeof err === 'string' ? err : '');
  if (FLOOD_WAIT_PATTERN.test(message)) {
    reportRiskEvent('floodWait');
  }
}

export function dismissRiskAlert() {
  if (alertTimer !== undefined) {
    window.clearTimeout(alertTimer);
    alertTimer = undefined;
  }
  setRiskAlert(undefined);
}

function processQueue() {
  while (activeTasks.size < MAX_CONCURRENT_DOWNLOADS && queue.length) {
    const task = queue.shift()!;
    if (task.isCanceled) continue;

    queuedTasks.delete(task.key);
    activeTasks.set(task.key, task);
    updateDownloadState();

    Promise.resolve()
      .then(task.run)
      .catch(() => undefined)
      .finally(() => {
        if (activeTasks.get(task.key) === task) {
          activeTasks.delete(task.key);
        }
        task.resolve();
        updateDownloadState();
        processQueue();
      });
  }
}

function updateDownloadState() {
  const state = {
    activeCount: activeTasks.size,
    pendingCount: queuedTasks.size,
  };
  const current = getDownloadQueueState();
  if (current.activeCount !== state.activeCount || current.pendingCount !== state.pendingCount) {
    setDownloadQueueState(state);
  }
}

function pushTimestamp(timestamps: number[], now: number) {
  timestamps.push(now);
  while (timestamps.length && now - timestamps[0] > ALERT_WINDOW_MS) {
    timestamps.shift();
  }
}

function showRiskAlert(kind: RiskAlertKind, text: string) {
  alertId += 1;
  const id = alertId;
  setRiskAlert({ id, kind, text });

  if (alertTimer !== undefined) {
    window.clearTimeout(alertTimer);
  }
  alertTimer = window.setTimeout(() => {
    alertTimer = undefined;
    if (getRiskAlert()?.id === id) {
      setRiskAlert(undefined);
    }
  }, ALERT_DURATION_MS);
}

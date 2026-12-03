import {
  apiFetch,
  clearAuthToken,
  setApiBase,
  setAuthToken,
  setUnauthorizedHandler,
  SseClient,
} from './api.js';
import { resolveRemoteConfig } from './configResolver.js';
import { formatBytes, GalleryController } from './gallery.js';
import { LocalIdbStore } from './idbStore.js';
import { RemoteViewerController } from './remoteViewer.js';

const appState = {
  authenticated: false,
  remoteUrl: '',
  settings: null,
  telemetry: null,
  storage: { totalCount: 0, totalBytes: 0, todayCount: 0, dates: [] },
  lastCapturesVersion: null,
  lastLatestCaptureId: null,
  remoteSyncTimer: null,
  remoteSyncInFlight: false,
  reconnectTimer: null,
  idbStore: new LocalIdbStore(),
  remoteController: null,
  gallery: null,
  sse: null,
};

const els = {
  connectingGate: document.getElementById('connectingGate'),
  connectingTitle: document.getElementById('connectingTitle'),
  connectingDesc: document.getElementById('connectingDesc'),
  retryConnectBtn: document.getElementById('retryConnectBtn'),
  loginGate: document.getElementById('loginGate'),
  loginForm: document.getElementById('loginForm'),
  loginPasscode: document.getElementById('loginPasscode'),
  togglePasscodeVis: document.getElementById('togglePasscodeVis'),
  loginError: document.getElementById('loginError'),
  appShell: document.getElementById('appShell'),
  brandDot: document.getElementById('brandDot'),
  todayCountBadge: document.getElementById('todayCountBadge'),
  headerArmBtn: document.getElementById('headerArmBtn'),
  headerArmLabel: document.getElementById('headerArmLabel'),
  signOutBtn: document.getElementById('signOutBtn'),
  liveStage: document.getElementById('liveStage'),
  remoteFeedImg: document.getElementById('remoteFeedImg'),
  liveOverlayCanvas: document.getElementById('liveOverlayCanvas'),
  stagePlaceholder: document.getElementById('stagePlaceholder'),
  hudStateBadge: document.getElementById('hudStateBadge'),
  hudStateText: document.getElementById('hudStateText'),
  hudPips: document.getElementById('hudPips'),
  hudClock: document.getElementById('hudClock'),
  hudFpsBadge: document.getElementById('hudFpsBadge'),
  hudViewersBadge: document.getElementById('hudViewersBadge'),
  manualSnapBtn: document.getElementById('manualSnapBtn'),
  toggleBoxesBtn: document.getElementById('toggleBoxesBtn'),
  toggleSoundBtn: document.getElementById('toggleSoundBtn'),
  fullscreenBtn: document.getElementById('fullscreenBtn'),
  statModelStatus: document.getElementById('statModelStatus'),
  statVerification: document.getElementById('statVerification'),
  statCadence: document.getElementById('statCadence'),
  cadenceBar: document.getElementById('cadenceBar'),
  statPersonCount: document.getElementById('statPersonCount'),
  statStorageText: document.getElementById('statStorageText'),
  storageMeterBar: document.getElementById('storageMeterBar'),
  statIdbText: document.getElementById('statIdbText'),
  viewAllCapturesBtn: document.getElementById('viewAllCapturesBtn'),
  setArmed: document.getElementById('setArmed'),
  setMinConfidence: document.getElementById('setMinConfidence'),
  valMinConfidence: document.getElementById('valMinConfidence'),
  setRequiredHits: document.getElementById('setRequiredHits'),
  setWindowSize: document.getElementById('setWindowSize'),
  setSpatialCheck: document.getElementById('setSpatialCheck'),
  setMinBoxArea: document.getElementById('setMinBoxArea'),
  valMinBoxArea: document.getElementById('valMinBoxArea'),
  setModelBase: document.getElementById('setModelBase'),
  setFlashlightEnabled: document.getElementById('setFlashlightEnabled'),
  setFlashlightSensitivity: document.getElementById('setFlashlightSensitivity'),
  valFlashlightSensitivity: document.getElementById('valFlashlightSensitivity'),
  setIgnoreStaticLeds: document.getElementById('setIgnoreStaticLeds'),
  setCaptureInterval: document.getElementById('setCaptureInterval'),
  valCaptureInterval: document.getElementById('valCaptureInterval'),
  setCooldownMs: document.getElementById('setCooldownMs'),
  valCooldownMs: document.getElementById('valCooldownMs'),
  setAutoPrune: document.getElementById('setAutoPrune'),
  setMaxCaptures: document.getElementById('setMaxCaptures'),
  setMaxStorageMB: document.getElementById('setMaxStorageMB'),
  setMaxRetentionDays: document.getElementById('setMaxRetentionDays'),
  settingsIdbSummary: document.getElementById('settingsIdbSummary'),
  clearIdbCacheBtn: document.getElementById('clearIdbCacheBtn'),
  pruneNowBtn: document.getElementById('pruneNowBtn'),
  clearAllCapturesBtn: document.getElementById('clearAllCapturesBtn'),
  toastContainer: document.getElementById('toastContainer'),
};

function showToast(message, type = 'info') {
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  els.toastContainer.appendChild(toast);
  setTimeout(() => toast.remove(), 3600);
}

function showConnectingScreen(title, desc) {
  els.appShell.classList.add('hidden');
  els.loginGate.classList.add('hidden');
  els.connectingGate.classList.remove('hidden');
  els.connectingTitle.textContent = title;
  els.connectingDesc.textContent = desc;
}

function showLoginGate() {
  stopRemoteAutoSync();
  els.connectingGate.classList.add('hidden');
  els.appShell.classList.add('hidden');
  els.loginGate.classList.remove('hidden');
  els.loginError.classList.add('hidden');
  els.loginPasscode.value = '';
  els.loginPasscode.focus();
}

function switchView(viewName) {
  document.querySelectorAll('.nav-tab').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.view === viewName);
  });
  document.querySelectorAll('.view').forEach((view) => {
    view.classList.toggle('active', view.id === `view-${viewName}`);
  });
  if (viewName === 'captures') {
    appState.gallery?.refresh();
  }
}

function renderPips(hits, windowSize, state) {
  const count = Math.max(2, Number(windowSize) || 5);
  els.hudPips.innerHTML = '';
  for (let i = 0; i < count; i += 1) {
    const pip = document.createElement('span');
    pip.className = 'verify-pip';
    if (i < hits) {
      pip.classList.add(state === 'CONFIRMED' ? 'confirmed' : 'active');
    }
    els.hudPips.appendChild(pip);
  }
}

function updateStorageUI(stats) {
  if (!stats) return;
  appState.storage = stats;
  if (stats.version !== undefined) appState.lastCapturesVersion = stats.version;
  if (stats.latestId !== undefined) appState.lastLatestCaptureId = stats.latestId;
  els.todayCountBadge.textContent = String(stats.todayCount || 0);
  const maxMB = appState.settings?.maxStorageMB || 500;
  const pct = Math.min(100, Math.round(((stats.totalBytes || 0) / (maxMB * 1024 * 1024)) * 100));
  els.statStorageText.textContent = `${formatBytes(stats.totalBytes)} / ${maxMB} MB`;
  els.storageMeterBar.style.width = `${pct}%`;
}

function updateIdbStatsUI(stats) {
  if (!stats) return;
  const synced = stats.syncedCount || 0;
  els.statIdbText.textContent = `${synced} cached`;
  els.settingsIdbSummary.textContent = `${synced} cached (${formatBytes(stats.totalBytes || 0)})`;
}

function updateTelemetryUI(t) {
  if (!t) return;
  appState.telemetry = t;

  const cameraActive = Boolean(t.cameraActive);
  const armed = t.armed !== false;

  els.stagePlaceholder.classList.toggle('hidden', cameraActive);
  els.hudStateBadge.className = 'hud-pill';
  els.brandDot.className = 'brand-dot';

  if (!cameraActive) {
    els.hudStateText.textContent = 'STANDBY';
  } else if (!armed) {
    els.hudStateText.textContent = 'DISARMED';
  } else if (t.state === 'CONFIRMED') {
    els.hudStateBadge.classList.add('state-confirmed');
    els.brandDot.classList.add('alert');
    const sec = ((appState.settings?.captureIntervalMs || 2000) / 1000).toFixed(1);
    const labelPrefix = t.detectionKind === 'flashlight' ? 'FLASHLIGHT DETECTED' : 'PERSON DETECTED';
    els.hudStateText.textContent = `${labelPrefix} · ${sec}S CAPTURE`;
  } else if (t.state === 'VERIFYING') {
    els.hudStateBadge.classList.add('state-verifying');
    els.brandDot.classList.add('live');
    els.hudStateText.textContent = `VERIFYING ${t.hits || 0}/${t.windowSize || 5}`;
  } else if (t.state === 'COOLDOWN') {
    els.hudStateBadge.classList.add('state-cooldown');
    els.brandDot.classList.add('live');
    els.hudStateText.textContent = 'COOLDOWN';
  } else {
    els.hudStateBadge.classList.add('state-armed');
    els.brandDot.classList.add('live');
    els.hudStateText.textContent =
      t.isDark && appState.settings?.flashlightEnabled !== false ? 'NIGHT · CLEAR' : 'ARMED · CLEAR';
  }

  renderPips(t.hits || 0, t.windowSize || 5, t.state);
  els.hudFpsBadge.textContent = `${Number(t.fps || 0).toFixed(1)} FPS`;
  els.statModelStatus.textContent =
    t.modelStatus === 'ready'
      ? 'COCO-SSD Ready'
      : t.modelStatus === 'loading'
      ? 'Loading Model...'
      : t.modelStatus === 'error'
      ? 'Model Error'
      : 'Idle';
  els.statVerification.textContent = `${t.hits || 0} / ${t.windowSize || 5} · req ${t.requiredHits || 4}`;
  els.statPersonCount.textContent = String(t.personCount || 0);

  const intervalMs = appState.settings?.captureIntervalMs || 2000;
  els.statCadence.textContent = `Every ${(intervalMs / 1000).toFixed(1)}s`;
  if (t.state === 'CONFIRMED' && cameraActive) {
    const remaining = Math.max(0, Number(t.nextCaptureInMs) || 0);
    const pct = Math.min(100, Math.max(0, Math.round(((intervalMs - remaining) / intervalMs) * 100)));
    els.cadenceBar.style.width = `${pct}%`;
  } else {
    els.cadenceBar.style.width = '0%';
  }

  appState.remoteController?.updateTelemetry(t);
}

function updateViewersUI(viewers) {
  if (!viewers) return;
  const count = viewers.remoteStreamViewers || 0;
  els.hudViewersBadge.textContent = `${count} watching`;
  els.hudViewersBadge.classList.toggle('hidden', count === 0);
}

function renderSettingsUI(s) {
  if (!s) return;
  appState.settings = s;

  els.headerArmBtn.classList.toggle('armed', s.armed);
  els.headerArmLabel.textContent = s.armed ? 'Armed' : 'Disarmed';
  els.setArmed.checked = Boolean(s.armed);
  els.setMinConfidence.value = String(Math.round(s.minConfidence * 100));
  els.valMinConfidence.textContent = `${Math.round(s.minConfidence * 100)}%`;
  els.setRequiredHits.value = String(s.requiredHits);
  els.setWindowSize.value = String(s.windowSize);
  els.setRequiredHits.max = String(s.windowSize);
  els.setSpatialCheck.checked = Boolean(s.spatialCheck);
  els.setMinBoxArea.value = String(Math.round(s.minBoxArea * 1000) / 10);
  els.valMinBoxArea.textContent = `${(s.minBoxArea * 100).toFixed(1)}%`;
  els.setModelBase.value = s.modelBase;
  els.setFlashlightEnabled.checked = s.flashlightEnabled !== false;
  const flashPct = Math.round((s.flashlightSensitivity ?? 0.65) * 100);
  els.setFlashlightSensitivity.value = String(flashPct);
  els.valFlashlightSensitivity.textContent = `${flashPct}%`;
  els.setIgnoreStaticLeds.checked = s.ignoreStaticLeds !== false;
  els.setCaptureInterval.value = String(s.captureIntervalMs / 1000);
  els.valCaptureInterval.textContent = `${(s.captureIntervalMs / 1000).toFixed(1)}s`;
  els.setCooldownMs.value = String(s.cooldownMs / 1000);
  els.valCooldownMs.textContent = `${(s.cooldownMs / 1000).toFixed(1)}s`;
  els.setAutoPrune.checked = s.autoPrune !== false;
  els.setMaxCaptures.value = String(s.maxCaptures ?? 500);
  els.setMaxStorageMB.value = String(s.maxStorageMB);
  els.setMaxRetentionDays.value = String(s.maxRetentionDays);

  updateStorageUI(appState.storage);
}

function stopRemoteAutoSync() {
  clearInterval(appState.remoteSyncTimer);
  appState.remoteSyncTimer = null;
  appState.remoteSyncInFlight = false;
}

async function syncRemoteSnapshot({ forceGallery = false } = {}) {
  if (!appState.authenticated || appState.remoteSyncInFlight) return;
  appState.remoteSyncInFlight = true;
  try {
    const statusData = await apiFetch('/api/status');
    if (statusData.settings && JSON.stringify(statusData.settings) !== JSON.stringify(appState.settings)) {
      renderSettingsUI(statusData.settings);
    }
    updateViewersUI(statusData.viewers);
    updateTelemetryUI(statusData.telemetry);

    const nextVer = statusData.storage?.version;
    const nextLatest = statusData.storage?.latestId;
    const capturesChanged =
      forceGallery ||
      (nextVer !== undefined && nextVer !== appState.lastCapturesVersion) ||
      (nextLatest !== undefined && nextLatest !== appState.lastLatestCaptureId);

    if (capturesChanged) {
      updateStorageUI(statusData.storage);
      await appState.gallery?.syncLatest({ silent: true });
    } else if (statusData.storage) {
      updateStorageUI(statusData.storage);
    }
  } catch {
    // Ignore transient errors
  } finally {
    appState.remoteSyncInFlight = false;
  }
}

function startRemoteAutoSync() {
  stopRemoteAutoSync();
  appState.remoteSyncTimer = setInterval(() => {
    if (document.visibilityState === 'visible') {
      syncRemoteSnapshot({ forceGallery: false });
    }
  }, 2000);
}

async function patchSettings(patch) {
  try {
    const res = await apiFetch('/api/settings', { method: 'PATCH', body: patch });
    if (res.storage) updateStorageUI(res.storage);
    renderSettingsUI(res.settings);
    if (res.prunedIds?.length > 0) {
      appState.gallery?.handleCapturesDeleted({ deletedIds: res.prunedIds, stats: res.storage });
      showToast(`Auto-cleanup removed ${res.prunedIds.length} old capture(s).`, 'info');
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function enterAuthenticatedApp() {
  appState.authenticated = true;
  els.connectingGate.classList.add('hidden');
  els.loginGate.classList.add('hidden');
  els.appShell.classList.remove('hidden');

  await appState.idbStore.open();

  if (!appState.gallery) {
    appState.gallery = new GalleryController({
      idbStore: appState.idbStore,
      onStatsChange: updateStorageUI,
      onIdbStatsChange: updateIdbStatsUI,
      onToast: showToast,
    });
  }

  if (!appState.remoteController) {
    appState.remoteController = new RemoteViewerController({
      imgEl: els.remoteFeedImg,
      overlayCanvas: els.liveOverlayCanvas,
    });
  }
  appState.remoteController.start();

  const statusData = await apiFetch('/api/status');
  renderSettingsUI(statusData.settings);
  updateStorageUI(statusData.storage);
  updateViewersUI(statusData.viewers);
  updateTelemetryUI(statusData.telemetry);

  await appState.gallery.refresh();
  updateIdbStatsUI(await appState.idbStore.getStats());

  if (appState.sse) appState.sse.disconnect();
  appState.sse = new SseClient({
    init: (data) => {
      if (data.settings) renderSettingsUI(data.settings);
      const storageChanged =
        data.storage &&
        ((data.storage.version !== undefined && data.storage.version !== appState.lastCapturesVersion) ||
          (data.storage.latestId !== undefined && data.storage.latestId !== appState.lastLatestCaptureId));
      if (data.storage) updateStorageUI(data.storage);
      if (storageChanged) appState.gallery?.syncLatest({ silent: true });
      if (data.viewers) updateViewersUI(data.viewers);
      if (data.telemetry) updateTelemetryUI(data.telemetry);
    },
    status: (data) => {
      if (data.telemetry) updateTelemetryUI(data.telemetry);
      if (data.viewers) updateViewersUI(data.viewers);
    },
    viewers: (data) => {
      if (data.viewers) updateViewersUI(data.viewers);
    },
    settings: (data) => {
      if (data.settings) renderSettingsUI(data.settings);
    },
    capture: (data) => {
      appState.gallery?.handleCaptureAdded(data);
    },
    capture_deleted: (data) => {
      appState.gallery?.handleCapturesDeleted(data);
    },
  });
  appState.sse.connect();
  startRemoteAutoSync();
}

async function bootstrapRemoteHost() {
  clearTimeout(appState.reconnectTimer);
  showConnectingScreen('Connecting to LabSecure', 'Fetching active Remote HTTPS URL from admin config...');

  const cfg = await resolveRemoteConfig();
  if (!cfg.remoteUrl) {
    showConnectingScreen(
      'Waiting for Admin URL',
      'No Remote HTTPS URL has been published yet. Open your PC Admin Console → Settings → GitHub Pages Admin Sync and publish the active tunnel URL.'
    );
    appState.reconnectTimer = setTimeout(bootstrapRemoteHost, 10000);
    return;
  }

  appState.remoteUrl = cfg.remoteUrl;
  setApiBase(cfg.remoteUrl);

  try {
    const session = await apiFetch('/api/auth/session');
    if (session.authenticated) {
      await enterAuthenticatedApp();
    } else {
      showLoginGate();
    }
  } catch {
    showConnectingScreen(
      'Camera Host Offline',
      'Could not reach the published camera host URL yet. Make sure LabSecure is running on your PC, then retry.'
    );
    appState.reconnectTimer = setTimeout(bootstrapRemoteHost, 10000);
  }
}

function bindUIEvents() {
  els.retryConnectBtn.addEventListener('click', () => bootstrapRemoteHost());

  document.querySelectorAll('.nav-tab').forEach((tab) => {
    tab.addEventListener('click', () => switchView(tab.dataset.view));
  });
  els.viewAllCapturesBtn.addEventListener('click', () => switchView('captures'));

  els.headerArmBtn.addEventListener('click', () => {
    patchSettings({ armed: !appState.settings?.armed });
  });

  els.manualSnapBtn.addEventListener('click', async () => {
    try {
      await apiFetch('/api/command', { method: 'POST', body: { type: 'manual_snapshot' } });
      showToast('Snapshot requested from camera host.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  let boxesVisible = true;
  els.toggleBoxesBtn.addEventListener('click', () => {
    boxesVisible = !boxesVisible;
    els.toggleBoxesBtn.classList.toggle('active', boxesVisible);
    els.toggleBoxesBtn.textContent = boxesVisible ? 'Boxes On' : 'Boxes Off';
    appState.remoteController?.setShowBoxes(boxesVisible);
  });

  let soundEnabled = false;
  els.toggleSoundBtn.addEventListener('click', () => {
    soundEnabled = !soundEnabled;
    els.toggleSoundBtn.classList.toggle('active', soundEnabled);
    els.toggleSoundBtn.textContent = soundEnabled ? 'Chime On' : 'Chime Off';
    if (appState.remoteController) appState.remoteController.soundEnabled = soundEnabled;
  });

  const stageShell = els.liveStage.parentElement;
  const stageColumn = stageShell?.parentElement;
  const updateFullscreenLabel = () => {
    const isFull =
      Boolean(document.fullscreenElement) || stageColumn?.classList.contains('mobile-fullscreen');
    els.fullscreenBtn.textContent = isFull ? 'Exit Full' : 'Fullscreen';
    appState.remoteController?.redrawOverlay();
  };

  els.fullscreenBtn.addEventListener('click', () => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
      return;
    }
    if (stageColumn?.classList.contains('mobile-fullscreen')) {
      stageColumn.classList.remove('mobile-fullscreen');
      updateFullscreenLabel();
      return;
    }
    const target = stageShell || els.liveStage;
    if (typeof target.requestFullscreen === 'function') {
      target
        .requestFullscreen()
        .then(updateFullscreenLabel)
        .catch(() => {
          stageColumn?.classList.add('mobile-fullscreen');
          updateFullscreenLabel();
        });
    } else {
      stageColumn?.classList.add('mobile-fullscreen');
      updateFullscreenLabel();
    }
  });
  document.addEventListener('fullscreenchange', updateFullscreenLabel);

  window.addEventListener('resize', () => appState.remoteController?.redrawOverlay());

  // Settings
  els.setArmed.addEventListener('change', () => patchSettings({ armed: els.setArmed.checked }));
  els.setSpatialCheck.addEventListener('change', () =>
    patchSettings({ spatialCheck: els.setSpatialCheck.checked })
  );
  els.setModelBase.addEventListener('change', () =>
    patchSettings({ modelBase: els.setModelBase.value })
  );
  els.setFlashlightEnabled.addEventListener('change', () =>
    patchSettings({ flashlightEnabled: els.setFlashlightEnabled.checked })
  );
  els.setFlashlightSensitivity.addEventListener('input', () => {
    els.valFlashlightSensitivity.textContent = `${els.setFlashlightSensitivity.value}%`;
  });
  els.setFlashlightSensitivity.addEventListener('change', () =>
    patchSettings({ flashlightSensitivity: Number(els.setFlashlightSensitivity.value) / 100 })
  );
  els.setIgnoreStaticLeds.addEventListener('change', () =>
    patchSettings({ ignoreStaticLeds: els.setIgnoreStaticLeds.checked })
  );
  els.setMinConfidence.addEventListener('input', () => {
    els.valMinConfidence.textContent = `${els.setMinConfidence.value}%`;
  });
  els.setMinConfidence.addEventListener('change', () =>
    patchSettings({ minConfidence: Number(els.setMinConfidence.value) / 100 })
  );

  const syncWindowHits = () => {
    const windowSize = Number(els.setWindowSize.value);
    const requiredHits = Math.min(windowSize, Number(els.setRequiredHits.value));
    patchSettings({ windowSize, requiredHits });
  };
  els.setRequiredHits.addEventListener('change', syncWindowHits);
  els.setWindowSize.addEventListener('change', syncWindowHits);

  els.setMinBoxArea.addEventListener('input', () => {
    els.valMinBoxArea.textContent = `${Number(els.setMinBoxArea.value).toFixed(1)}%`;
  });
  els.setMinBoxArea.addEventListener('change', () =>
    patchSettings({ minBoxArea: Number(els.setMinBoxArea.value) / 100 })
  );
  els.setCaptureInterval.addEventListener('input', () => {
    els.valCaptureInterval.textContent = `${Number(els.setCaptureInterval.value).toFixed(1)}s`;
  });
  els.setCaptureInterval.addEventListener('change', () =>
    patchSettings({ captureIntervalMs: Math.round(Number(els.setCaptureInterval.value) * 1000) })
  );
  els.setCooldownMs.addEventListener('input', () => {
    els.valCooldownMs.textContent = `${Number(els.setCooldownMs.value).toFixed(1)}s`;
  });
  els.setCooldownMs.addEventListener('change', () =>
    patchSettings({ cooldownMs: Math.round(Number(els.setCooldownMs.value) * 1000) })
  );
  els.setAutoPrune.addEventListener('change', () =>
    patchSettings({ autoPrune: els.setAutoPrune.checked })
  );
  els.setMaxCaptures.addEventListener('change', () =>
    patchSettings({ maxCaptures: Number(els.setMaxCaptures.value) })
  );
  els.setMaxStorageMB.addEventListener('change', () =>
    patchSettings({ maxStorageMB: Number(els.setMaxStorageMB.value) })
  );
  els.setMaxRetentionDays.addEventListener('change', () =>
    patchSettings({ maxRetentionDays: Number(els.setMaxRetentionDays.value) })
  );

  els.clearIdbCacheBtn.addEventListener('click', async () => {
    await appState.idbStore.clearSyncedCache();
    updateIdbStatsUI(await appState.idbStore.getStats());
    showToast('Browser IndexedDB cache cleared.', 'success');
  });

  els.pruneNowBtn.addEventListener('click', async () => {
    try {
      const res = await apiFetch('/api/captures/prune', { method: 'POST', body: {} });
      const count = res.deletedIds?.length || 0;
      if (count > 0) {
        appState.gallery?.handleCapturesDeleted({ deletedIds: res.deletedIds, stats: res.stats });
      }
      showToast(count > 0 ? `Cleaned up ${count} old capture(s).` : 'Storage is within limits.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  els.clearAllCapturesBtn.addEventListener('click', async () => {
    if (!window.confirm('Delete ALL stored captures permanently?')) return;
    try {
      await apiFetch('/api/captures/bulk-delete', { method: 'POST', body: { all: true } });
      await appState.idbStore.clearAllCaptures();
      updateIdbStatsUI(await appState.idbStore.getStats());
      showToast('All captures cleared.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  els.signOutBtn.addEventListener('click', async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    clearAuthToken();
    appState.authenticated = false;
    stopRemoteAutoSync();
    appState.sse?.disconnect();
    appState.remoteController?.stop();
    showLoginGate();
  });

  const recoverRemote = async () => {
    if (!appState.authenticated) return;
    await syncRemoteSnapshot({ forceGallery: true });
    appState.sse?.connect();
    appState.remoteController?.handleResume();
  };

  window.addEventListener('online', recoverRemote);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') recoverRemote();
  });
}

function startClock() {
  const updateClock = () => {
    els.hudClock.textContent = new Date().toLocaleTimeString([], { hour12: false });
  };
  updateClock();
  setInterval(updateClock, 1000);
}

async function init() {
  setUnauthorizedHandler(() => {
    appState.authenticated = false;
    stopRemoteAutoSync();
    appState.sse?.disconnect();
    appState.remoteController?.stop();
    showLoginGate();
  });

  els.togglePasscodeVis.addEventListener('click', () => {
    els.loginPasscode.type = els.loginPasscode.type === 'password' ? 'text' : 'password';
  });

  els.loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    els.loginError.classList.add('hidden');
    try {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: { passcode: els.loginPasscode.value },
      });
      if (res.authenticated) {
        if (res.token) setAuthToken(res.token);
        await enterAuthenticatedApp();
      }
    } catch (err) {
      els.loginError.textContent = err.message;
      els.loginError.classList.remove('hidden');
    }
  });

  bindUIEvents();
  startClock();
  await bootstrapRemoteHost();
}

document.addEventListener('DOMContentLoaded', init);

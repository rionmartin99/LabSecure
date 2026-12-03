import { authMediaUrl } from './api.js';
import { renderDetectionsOverlay } from './overlay.js';

function playAlertChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(587.33, now);
    osc1.frequency.setValueAtTime(783.99, now + 0.11);
    gain1.gain.setValueAtTime(0.001, now);
    gain1.gain.exponentialRampToValueAtTime(0.12, now + 0.03);
    gain1.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);

    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + 0.36);
    setTimeout(() => ctx.close().catch(() => {}), 500);
  } catch {
    // Ignore autoplay-blocked audio context
  }
}

export class RemoteViewerController {
  constructor({ imgEl, overlayCanvas }) {
    this.imgEl = imgEl;
    this.imgEl.decoding = 'async';
    this.overlayCanvas = overlayCanvas;
    this.active = false;
    this.showBoxes = true;
    this.soundEnabled = false;
    this.telemetry = {};
    this.prevState = 'IDLE';
    this._mode = 'idle';
    this._connectStartedAt = 0;
    this._lastImgLoadAt = 0;
    this._watchdogTimer = null;
    this._pollTimer = null;
    this._mjpegRetryTimer = null;
    this._pollInFlight = false;

    this._onImgLoad = () => {
      this._lastImgLoadAt = Date.now();
      if (this.active && this.telemetry.cameraActive) {
        this.imgEl.classList.remove('hidden');
      }
      this.redrawOverlay();
    };

    this._onImgError = () => {
      if (this.active && this.telemetry.cameraActive && this._mode === 'mjpeg') {
        this._startLatestFallback();
      }
    };

    this.imgEl.addEventListener('load', this._onImgLoad);
    this.imgEl.addEventListener('error', this._onImgError);
  }

  start() {
    if (this.active) return;
    this.active = true;
    if (this.telemetry.cameraActive) {
      this._startMjpeg();
    }
  }

  stop() {
    this.active = false;
    this._stopStreams();
    this.redrawOverlay();
  }

  handleResume() {
    if (!this.active) return;
    if (this.telemetry.cameraActive) {
      this._startMjpeg();
    }
  }

  _clearTimers() {
    clearTimeout(this._watchdogTimer);
    clearInterval(this._pollTimer);
    clearTimeout(this._mjpegRetryTimer);
    this._watchdogTimer = null;
    this._pollTimer = null;
    this._mjpegRetryTimer = null;
    this._pollInFlight = false;
  }

  _stopStreams() {
    this._clearTimers();
    this._mode = 'idle';
    this.imgEl.removeAttribute('src');
    this.imgEl.classList.add('hidden');
  }

  _startMjpeg() {
    if (!this.active || !this.telemetry.cameraActive) return;
    this._clearTimers();
    this._mode = 'mjpeg';
    this._connectStartedAt = Date.now();
    this.imgEl.classList.remove('hidden');
    this.imgEl.src = authMediaUrl(`/api/stream/mjpeg?t=${Date.now()}`);

    this._watchdogTimer = setTimeout(() => {
      if (!this.active || !this.telemetry.cameraActive || this._mode !== 'mjpeg') return;
      const hasLoadedFrame =
        this.imgEl.naturalWidth > 0 && this._lastImgLoadAt >= this._connectStartedAt;
      if (!hasLoadedFrame) {
        this._startLatestFallback();
      }
    }, 2200);
  }

  _startLatestFallback() {
    if (!this.active || !this.telemetry.cameraActive) return;
    this._clearTimers();
    this._mode = 'fallback';
    this.imgEl.classList.remove('hidden');

    const pullFrame = () => {
      if (!this.active || !this.telemetry.cameraActive || this._mode !== 'fallback') return;
      if (this._pollInFlight) return;
      this._pollInFlight = true;

      const loader = new Image();
      const url = authMediaUrl(`/api/stream/latest.jpg?t=${Date.now()}`);
      loader.onload = () => {
        this._pollInFlight = false;
        if (!this.active || !this.telemetry.cameraActive || this._mode !== 'fallback') return;
        this.imgEl.src = url;
        this.imgEl.classList.remove('hidden');
        this.redrawOverlay();
      };
      loader.onerror = () => {
        this._pollInFlight = false;
      };
      loader.src = url;
    };

    pullFrame();
    this._pollTimer = setInterval(pullFrame, 350);

    this._mjpegRetryTimer = setTimeout(() => {
      if (this.active && this.telemetry.cameraActive && this._mode === 'fallback') {
        this._startMjpeg();
      }
    }, 15000);
  }

  setShowBoxes(visible) {
    this.showBoxes = Boolean(visible);
    this.redrawOverlay();
  }

  updateTelemetry(telemetry = {}) {
    this.telemetry = telemetry;

    if (telemetry.state === 'CONFIRMED' && this.prevState !== 'CONFIRMED' && this.soundEnabled) {
      playAlertChime();
    }
    this.prevState = telemetry.state || 'IDLE';

    if (this.active) {
      if (telemetry.cameraActive) {
        if (this._mode === 'idle') {
          this._startMjpeg();
        } else {
          this.imgEl.classList.remove('hidden');
        }
      } else if (this._mode !== 'idle') {
        this._stopStreams();
      }
    }

    this.redrawOverlay();
  }

  redrawOverlay() {
    renderDetectionsOverlay(this.overlayCanvas, {
      detections: this.telemetry.detections || [],
      state: this.telemetry.state || 'IDLE',
      mediaWidth: this.imgEl.naturalWidth || this.telemetry.width || 1280,
      mediaHeight: this.imgEl.naturalHeight || this.telemetry.height || 720,
      visible: this.active && Boolean(this.telemetry.cameraActive) && this.showBoxes,
    });
  }
}

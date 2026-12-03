import { apiFetch, authMediaUrl, getAuthToken } from './api.js';
import { exportAnnotatedJpeg, renderDetectionsOverlay } from './overlay.js';

function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleTimeString([], { hour12: false });
}

function formatDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour12: false })}`;
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export class GalleryController {
  constructor({
    idbStore = null,
    onStatsChange = () => {},
    onIdbStatsChange = () => {},
    onToast = () => {},
  }) {
    this.idbStore = idbStore;
    this.onStatsChange = onStatsChange;
    this.onIdbStatsChange = onIdbStatsChange;
    this.onToast = onToast;

    this.items = [];
    this.recentItems = [];
    this.total = 0;
    this.stats = { totalCount: 0, totalBytes: 0, todayCount: 0, dates: [] };
    this.selectedDate = '';
    this.selectedTrigger = 'all';
    this.selectMode = false;
    this.selectedIds = new Set();
    this.lightboxIndex = -1;
    this._objectUrls = new Map();
    this._activeLbUrl = null;
    this._lbLoadToken = 0;

    this.els = {
      recentFilmstrip: document.getElementById('recentFilmstrip'),
      recentEmpty: document.getElementById('recentEmpty'),
      dateFilterChips: document.getElementById('dateFilterChips'),
      triggerFilterSelect: document.getElementById('triggerFilterSelect'),
      gallerySummary: document.getElementById('gallerySummary'),
      toggleSelectModeBtn: document.getElementById('toggleSelectModeBtn'),
      bulkCleanupSelect: document.getElementById('bulkCleanupSelect'),
      selectionBar: document.getElementById('selectionBar'),
      selectionCountLabel: document.getElementById('selectionCountLabel'),
      selectAllVisibleBtn: document.getElementById('selectAllVisibleBtn'),
      clearSelectionBtn: document.getElementById('clearSelectionBtn'),
      deleteSelectedBtn: document.getElementById('deleteSelectedBtn'),
      refreshGalleryBtn: document.getElementById('refreshGalleryBtn'),
      capturesGrid: document.getElementById('capturesGrid'),
      capturesEmpty: document.getElementById('capturesEmpty'),
      loadMoreBtn: document.getElementById('loadMoreCapturesBtn'),
      lightboxModal: document.getElementById('lightboxModal'),
      lbMediaWrap: document.getElementById('lbMediaWrap'),
      closeLightboxBtn: document.getElementById('closeLightboxBtn'),
      lbPrevBtn: document.getElementById('lbPrevBtn'),
      lbNextBtn: document.getElementById('lbNextBtn'),
      lbImage: document.getElementById('lbImage'),
      lbOverlayCanvas: document.getElementById('lbOverlayCanvas'),
      lbToggleBoxes: document.getElementById('lbToggleBoxes'),
      lbTimestamp: document.getElementById('lbTimestamp'),
      lbTriggerBadge: document.getElementById('lbTriggerBadge'),
      lbDetailsList: document.getElementById('lbDetailsList'),
      lbDownloadCleanBtn: document.getElementById('lbDownloadCleanBtn'),
      lbDownloadAnnotatedBtn: document.getElementById('lbDownloadAnnotatedBtn'),
      lbDeleteBtn: document.getElementById('lbDeleteBtn'),
    };

    this._bindEvents();
  }

  _emitIdbStats() {
    if (!this.idbStore) return;
    this.idbStore.getStats().then((s) => this.onIdbStatsChange(s)).catch(() => {});
  }

  _getSrcForItem(item) {
    if (item.blob instanceof Blob) {
      let url = this._objectUrls.get(item.id);
      if (!url) {
        url = URL.createObjectURL(item.blob);
        this._objectUrls.set(item.id, url);
      }
      return url;
    }
    return item.file ? authMediaUrl(`/captures/${item.file}`) : '';
  }

  _pruneUnusedObjectUrls() {
    const activeIds = new Set([
      ...this.items.map((i) => i.id),
      ...this.recentItems.map((i) => i.id),
    ]);
    for (const [id, url] of this._objectUrls.entries()) {
      if (!activeIds.has(id)) {
        URL.revokeObjectURL(url);
        this._objectUrls.delete(id);
      }
    }
  }

  _matchesFilters(item) {
    const matchesDate = !this.selectedDate || item.localDate === this.selectedDate;
    const matchesTrigger = this.selectedTrigger === 'all' || item.trigger === this.selectedTrigger;
    return matchesDate && matchesTrigger;
  }

  _bindEvents() {
    this.els.triggerFilterSelect.addEventListener('change', () => {
      this.selectedTrigger = this.els.triggerFilterSelect.value;
      this.refresh();
    });

    this.els.refreshGalleryBtn.addEventListener('click', () => this.refresh());

    this.els.toggleSelectModeBtn.addEventListener('click', () => {
      this.selectMode = !this.selectMode;
      if (!this.selectMode) this.selectedIds.clear();
      this._renderGrid();
    });

    this.els.selectAllVisibleBtn.addEventListener('click', () => {
      for (const item of this.items) this.selectedIds.add(item.id);
      this._renderGrid();
    });

    this.els.clearSelectionBtn.addEventListener('click', () => {
      this.selectedIds.clear();
      this._renderGrid();
    });

    this.els.bulkCleanupSelect.addEventListener('change', async () => {
      const action = this.els.bulkCleanupSelect.value;
      this.els.bulkCleanupSelect.value = '';
      if (action) await this.runBulkCleanup(action);
    });

    this.els.deleteSelectedBtn.addEventListener('click', () => this.deleteSelected());
    this.els.loadMoreBtn.addEventListener('click', () => this.loadMore());

    this.els.closeLightboxBtn.addEventListener('click', () => this.closeLightbox());
    this.els.lightboxModal.querySelector('.modal-backdrop').addEventListener('click', () => {
      this.closeLightbox();
    });

    this.els.lbPrevBtn.addEventListener('click', () => this.navigateLightbox(-1));
    this.els.lbNextBtn.addEventListener('click', () => this.navigateLightbox(1));

    let touchStartX = 0;
    let touchStartY = 0;
    this.els.lbMediaWrap.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length !== 1) return;
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
      },
      { passive: true }
    );
    this.els.lbMediaWrap.addEventListener(
      'touchend',
      (e) => {
        if (e.changedTouches.length !== 1) return;
        const dx = e.changedTouches[0].clientX - touchStartX;
        const dy = e.changedTouches[0].clientY - touchStartY;
        if (Math.abs(dx) >= 45 && Math.abs(dx) > Math.abs(dy)) {
          this.navigateLightbox(dx > 0 ? -1 : 1);
        }
      },
      { passive: true }
    );

    this.els.lbToggleBoxes.addEventListener('change', () => this.drawLightboxOverlay());
    this.els.lbImage.addEventListener('load', () => this.drawLightboxOverlay());
    window.addEventListener('resize', () => {
      if (!this.els.lightboxModal.classList.contains('hidden')) {
        this.drawLightboxOverlay();
      }
    });

    this.els.lbDownloadCleanBtn.addEventListener('click', async () => {
      const item = this._activeLightboxItem();
      if (!item) return;

      const cached = this.idbStore ? await this.idbStore.getCapture(item.id) : null;
      let blob = item.blob || cached?.blob || null;
      if (!(blob instanceof Blob) && item.file) {
        try {
          const res = await fetch(authMediaUrl(`/captures/${item.file}`));
          if (res.ok) blob = await res.blob();
        } catch {
          blob = null;
        }
      }
      if (blob instanceof Blob) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${item.id}.jpg`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      }
    });

    this.els.lbDownloadAnnotatedBtn.addEventListener('click', async () => {
      const item = this._activeLightboxItem();
      if (!item) return;
      await exportAnnotatedJpeg(this.els.lbImage, item);
    });

    this.els.lbDeleteBtn.addEventListener('click', async () => {
      const item = this._activeLightboxItem();
      if (!item) return;
      await this.deleteSingle(item, { closeLb: true });
    });

    document.addEventListener('keydown', (e) => {
      if (this.els.lightboxModal.classList.contains('hidden')) return;
      if (e.key === 'Escape') this.closeLightbox();
      if (e.key === 'ArrowLeft') this.navigateLightbox(-1);
      if (e.key === 'ArrowRight') this.navigateLightbox(1);
    });
  }

  _syncOpenLightboxPosition(activeLbId) {
    if (!activeLbId || this.els.lightboxModal.classList.contains('hidden')) return;
    const newIdx = this.items.findIndex((x) => x.id === activeLbId);
    if (newIdx >= 0) {
      this.lightboxIndex = newIdx;
      this._standaloneItem = null;
    } else if (!this._standaloneItem) {
      this.lightboxIndex = -1;
    }
    this.els.lbPrevBtn.classList.toggle('hidden', this.lightboxIndex <= 0);
    this.els.lbNextBtn.classList.toggle(
      'hidden',
      this.lightboxIndex < 0 || this.lightboxIndex >= this.items.length - 1
    );
  }

  async syncLatest({ silent = true } = {}) {
    return this.refresh({ silent });
  }

  async refresh({ silent = false } = {}) {
    const activeLbId = this._activeLightboxItem()?.id || null;
    try {
      const params = new URLSearchParams({ limit: '60', offset: '0' });
      if (this.selectedDate) params.set('date', this.selectedDate);
      if (this.selectedTrigger !== 'all') params.set('trigger', this.selectedTrigger);

      const [filteredRes, recentRes] = await Promise.all([
        apiFetch(`/api/captures?${params.toString()}`),
        this.selectedDate || this.selectedTrigger !== 'all'
          ? apiFetch('/api/captures?limit=8&offset=0')
          : Promise.resolve(null),
      ]);

      this.items = filteredRes.items || [];
      this.total = filteredRes.total || 0;
      this.stats = filteredRes.stats || this.stats;
      this.recentItems = recentRes ? recentRes.items || [] : this.items.slice(0, 8);

      this._syncOpenLightboxPosition(activeLbId);
      this.onStatsChange(this.stats);
      this._emitIdbStats();
      this._renderAll();
    } catch {
      if (!silent && this.idbStore) {
        const cachedAll = await this.idbStore.getAllCaptures({ limit: 200 });
        const filteredCached = cachedAll.filter((item) => this._matchesFilters(item));
        this.items = filteredCached;
        this.total = filteredCached.length;
        this.recentItems = cachedAll.slice(0, 8);
        this._syncOpenLightboxPosition(activeLbId);
        this._emitIdbStats();
        this._renderAll();
        this.onToast('Showing cached captures from browser IndexedDB.', 'info');
      }
    }
  }

  async loadMore() {
    try {
      const params = new URLSearchParams({
        limit: '60',
        offset: String(this.items.length),
      });
      if (this.selectedDate) params.set('date', this.selectedDate);
      if (this.selectedTrigger !== 'all') params.set('trigger', this.selectedTrigger);

      const res = await apiFetch(`/api/captures?${params.toString()}`);
      this.items = [...this.items, ...(res.items || [])];
      this.total = res.total || this.total;
      this._renderGrid();
    } catch (err) {
      this.onToast(err.message, 'error');
    }
  }

  handleCaptureAdded({ capture, prunedIds = [], stats }) {
    const activeLbId = this._activeLightboxItem()?.id || null;
    if (stats) {
      this.stats = stats;
      this.onStatsChange(this.stats);
    }
    if (prunedIds.length > 0) {
      const prunedSet = new Set(prunedIds);
      this.items = this.items.filter((i) => !prunedSet.has(i.id));
      this.recentItems = this.recentItems.filter((i) => !prunedSet.has(i.id));
      this.idbStore?.deleteMany(prunedIds).then(() => this._emitIdbStats()).catch(() => {});
    }
    if (capture) {
      const existed = this.items.some((i) => i.id === capture.id);
      this.recentItems = [capture, ...this.recentItems.filter((i) => i.id !== capture.id)].slice(0, 8);
      if (this._matchesFilters(capture)) {
        this.items = [capture, ...this.items.filter((i) => i.id !== capture.id)];
        if (!existed) this.total += 1;
      }
    }
    this._syncOpenLightboxPosition(activeLbId);
    this._emitIdbStats();
    this._renderAll();
  }

  handleCapturesDeleted({ deletedIds = [], stats } = {}) {
    if (stats) {
      this.stats = stats;
      this.onStatsChange(this.stats);
    }
    const delSet = new Set(deletedIds);
    this.items = this.items.filter((i) => !delSet.has(i.id));
    this.recentItems = this.recentItems.filter((i) => !delSet.has(i.id));
    for (const id of deletedIds) this.selectedIds.delete(id);
    this.total = Math.max(0, this.total - deletedIds.length);
    this.idbStore?.deleteMany(deletedIds).then(() => this._emitIdbStats()).catch(() => {});
    this._renderAll();
  }

  async deleteSingle(item, { skipConfirm = false, closeLb = false } = {}) {
    if (!item) return false;
    if (!skipConfirm && !window.confirm('Delete this capture permanently?')) return false;
    try {
      await apiFetch(`/api/captures/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
      await this.idbStore?.deleteCapture(item.id);
      this.handleCapturesDeleted({ deletedIds: [item.id] });
      this._emitIdbStats();
      this.onToast('Capture deleted.', 'success');
      if (closeLb) this.closeLightbox();
      return true;
    } catch (err) {
      this.onToast(err.message, 'error');
      return false;
    }
  }

  async runBulkCleanup(action) {
    if (action === 'current_date' && !this.selectedDate) {
      this.onToast('Select a date filter chip first to delete by date.', 'info');
      return;
    }
    const prompts = {
      older_1h: 'Delete all captures older than 1 hour?',
      older_24h: 'Delete all captures older than 24 hours?',
      older_7d: 'Delete all captures older than 7 days?',
      current_date: `Delete all captures from ${this.selectedDate}?`,
      prune_now: 'Run automatic retention & storage cleanup now?',
    };
    const msg = prompts[action];
    if (!msg || !window.confirm(msg)) return;

    try {
      const res =
        action === 'prune_now'
          ? await apiFetch('/api/captures/prune', { method: 'POST', body: {} })
          : await apiFetch('/api/captures/bulk-delete', {
              method: 'POST',
              body:
                action === 'older_1h'
                  ? { olderThanHours: 1 }
                  : action === 'older_24h'
                  ? { olderThanHours: 24 }
                  : action === 'older_7d'
                  ? { olderThanHours: 168 }
                  : { date: this.selectedDate },
            });

      const deletedCount = res?.deletedIds?.length || 0;
      if (deletedCount > 0) {
        await this.idbStore?.deleteMany(res.deletedIds);
        this._emitIdbStats();
      }
      await this.refresh();
      this.onToast(
        deletedCount > 0
          ? `Removed ${deletedCount} capture${deletedCount === 1 ? '' : 's'}.`
          : 'No captures matched cleanup criteria.',
        deletedCount > 0 ? 'success' : 'info'
      );
    } catch (err) {
      this.onToast(err.message, 'error');
    }
  }

  async deleteSelected() {
    if (this.selectedIds.size === 0) return;
    const count = this.selectedIds.size;
    if (!window.confirm(`Delete ${count} selected capture${count === 1 ? '' : 's'} permanently?`)) {
      return;
    }
    const ids = Array.from(this.selectedIds);
    try {
      const res = await apiFetch('/api/captures/bulk-delete', {
        method: 'POST',
        body: { ids },
      });
      await this.idbStore?.deleteMany(ids);
      this.selectedIds.clear();
      this.selectMode = false;
      this.handleCapturesDeleted({ deletedIds: res.deletedIds || ids, stats: res.stats });
      this.onToast('Selected captures deleted.', 'success');
    } catch (err) {
      this.onToast(err.message, 'error');
    }
  }

  _renderAll() {
    this._pruneUnusedObjectUrls();
    this._renderRecentFilmstrip();
    this._renderDateChips();
    this._renderGrid();
  }

  _renderRecentFilmstrip() {
    const { recentFilmstrip, recentEmpty } = this.els;
    recentFilmstrip.innerHTML = '';
    if (this.recentItems.length === 0) {
      recentEmpty.classList.remove('hidden');
      return;
    }
    recentEmpty.classList.add('hidden');
    for (const item of this.recentItems.slice(0, 8)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'recent-thumb';
      btn.title = `${formatDateTime(item.timestamp)} · ${item.personCount} person(s)`;

      const img = document.createElement('img');
      img.src = this._getSrcForItem(item);
      img.loading = 'lazy';
      img.alt = 'Recent capture';

      const meta = document.createElement('div');
      meta.className = 'recent-thumb-meta';
      const pct = Math.round((item.maxConfidence || 0) * 100);
      const rightTag =
        item.trigger === 'flashlight' ? 'FLASH' : item.trigger === 'manual' ? 'MAN' : `${pct}%`;
      meta.innerHTML = `<span>${formatTime(item.timestamp)}</span><span>${rightTag}</span>`;

      btn.append(img, meta);
      btn.addEventListener('click', () => this.openLightboxByItem(item));
      recentFilmstrip.appendChild(btn);
    }
  }

  _renderDateChips() {
    const container = this.els.dateFilterChips;
    container.innerHTML = '';

    const allChip = document.createElement('button');
    allChip.type = 'button';
    allChip.className = `filter-chip${this.selectedDate === '' ? ' active' : ''}`;
    allChip.textContent = `All (${this.stats.totalCount})`;
    allChip.addEventListener('click', () => {
      this.selectedDate = '';
      this.refresh();
    });
    container.appendChild(allChip);

    for (const entry of this.stats.dates || []) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `filter-chip${this.selectedDate === entry.date ? ' active' : ''}`;
      chip.textContent = `${entry.date} (${entry.count})`;
      chip.addEventListener('click', () => {
        this.selectedDate = entry.date;
        this.refresh();
      });
      container.appendChild(chip);
    }
  }

  _renderGrid() {
    const {
      capturesGrid,
      capturesEmpty,
      gallerySummary,
      loadMoreBtn,
      toggleSelectModeBtn,
      selectionBar,
      selectionCountLabel,
      deleteSelectedBtn,
    } = this.els;

    toggleSelectModeBtn.textContent = this.selectMode ? 'Cancel' : 'Select';
    selectionBar.classList.toggle('hidden', !this.selectMode);
    selectionCountLabel.textContent = `${this.selectedIds.size} selected`;
    deleteSelectedBtn.classList.toggle('hidden', !this.selectMode || this.selectedIds.size === 0);
    deleteSelectedBtn.textContent = `Delete Selected (${this.selectedIds.size})`;

    gallerySummary.textContent = `${this.total} capture${this.total === 1 ? '' : 's'} · ${formatBytes(
      this.stats.totalBytes
    )} stored on host`;

    capturesGrid.innerHTML = '';
    if (this.items.length === 0) {
      capturesEmpty.classList.remove('hidden');
      loadMoreBtn.classList.add('hidden');
      return;
    }

    capturesEmpty.classList.add('hidden');
    loadMoreBtn.classList.toggle('hidden', this.items.length >= this.total);

    this.items.forEach((item, index) => {
      const card = document.createElement('article');
      const isSelected = this.selectedIds.has(item.id);
      card.className = `capture-card${isSelected ? ' selected' : ''}`;

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'capture-thumb-wrap';

      const img = document.createElement('img');
      img.src = this._getSrcForItem(item);
      img.loading = 'lazy';
      img.alt = `Capture at ${item.timestamp}`;
      thumbWrap.appendChild(img);

      if (this.selectMode) {
        const check = document.createElement('div');
        check.className = 'capture-select-check';
        check.textContent = isSelected ? '✓' : '';
        thumbWrap.appendChild(check);
      }

      const body = document.createElement('div');
      body.className = 'capture-card-body';

      const left = document.createElement('div');
      const timeEl = document.createElement('div');
      timeEl.className = 'capture-card-time mono';
      timeEl.textContent = formatDateTime(item.timestamp);

      const subEl = document.createElement('div');
      subEl.className = 'capture-card-sub';
      const pct = Math.round((item.maxConfidence || 0) * 100);
      subEl.textContent =
        item.trigger === 'flashlight'
          ? `Flashlight beam · ${pct}% conf`
          : item.personCount > 0
          ? `${item.personCount} person${item.personCount > 1 ? 's' : ''} · ${pct}% conf`
          : 'No person detected';

      left.append(timeEl, subEl);

      const rightWrap = document.createElement('div');
      rightWrap.className = 'capture-card-right';

      const badge = document.createElement('span');
      if (item.trigger === 'flashlight') {
        badge.className = 'badge flashlight';
        badge.textContent = 'FLASHLIGHT';
      } else {
        badge.className = `badge ${item.trigger === 'auto' ? 'auto' : ''}`;
        badge.textContent = item.trigger === 'auto' ? 'AUTO' : 'MANUAL';
      }
      rightWrap.appendChild(badge);

      if (!this.selectMode) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'card-delete-btn';
        delBtn.title = 'Delete this capture';
        delBtn.setAttribute('aria-label', 'Delete capture');
        delBtn.innerHTML =
          '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>';
        delBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.deleteSingle(item);
        });
        rightWrap.appendChild(delBtn);
      }

      body.append(left, rightWrap);
      card.append(thumbWrap, body);

      card.addEventListener('click', () => {
        if (this.selectMode) {
          if (this.selectedIds.has(item.id)) this.selectedIds.delete(item.id);
          else this.selectedIds.add(item.id);
          this._renderGrid();
        } else {
          this.openLightbox(index);
        }
      });

      capturesGrid.appendChild(card);
    });
  }

  _activeLightboxItem() {
    if (this.lightboxIndex >= 0 && this.lightboxIndex < this.items.length) {
      return this.items[this.lightboxIndex];
    }
    return this._standaloneItem || null;
  }

  openLightboxByItem(item) {
    const idx = this.items.findIndex((x) => x.id === item.id);
    if (idx >= 0) {
      this.openLightbox(idx);
    } else {
      this._standaloneItem = item;
      this.lightboxIndex = -1;
      this._showLightbox(item);
    }
  }

  openLightbox(index) {
    if (index < 0 || index >= this.items.length) return;
    this._standaloneItem = null;
    this.lightboxIndex = index;
    this._showLightbox(this.items[index]);
  }

  async _loadLightboxImage(item) {
    const token = ++this._lbLoadToken;
    if (this._activeLbUrl) {
      URL.revokeObjectURL(this._activeLbUrl);
      this._activeLbUrl = null;
    }

    if (this.idbStore) {
      const cached = await this.idbStore.getCapture(item.id);
      if (token !== this._lbLoadToken) return;
      if (cached?.blob instanceof Blob) {
        this._activeLbUrl = URL.createObjectURL(cached.blob);
        this.els.lbImage.src = this._activeLbUrl;
        return;
      }
    }

    if (!item.file) return;
    const remoteUrl = authMediaUrl(`/captures/${item.file}`);
    this.els.lbImage.src = remoteUrl;

    if (this.idbStore) {
      try {
        const headers = getAuthToken() ? { Authorization: `Bearer ${getAuthToken()}` } : {};
        const res = await fetch(remoteUrl, { headers });
        if (!res.ok || token !== this._lbLoadToken) return;
        const blob = await res.blob();
        if (token !== this._lbLoadToken) return;
        await this.idbStore.saveCapture(item, blob, 'synced');
        this._emitIdbStats();
      } catch {
        // Non-fatal
      }
    }
  }

  _showLightbox(item) {
    this.els.lightboxModal.classList.remove('hidden');
    this._loadLightboxImage(item);
    this.els.lbTimestamp.textContent = formatDateTime(item.timestamp);

    if (item.trigger === 'flashlight') {
      this.els.lbTriggerBadge.textContent = 'FLASHLIGHT';
      this.els.lbTriggerBadge.className = 'badge flashlight';
    } else {
      this.els.lbTriggerBadge.textContent = item.trigger === 'auto' ? 'AUTO PERSON' : 'MANUAL';
      this.els.lbTriggerBadge.className = `badge ${item.trigger === 'auto' ? 'auto' : ''}`;
    }

    const verifText = item.verification
      ? `Verified ${item.verification.hits}/${item.verification.windowSize} frames`
      : 'Manual trigger';
    const scores = (item.detections || []).map((d) => `${Math.round((d.score || 0) * 100)}%`).join(', ');
    const subjectText =
      item.trigger === 'flashlight' ? 'Flashlight detected' : `${item.personCount} person(s)`;
    this.els.lbDetailsList.textContent = `${subjectText}${
      scores ? ` [${scores}]` : ''
    } · ${verifText} · ${formatBytes(item.sizeBytes)}`;

    this.els.lbPrevBtn.classList.toggle('hidden', this.lightboxIndex <= 0);
    this.els.lbNextBtn.classList.toggle(
      'hidden',
      this.lightboxIndex < 0 || this.lightboxIndex >= this.items.length - 1
    );
    this.drawLightboxOverlay();
  }

  navigateLightbox(delta) {
    const next = this.lightboxIndex + delta;
    if (next >= 0 && next < this.items.length) this.openLightbox(next);
  }

  closeLightbox() {
    this._lbLoadToken += 1;
    if (this._activeLbUrl) {
      URL.revokeObjectURL(this._activeLbUrl);
      this._activeLbUrl = null;
    }
    this.els.lightboxModal.classList.add('hidden');
    this.els.lbImage.removeAttribute('src');
    this._standaloneItem = null;
    this.lightboxIndex = -1;
  }

  drawLightboxOverlay() {
    const item = this._activeLightboxItem();
    if (!item) return;
    renderDetectionsOverlay(this.els.lbOverlayCanvas, {
      detections: item.detections || [],
      state: item.trigger === 'auto' ? 'CONFIRMED' : 'IDLE',
      mediaWidth: this.els.lbImage.naturalWidth || item.width,
      mediaHeight: this.els.lbImage.naturalHeight || item.height,
      visible: this.els.lbToggleBoxes.checked,
    });
  }
}

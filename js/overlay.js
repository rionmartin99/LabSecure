export function getContainRect(containerWidth, containerHeight, mediaWidth, mediaHeight) {
  if (!containerWidth || !containerHeight || !mediaWidth || !mediaHeight) {
    return { offsetX: 0, offsetY: 0, drawWidth: containerWidth, drawHeight: containerHeight };
  }

  const containerRatio = containerWidth / containerHeight;
  const mediaRatio = mediaWidth / mediaHeight;

  let drawWidth;
  let drawHeight;
  let offsetX;
  let offsetY;

  if (mediaRatio > containerRatio) {
    drawWidth = containerWidth;
    drawHeight = containerWidth / mediaRatio;
    offsetX = 0;
    offsetY = (containerHeight - drawHeight) / 2;
  } else {
    drawHeight = containerHeight;
    drawWidth = containerHeight * mediaRatio;
    offsetX = (containerWidth - drawWidth) / 2;
    offsetY = 0;
  }

  return { offsetX, offsetY, drawWidth, drawHeight };
}

function getColorsForState(state) {
  if (state === 'CONFIRMED') {
    return {
      stroke: '#ef4444',
      fill: 'rgba(239, 68, 68, 0.09)',
      badgeBg: 'rgba(185, 28, 28, 0.92)',
      badgeText: '#ffffff',
    };
  }
  if (state === 'VERIFYING') {
    return {
      stroke: '#f59e0b',
      fill: 'rgba(245, 158, 11, 0.08)',
      badgeBg: 'rgba(180, 83, 9, 0.9)',
      badgeText: '#ffffff',
    };
  }
  return {
    stroke: '#3b82f6',
    fill: 'rgba(59, 130, 246, 0.08)',
    badgeBg: 'rgba(29, 78, 216, 0.9)',
    badgeText: '#ffffff',
  };
}

export function drawDetectionsOnContext(ctx, rect, detections = [], state = 'CONFIRMED', scaleFactor = 1) {
  if (!Array.isArray(detections) || detections.length === 0) return;

  const basePalette = getColorsForState(state);
  const flashPalette = {
    stroke: '#f59e0b',
    fill: 'rgba(245, 158, 11, 0.12)',
    badgeBg: 'rgba(180, 83, 9, 0.94)',
    badgeText: '#ffffff',
  };
  const { offsetX, offsetY, drawWidth, drawHeight } = rect;
  const lineWidth = Math.max(2, 2.2 * scaleFactor);
  const fontSize = Math.max(11, Math.round(12 * scaleFactor));

  ctx.save();
  ctx.font = `500 ${fontSize}px "JetBrains Mono", monospace`;
  ctx.textBaseline = 'middle';

  for (const det of detections) {
    const norm = det.bboxNorm;
    if (!Array.isArray(norm) || norm.length < 4) continue;

    const isFlashlight = det.class === 'flashlight';
    const palette = isFlashlight ? flashPalette : basePalette;

    const x = offsetX + norm[0] * drawWidth;
    const y = offsetY + norm[1] * drawHeight;
    const w = norm[2] * drawWidth;
    const h = norm[3] * drawHeight;
    if (w <= 2 || h <= 2) continue;

    // Subtle interior wash
    ctx.fillStyle = palette.fill;
    ctx.fillRect(x, y, w, h);

    // Refined architectural corner brackets
    const corner = Math.max(10 * scaleFactor, Math.min(28 * scaleFactor, Math.min(w, h) * 0.22));
    ctx.strokeStyle = palette.stroke;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'square';
    ctx.beginPath();

    // Top-left
    ctx.moveTo(x, y + corner);
    ctx.lineTo(x, y);
    ctx.lineTo(x + corner, y);

    // Top-right
    ctx.moveTo(x + w - corner, y);
    ctx.lineTo(x + w, y);
    ctx.lineTo(x + w, y + corner);

    // Bottom-right
    ctx.moveTo(x + w, y + h - corner);
    ctx.lineTo(x + w, y + h);
    ctx.lineTo(x + w - corner, y + h);

    // Bottom-left
    ctx.moveTo(x + corner, y + h);
    ctx.lineTo(x, y + h);
    ctx.lineTo(x, y + h - corner);

    ctx.stroke();

    // Label pill
    const pct = Math.round((Number(det.score) || 0) * 100);
    const label = `${isFlashlight ? 'FLASHLIGHT' : 'PERSON'} ${pct}%`;
    const padX = 7 * scaleFactor;
    const pillH = 20 * scaleFactor;
    const textW = ctx.measureText(label).width;
    const pillW = textW + padX * 2;

    const pillX = Math.max(offsetX + 2, Math.min(offsetX + drawWidth - pillW - 2, x));
    const pillY = y - pillH - 4 * scaleFactor >= offsetY ? y - pillH - 4 * scaleFactor : y + 4 * scaleFactor;

    ctx.fillStyle = palette.badgeBg;
    ctx.beginPath();
    ctx.roundRect(pillX, pillY, pillW, pillH, 5 * scaleFactor);
    ctx.fill();

    ctx.fillStyle = palette.badgeText;
    ctx.fillText(label, pillX + padX, pillY + pillH / 2 + 0.5);
  }

  ctx.restore();
}

export function renderDetectionsOverlay(
  canvas,
  { detections = [], state = 'IDLE', mediaWidth = 0, mediaHeight = 0, visible = true } = {}
) {
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 0;
  const cssH = canvas.clientHeight || 0;
  if (cssW === 0 || cssH === 0) return;

  const targetW = Math.round(cssW * dpr);
  const targetH = Math.round(cssH * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  if (!visible || !Array.isArray(detections) || detections.length === 0) {
    return;
  }

  const rect = getContainRect(cssW, cssH, mediaWidth || cssW, mediaHeight || cssH);
  drawDetectionsOnContext(ctx, rect, detections, state, 1);
}

export async function exportAnnotatedJpeg(imgEl, captureMeta) {
  const width = imgEl.naturalWidth || captureMeta.width || 1280;
  const height = imgEl.naturalHeight || captureMeta.height || 720;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  ctx.drawImage(imgEl, 0, 0, width, height);

  const scaleFactor = Math.max(1, width / 960);
  drawDetectionsOnContext(
    ctx,
    { offsetX: 0, offsetY: 0, drawWidth: width, drawHeight: height },
    captureMeta.detections || [],
    captureMeta.trigger === 'auto' ? 'CONFIRMED' : 'IDLE',
    scaleFactor
  );

  // Subtle timestamp watermark
  const ts = captureMeta.timestamp
    ? new Date(captureMeta.timestamp).toLocaleString()
    : new Date().toLocaleString();
  const stampDetail =
    captureMeta.trigger === 'flashlight'
      ? 'Flashlight detected'
      : `${captureMeta.personCount ?? 0} person(s)`;
  const stamp = `LabSecure · ${ts} · ${stampDetail}`;
  const fontSize = Math.round(14 * scaleFactor);
  ctx.font = `500 ${fontSize}px "JetBrains Mono", monospace`;
  const textW = ctx.measureText(stamp).width;
  const boxH = Math.round(28 * scaleFactor);
  const pad = Math.round(10 * scaleFactor);

  ctx.fillStyle = 'rgba(11, 13, 16, 0.78)';
  ctx.beginPath();
  ctx.roundRect(14 * scaleFactor, height - boxH - 14 * scaleFactor, textW + pad * 2, boxH, 6 * scaleFactor);
  ctx.fill();

  ctx.fillStyle = '#f3f5f8';
  ctx.textBaseline = 'middle';
  ctx.fillText(stamp, 14 * scaleFactor + pad, height - 14 * scaleFactor - boxH / 2);

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${captureMeta.id || 'capture'}_annotated.jpg`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/**
 * PulseStream PWA — Sistema Jaguar (app.js)
 * -----------------------------------------
 * - Sin persistencia de datos ni registro de biblioteca.
 * - Cola de descargas en memoria con 2 estados: "pendiente" y "descargando" (con barra de %).
 * - Al enviar pistas a la cola, el buscador y la lista se limpian para buscar nuevos enlaces
 *   y acumular más pistas mientras la cola sigue descargando en segundo plano.
 */

const PALABRAS_EXCLUIDAS = [
  '#shorts',
  'shorts',
  'detrás de cámaras',
  'behind the scenes',
  'entrevista',
  'interview',
  'vlog',
  'trailer'
];

const PRESET_CATALOGS = {
  youtube: {
    artist: 'Lefty SM',
    label: 'YouTube · Lefty SM',
    url: 'https://www.youtube.com/@LEFTYSMOFICIAL/videos',
    rawItems: []
  },
  spotify: {
    artist: 'Lefty SM',
    label: 'Spotify Álbum · Lefty SM',
    url: 'https://open.spotify.com/intl-es/artist/6eXHRfK9Ad3IpMpSAqvcDf?si=hOamC-LIQPidTVduis5vdA',
    rawItems: []
  }
};

const state = {
  rawPool: [],
  items: [],
  excludedCount: 0,
  currentPresetKey: 'youtube',
  filterQuery: '',
  excludeNoise: true,
  format: 'mp3',
  directoryHandle: null,
  isAnalyzing: false,
  pythonBackendAvailable: false,
  // Cola de descargas en memoria: solo estados 'pendiente' y 'descargando'
  downloadQueue: [],
  queueFilter: 'all', // 'all' | 'descargando' | 'pendiente'
  isProcessingQueue: false,
  deferredPrompt: null
};

const els = {
  backendStatusBadge: document.getElementById('backendStatusBadge'),
  tabDownloaderBtn: document.getElementById('tabDownloaderBtn'),
  tabDownloadsBtn: document.getElementById('tabDownloadsBtn'),
  downloadsCountBadge: document.getElementById('downloadsCountBadge'),
  downloaderView: document.getElementById('downloaderView'),
  downloadsView: document.getElementById('downloadsView'),
  downloadsSummary: document.getElementById('downloadsSummary'),
  downloadsList: document.getElementById('downloadsList'),
  downloadsEmpty: document.getElementById('downloadsEmpty'),
  analyzeForm: document.getElementById('analyzeForm'),
  urlInput: document.getElementById('urlInput'),
  artistNameInput: document.getElementById('artistNameInput'),
  clearUrlBtn: document.getElementById('clearUrlBtn'),
  excludeFilterCheckbox: document.getElementById('excludeFilterCheckbox'),
  analyzeBtn: document.getElementById('analyzeBtn'),
  analyzeIcon: document.getElementById('analyzeIcon'),
  analyzeSpinner: document.getElementById('analyzeSpinner'),
  analyzeBtnText: document.getElementById('analyzeBtnText'),
  playlistBadge: document.getElementById('playlistBadge'),
  excludedStatsBadge: document.getElementById('excludedStatsBadge'),
  selectionStats: document.getElementById('selectionStats'),
  filterInput: document.getElementById('filterInput'),
  selectAllBtn: document.getElementById('selectAllBtn'),
  deselectAllBtn: document.getElementById('deselectAllBtn'),
  invertSelectionBtn: document.getElementById('invertSelectionBtn'),
  mediaList: document.getElementById('mediaList'),
  emptyState: document.getElementById('emptyState'),
  formatSelect: document.getElementById('formatSelect'),
  chooseDirBtn: document.getElementById('chooseDirBtn'),
  dirLabel: document.getElementById('dirLabel'),
  downloadSelectedBtn: document.getElementById('downloadSelectedBtn'),
  downloadBtnText: document.getElementById('downloadBtnText'),
  toastContainer: document.getElementById('toastContainer'),
  installPwaBtn: document.getElementById('installPwaBtn')
};

function showToast(message, type = 'info') {
  const colors = {
    info: 'border-indigo-500/40 bg-slate-900/95 text-slate-100',
    success: 'border-emerald-500/40 bg-slate-900/95 text-emerald-200',
    warning: 'border-amber-500/40 bg-slate-900/95 text-amber-200'
  };
  const toast = document.createElement('div');
  toast.className = `pointer-events-auto flex items-center justify-between gap-3 px-4 py-3 rounded-xl border shadow-xl backdrop-blur-md text-xs sm:text-sm transition-all duration-300 ${colors[type] || colors.info}`;
  toast.innerHTML = `<span>${message}</span>`;
  els.toastContainer.appendChild(toast);
  setTimeout(() => {
    toast.classList.add('opacity-0', 'translate-x-3');
    setTimeout(() => toast.remove(), 250);
  }, 3400);
}

// Detectar si server.py está activo
async function checkPythonBackend() {
  if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') {
    els.backendStatusBadge.textContent = 'Modo Local Directo';
    return;
  }
  try {
    const res = await fetch('/api/status');
    if (res.ok) {
      const data = await res.json();
      state.pythonBackendAvailable = true;
      els.backendStatusBadge.textContent = data.ytdlp ? 'Sistema Jaguar' : 'Servidor Python Activo';
      els.backendStatusBadge.className = 'text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30';
    }
  } catch (e) {
    state.pythonBackendAvailable = false;
  }
}

// ==========================================
// 1. BUSCADOR Y LISTA DE RESULTADOS
// ==========================================

function aplicarFiltroPublicaciones() {
  let excluidas = 0;
  const filtradas = [];

  state.rawPool.forEach(entry => {
    const lower = (entry.title || '').toLowerCase();
    const esExcluida = state.excludeNoise && PALABRAS_EXCLUIDAS.some(p => lower.includes(p));
    if (esExcluida) {
      excluidas++;
    } else {
      filtradas.push({
        ...entry,
        url: entry.url || `https://www.youtube.com/watch?v=${entry.id}`,
        selected: entry.selected !== undefined ? entry.selected : true
      });
    }
  });

  state.items = filtradas;
  state.excludedCount = excluidas;
  renderList();
}

function loadCatalog(presetKey, customLabel = '') {
  state.currentPresetKey = presetKey;
  const catalog = PRESET_CATALOGS[presetKey] || PRESET_CATALOGS.youtube;
  els.artistNameInput.value = catalog.artist;
  state.rawPool = catalog.rawItems.map(item => ({
    ...item,
    selected: true
  }));
  els.playlistBadge.textContent = customLabel || catalog.label;
  aplicarFiltroPublicaciones();
}

function limpiarBuscador() {
  state.rawPool = [];
  state.items = [];
  state.excludedCount = 0;
  state.filterQuery = '';
  els.urlInput.value = '';
  els.artistNameInput.value = '';
  els.filterInput.value = '';
  els.playlistBadge.textContent = '';
  renderList();
}

function getFilteredItems() {
  const q = state.filterQuery.trim().toLowerCase();
  if (!q) return state.items;
  return state.items.filter(
    item =>
      (item.title || '').toLowerCase().includes(q) ||
      (item.author || '').toLowerCase().includes(q)
  );
}

function renderList() {
  const filtered = getFilteredItems();
  const selectedItems = state.items.filter(i => i.selected);
  const totalMB = selectedItems.reduce((acc, i) => acc + (i.sizeMB || 8.5), 0).toFixed(1);

  els.excludedStatsBadge.textContent = state.excludedCount > 0 ? `${state.excludedCount} omitidos por filtro` : '';
  els.excludedStatsBadge.classList.toggle('hidden', state.excludedCount === 0);
  els.playlistBadge.classList.toggle('hidden', !els.playlistBadge.textContent.trim());

  els.selectionStats.textContent =
    state.items.length > 0
      ? `${selectedItems.length} de ${state.items.length} marcados · ~${totalMB} MB (${state.format.toUpperCase()})`
      : '';

  els.downloadBtnText.textContent = `Enviar a Cola (${selectedItems.length})`;
  els.downloadSelectedBtn.disabled = selectedItems.length === 0;

  if (filtered.length === 0) {
    els.mediaList.innerHTML = '';
    els.emptyState.classList.remove('hidden');
    return;
  }

  els.emptyState.classList.add('hidden');
  els.mediaList.innerHTML = filtered
    .map(item => {
      return `
      <div class="media-item-row ${item.selected ? 'is-selected' : 'opacity-65'} rounded-xl p-3 sm:p-3.5 flex items-center gap-3 sm:gap-4" data-id="${item.id}" role="listitem">
        <input
          type="checkbox"
          aria-label="Seleccionar ${item.title}"
          class="custom-checkbox item-checkbox shrink-0"
          data-id="${item.id}"
          ${item.selected ? 'checked' : ''}
        />

        <div class="relative w-16 h-11 sm:w-20 sm:h-12 rounded-lg bg-gradient-to-br ${item.gradient || 'from-indigo-500 to-purple-600'} shrink-0 flex items-center justify-center overflow-hidden shadow-inner">
          <svg class="w-5 h-5 text-white/90 drop-shadow" fill="currentColor" viewBox="0 0 24 24">
            <path d="M8 5v14l11-7z"/>
          </svg>
          <span class="absolute bottom-1 right-1 text-[10px] font-semibold bg-black/75 text-white px-1.5 py-0.2 rounded">
            ${item.duration || '03:45'}
          </span>
        </div>

        <div class="min-w-0 flex-1">
          <h3 class="text-xs sm:text-sm font-semibold text-white truncate">${item.title}</h3>
          <div class="flex flex-wrap items-center gap-x-2 gap-y-1 mt-0.5 text-xs text-slate-400">
            <span class="truncate">${item.author}</span>
            <span class="text-slate-600">•</span>
            <span class="font-mono text-[11px] text-slate-500">${state.format.toUpperCase()} · ${item.sizeMB || 8.5} MB</span>
          </div>
        </div>

        <div class="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            data-action="toggle"
            data-id="${item.id}"
            title="${item.selected ? 'Desmarcar ítem' : 'Marcar ítem'}"
            class="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition"
          >
            <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/>
            </svg>
          </button>
          <button
            type="button"
            data-action="remove"
            data-id="${item.id}"
            title="Eliminar de la lista"
            class="p-2 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 transition"
          >
            <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/>
            </svg>
          </button>
        </div>
      </div>`;
    })
    .join('');
}

// ==========================================
// 2. COLA DE DESCARGAS (PENDIENTE / DESCARGANDO)
// ==========================================

function renderDownloadsQueue() {
  const total = state.downloadQueue.length;
  const downloadingCount = state.downloadQueue.filter(q => q.status === 'descargando').length;
  const pendingCount = state.downloadQueue.filter(q => q.status === 'pendiente').length;

  els.downloadsCountBadge.textContent = String(total);
  els.downloadsSummary.textContent =
    total === 0
      ? '0 en cola'
      : `${downloadingCount} descargando · ${pendingCount} pendiente${pendingCount === 1 ? '' : 's'}`;

  const visibleQueue =
    state.queueFilter === 'all'
      ? state.downloadQueue
      : state.downloadQueue.filter(q => q.status === state.queueFilter);

  if (visibleQueue.length === 0) {
    els.downloadsList.innerHTML = '';
    els.downloadsEmpty.classList.remove('hidden');
    return;
  }

  els.downloadsEmpty.classList.add('hidden');
  els.downloadsList.innerHTML = visibleQueue
    .map(job => {
      const isDownloading = job.status === 'descargando';
      const badgeHtml = isDownloading
        ? `<span class="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/40">
             <span class="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse"></span>
             Descargando · ${job.progress}%
           </span>`
        : `<span class="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
             Pendiente · 0%
           </span>`;

      const removeBtnHtml = isDownloading
        ? ''
        : `<button
             type="button"
             data-remove-queue="${job.queueId}"
             title="Quitar de la cola"
             class="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 transition"
           >
             <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
               <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/>
             </svg>
           </button>`;

      return `
      <div class="rounded-xl bg-slate-900/80 border ${isDownloading ? 'border-indigo-500/45' : 'border-white/10'} p-3.5 space-y-2.5">
        <div class="flex items-center justify-between gap-3">
          <div class="min-w-0 flex-1">
            <h3 class="text-xs sm:text-sm font-semibold text-white truncate">${job.title}</h3>
            <p class="text-xs text-slate-400 truncate mt-0.5">
              ${job.author} · <span class="uppercase font-mono text-indigo-300">${job.format}</span>
            </p>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            ${badgeHtml}
            ${removeBtnHtml}
          </div>
        </div>

        <!-- Barra de porcentaje de descarga -->
        <div class="space-y-1">
          <div class="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
            <div
              class="h-full ${isDownloading ? 'bg-gradient-to-r from-indigo-500 via-purple-500 to-emerald-400' : 'bg-slate-600'} transition-all duration-200"
              style="width: ${job.progress}%"
            ></div>
          </div>
        </div>
      </div>`;
    })
    .join('');
}

function obtenerNombreArchivo(response, item, format) {
  const disposition = response.headers.get('Content-Disposition') || '';
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match) return decodeURIComponent(utf8Match[1]);

  const normalMatch = disposition.match(/filename="?([^";]+)"?/i);
  if (normalMatch) return normalMatch[1];

  const safeName = (item.title || 'archivo').replace(/[^a-z0-9\-_ ()]/gi, '_');
  return `${safeName}.${format}`;
}

async function guardarArchivoDescargado(response, job, onProgress) {
  const fileName = obtenerNombreArchivo(response, job, job.format);
  const contentLength = Number(response.headers.get('Content-Length') || 0);

  // Leer stream por chunks para actualizar el porcentaje real de descarga
  if (response.body) {
    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      if (contentLength > 0) {
        const pct = Math.min(99, Math.round((received / contentLength) * 100));
        onProgress(pct);
      }
    }

    const blob = new Blob(chunks);
    onProgress(100);

    if (state.directoryHandle) {
      const permission = await state.directoryHandle.queryPermission({ mode: 'readwrite' });
      if (permission !== 'granted') {
        throw new Error('Se perdió el permiso de escritura. Selecciona nuevamente la carpeta.');
      }
      const fileHandle = await state.directoryHandle.getFileHandle(fileName, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(blob);
      await writable.close();
      return fileName;
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    return fileName;
  }

  const blob = await response.blob();
  onProgress(100);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
  return fileName;
}

async function descargarArchivoReal(job, onProgress) {
  // Avance visual mientras el servidor prepara el archivo con yt-dlp antes de enviar bytes
  let prepProgress = 5;
  onProgress(prepProgress);
  const prepTimer = setInterval(() => {
    if (prepProgress < 75) {
      prepProgress += 5;
      onProgress(prepProgress);
    }
  }, 450);

  try {
    const response = await fetch('/api/descargar-archivo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        item: {
          id: job.id,
          title: job.title,
          author: job.author,
          url: job.url
        },
        formato: job.format
      })
    });

    clearInterval(prepTimer);

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || 'Error al descargar el archivo.');
    }

    return await guardarArchivoDescargado(response, job, pct => {
      onProgress(Math.max(prepProgress, pct));
    });
  } catch (err) {
    clearInterval(prepTimer);
    throw err;
  }
}

// Procesador secuencial de la cola (permite agregar nuevos enlaces mientras se ejecuta)
async function processDownloadQueue() {
  if (state.isProcessingQueue) return;
  state.isProcessingQueue = true;

  while (true) {
    const nextJob = state.downloadQueue.find(q => q.status === 'pendiente');
    if (!nextJob) break;

    nextJob.status = 'descargando';
    nextJob.progress = 1;
    renderDownloadsQueue();

    try {
      await descargarArchivoReal(nextJob, pct => {
        nextJob.progress = pct;
        renderDownloadsQueue();
      });
      showToast(`Descarga completada: ${nextJob.title}`, 'success');
    } catch (error) {
      console.error(`Error descargando ${nextJob.title}:`, error);
      showToast(`Error con "${nextJob.title}": ${error.message}`, 'warning');
    }

    // Al finalizar (o fallar), se retira de la cola para no guardar historial
    state.downloadQueue = state.downloadQueue.filter(q => q.queueId !== nextJob.queueId);
    renderDownloadsQueue();
  }

  state.isProcessingQueue = false;
  renderDownloadsQueue();
}

// ==========================================
// 3. EVENTOS DE INTERFAZ
// ==========================================

// Navegación entre Buscador y Cola de Descargas
els.tabDownloaderBtn.addEventListener('click', () => {
  els.downloaderView.classList.remove('hidden');
  els.downloadsView.classList.add('hidden');
  els.tabDownloaderBtn.className = 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white transition';
  els.tabDownloadsBtn.className = 'px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-white transition';
});

els.tabDownloadsBtn.addEventListener('click', () => {
  els.downloaderView.classList.add('hidden');
  els.downloadsView.classList.remove('hidden');
  els.tabDownloadsBtn.className = 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white transition';
  els.tabDownloaderBtn.className = 'px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-white transition';
  renderDownloadsQueue();
});

// Filtros de la cola (Todas / Descargando / Pendientes)
document.querySelectorAll('.queue-filter-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    state.queueFilter = btn.dataset.queueFilter || 'all';
    document.querySelectorAll('.queue-filter-btn').forEach(b => {
      const active = b === btn;
      b.className = active
        ? 'queue-filter-btn px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white transition'
        : 'queue-filter-btn px-3 py-1.5 rounded-lg text-xs font-medium bg-white/5 text-slate-300 border border-white/10 hover:bg-white/10 transition';
    });
    renderDownloadsQueue();
  });
});

// Quitar un ítem pendiente de la cola
els.downloadsList.addEventListener('click', e => {
  const btn = e.target.closest('button[data-remove-queue]');
  if (!btn) return;
  const queueId = btn.dataset.removeQueue;
  state.downloadQueue = state.downloadQueue.filter(q => q.queueId !== queueId);
  renderDownloadsQueue();
  showToast('Elemento retirado de la cola.', 'info');
});

// Analizar enlace
els.analyzeForm.addEventListener('submit', async e => {
  e.preventDefault();
  const rawUrl = els.urlInput.value.trim();
  if (!rawUrl || state.isAnalyzing) return;

  state.isAnalyzing = true;
  els.analyzeIcon.classList.add('hidden');
  els.analyzeSpinner.classList.remove('hidden');
  els.analyzeBtnText.textContent = 'Analizando...';
  els.analyzeBtn.disabled = true;

  if (state.pythonBackendAvailable) {
    try {
      const res = await fetch('/api/analizar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: rawUrl,
          artista: els.artistNameInput.value.trim(),
          aplicar_filtro: state.excludeNoise
        })
      });
      const data = await res.json();
      if (data.ok && Array.isArray(data.publicaciones) && data.publicaciones.length > 0) {
        els.artistNameInput.value = data.artista;
        state.rawPool = data.publicaciones.map(p => ({
          id: p.id,
          title: p.title || p.titulo,
          author: p.author || data.artista,
          duration: p.duration || '03:45',
          sizeMB: p.sizeMB || 8.5,
          url: p.url,
          gradient: 'from-indigo-500 to-fuchsia-600',
          selected: true
        }));
        state.items = [...state.rawPool];
        state.excludedCount = data.excluidas_por_filtro || 0;
        els.playlistBadge.textContent = `${data.artista} (${state.items.length} videos)`;
        renderList();
        showToast(`Se encontraron ${state.items.length} publicaciones (${state.excludedCount} excluidas).`, 'success');
      } else {
        showToast(data.error || 'No se encontraron publicaciones en ese enlace.', 'warning');
      }
    } catch (err) {
      showToast('Error al conectar con el servidor Python.', 'warning');
    } finally {
      state.isAnalyzing = false;
      els.analyzeIcon.classList.remove('hidden');
      els.analyzeSpinner.classList.add('hidden');
      els.analyzeBtnText.textContent = 'Buscar';
      els.analyzeBtn.disabled = false;
    }
    return;
  }

  setTimeout(() => {
    const lower = rawUrl.toLowerCase();
    const key = lower.includes('spotify') ? 'spotify' : 'youtube';
    loadCatalog(key, `Fuente: ${els.artistNameInput.value || 'Canal Multimedia'}`);
    state.isAnalyzing = false;
    els.analyzeIcon.classList.remove('hidden');
    els.analyzeSpinner.classList.add('hidden');
    els.analyzeBtnText.textContent = 'Buscar';
    els.analyzeBtn.disabled = false;
    showToast('Inicia server.py para extraer publicaciones reales con yt-dlp.', 'warning');
  }, 400);
});

els.excludeFilterCheckbox.addEventListener('change', e => {
  state.excludeNoise = e.target.checked;
  aplicarFiltroPublicaciones();
});

els.clearUrlBtn.addEventListener('click', () => {
  els.urlInput.value = '';
  els.urlInput.focus();
});

document.querySelectorAll('.preset-chip').forEach(btn => {
  btn.addEventListener('click', () => {
    const key = btn.dataset.preset;
    const preset = PRESET_CATALOGS[key];
    if (preset) {
      els.urlInput.value = preset.url;
      els.artistNameInput.value = preset.artist;
      showToast(`Enlace precargado: ${preset.label}`, 'info');
    }
  });
});

els.mediaList.addEventListener('change', e => {
  if (e.target.classList.contains('item-checkbox')) {
    const id = e.target.dataset.id;
    const item = state.items.find(i => i.id === id);
    if (item) {
      item.selected = e.target.checked;
      renderList();
    }
  }
});

els.mediaList.addEventListener('click', e => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const { action, id } = btn.dataset;
  if (action === 'remove') {
    state.items = state.items.filter(i => i.id !== id);
    state.rawPool = state.rawPool.filter(i => i.id !== id);
    renderList();
  } else if (action === 'toggle') {
    const item = state.items.find(i => i.id === id);
    if (item) {
      item.selected = !item.selected;
      renderList();
    }
  }
});

els.selectAllBtn.addEventListener('click', () => {
  state.items.forEach(i => (i.selected = true));
  renderList();
});

els.deselectAllBtn.addEventListener('click', () => {
  state.items.forEach(i => (i.selected = false));
  renderList();
});

els.invertSelectionBtn.addEventListener('click', () => {
  state.items.forEach(i => (i.selected = !i.selected));
  renderList();
});

els.filterInput.addEventListener('input', e => {
  state.filterQuery = e.target.value;
  renderList();
});

els.formatSelect.addEventListener('change', e => {
  state.format = e.target.value;
  renderList();
});

els.chooseDirBtn.addEventListener('click', async () => {
  if ('showDirectoryPicker' in window) {
    try {
      const dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
      state.directoryHandle = dirHandle;
      els.dirLabel.textContent = `Carpeta: ${dirHandle.name}`;
      showToast(`Carpeta seleccionada: "${dirHandle.name}"`, 'success');
    } catch (err) {
      if (err.name !== 'AbortError') {
        showToast('Usando descarga directa del navegador como respaldo.', 'warning');
      }
    }
  } else {
    showToast('Tu navegador no soporta showDirectoryPicker(); se usará la carpeta Descargas.', 'warning');
  }
});

// Enviar seleccionados a la cola y limpiar el buscador para seguir buscando otros enlaces
els.downloadSelectedBtn.addEventListener('click', () => {
  const selected = state.items.filter(i => i.selected);
  if (selected.length === 0) return;

  if (!state.pythonBackendAvailable) {
    showToast('Necesitas ejecutar el servidor Python para descargar archivos reales.', 'warning');
    return;
  }

  let agregados = 0;
  selected.forEach(item => {
    const yaEnCola = state.downloadQueue.some(q => q.id === item.id && q.format === state.format);
    if (!yaEnCola) {
      state.downloadQueue.push({
        queueId: `${item.id}-${state.format}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        id: item.id,
        title: item.title,
        author: item.author,
        url: item.url,
        format: state.format,
        status: 'pendiente',
        progress: 0
      });
      agregados++;
    }
  });

  // Limpia buscador y lista para permitir nuevas búsquedas inmediatamente
  limpiarBuscador();
  renderDownloadsQueue();

  showToast(
    `${agregados} pista${agregados === 1 ? '' : 's'} añadida${agregados === 1 ? '' : 's'} a la cola. Ya puedes buscar otro enlace.`,
    'success'
  );

  // Inicia o continúa el procesamiento de la cola en segundo plano
  processDownloadQueue();
});

window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  state.deferredPrompt = e;
});

window.addEventListener('appinstalled', () => {
  state.deferredPrompt = null;
  showToast('PulseStream se instaló correctamente como aplicación.', 'success');
});

els.installPwaBtn.addEventListener('click', async () => {
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;

  if (isStandalone) {
    showToast('La aplicación ya está instalada y ejecutándose en modo PWA.', 'info');
    return;
  }

  if (state.deferredPrompt) {
    state.deferredPrompt.prompt();
    const choice = await state.deferredPrompt.userChoice;
    if (choice && choice.outcome === 'accepted') {
      showToast('Instalando PulseStream...', 'success');
    }
    state.deferredPrompt = null;
    return;
  }

  if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') {
    showToast('Abre la app desde http://localhost:8000 (con python server.py) para poder instalarla.', 'warning');
  } else {
    showToast('Tu navegador aún no habilita el diálogo directo. Usa el icono de instalar en la barra de direcciones o Menú → Guardar y compartir → Instalar página como app.', 'info');
  }
});

if ('serviceWorker' in navigator && (window.location.protocol === 'http:' || window.location.protocol === 'https:')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// Inicialización limpia
renderList();
renderDownloadsQueue();
checkPythonBackend();
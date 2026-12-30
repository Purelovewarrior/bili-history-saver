// ==UserScript==
// @name         B站主页推荐时光机
// @namespace    https://github.com/Purelovewarrior
// @version      1.2.0
// @description  自动保存B站首页前6个推荐视频，按批次网格展示，防止刷新丢失（Tampermonkey 版）
// @author       Purelovewarrior
// @license      MIT
// @homepageURL  https://github.com/Purelovewarrior/Purelovewarrior
// @supportURL   https://github.com/Purelovewarrior/Purelovewarrior/issues
// @match        https://www.bilibili.com/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  // 仅首页生效（兼容 https://www.bilibili.com/、/index.html 及带 query 的地址）
  if (location.pathname !== '/' && location.pathname !== '/index.html') return;

  const MAX_BATCHES = 20;
  const STORAGE_KEY = 'bili_batches';

  let batches = [];
  let currentBatchIndex = 0;
  let isExpanded = false;
  let lastSavedSignature = '';

  // ================= 0. 存储层：GM 存储优先，回退 localStorage =================
  const storage = {
    load() {
      try {
        if (typeof GM_getValue === 'function') {
          const v = GM_getValue(STORAGE_KEY, []);
          if (Array.isArray(v)) return v;
        }
      } catch (e) { /* ignore */ }
      try {
        const v = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
        return Array.isArray(v) ? v : [];
      } catch (e) {
        return [];
      }
    },
    save(value) {
      let ok = false;
      try {
        if (typeof GM_setValue === 'function') {
          GM_setValue(STORAGE_KEY, value);
          ok = true;
        }
      } catch (e) { /* ignore */ }
      if (!ok) {
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
        } catch (e) { /* ignore */ }
      }
    }
  };

  function loadBatches() {
    const raw = storage.load();
    return raw
      .filter(b => b && Array.isArray(b.videos) && b.videos.length > 0)
      .slice(0, MAX_BATCHES)
      .map(b => ({
        id: b.id || Date.now(),
        time: b.time || '',
        videos: b.videos.map(v => ({
          title: v.title || '',
          url: v.url || '',
          cover: v.cover || '',
          author: v.author || '未知UP',
          date: v.date || '',
          views: v.views || '',
          danmaku: v.danmaku || '',
          duration: v.duration || ''
        }))
      }));
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ================= 1. 数据抓取逻辑 =================
  function scrapeTop6Videos() {
    const cards = document.querySelectorAll('.bili-video-card');
    const validVideos = [];

    for (const card of cards) {
      if (validVideos.length >= 6) break;

      if (
        card.querySelector('.bili-video-card__info--ad') ||
        (card.innerText.includes('广告') && !card.querySelector('.bili-video-card__info--author'))
      ) {
        continue;
      }

      const linkEl = card.querySelector('a[href*="/video/"]');
      const imgEl = card.querySelector('picture img') || card.querySelector('.bili-video-card__cover img');
      const titleEl = card.querySelector('.bili-video-card__info--tit');
      const authorEl = card.querySelector('.bili-video-card__info--author');
      const dateEl = card.querySelector('.bili-video-card__info--date');
      const statsEls = card.querySelectorAll('.bili-video-card__stats--item span');
      const durationEl = card.querySelector('.bili-video-card__stats__duration');

      if (!linkEl || !titleEl) continue;

      let coverUrl = imgEl ? (imgEl.getAttribute('src') || imgEl.getAttribute('data-src') || '') : '';
      if (coverUrl.startsWith('//')) coverUrl = 'https:' + coverUrl;
      if (coverUrl) coverUrl = coverUrl.split('@')[0] + '@480w_270h_1c.webp';

      let href = linkEl.getAttribute('href') || '';
      if (href.startsWith('//')) href = 'https:' + href;
      href = href.split('?')[0];

      validVideos.push({
        title: (titleEl.getAttribute('title') || titleEl.innerText || '').trim(),
        url: href,
        cover: coverUrl,
        author: authorEl ? authorEl.innerText.trim() : '未知UP',
        date: dateEl ? dateEl.innerText.trim() : '',
        views: statsEls[0] ? statsEls[0].innerText.trim() : '',
        danmaku: statsEls[1] ? statsEls[1].innerText.trim() : '',
        duration: durationEl ? durationEl.innerText.trim() : ''
      });
    }

    if (validVideos.length === 6) {
      const signature = validVideos.map(v => v.url).join('|');
      if (signature !== lastSavedSignature) {
        lastSavedSignature = signature;
        saveNewBatch(validVideos);
      }
      return signature;
    }
    return null;
  }

  // 首页推荐是异步加载的：没抓满 6 个就重试；换一换时等到内容真正变化再保存
  function scrapeWithRetry({ expectChangeFrom = null, retries = 12, interval = 500 } = {}) {
    let left = retries;
    const tryOnce = () => {
      const sig = scrapeTop6Videos();
      const needRetry = !sig || (expectChangeFrom !== null && sig === expectChangeFrom);
      if (needRetry && left-- > 0) {
        setTimeout(tryOnce, interval);
      }
    };
    tryOnce();
  }

  function saveNewBatch(videos) {
    const now = new Date();
    const timeStr = `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

    const saved = loadBatches();
    const signature = videos.map(v => v.url).join('|');

    if (saved.length > 0 && saved[0].videos.map(v => v.url).join('|') === signature) {
      batches = saved;
      renderUI();
      return;
    }

    saved.unshift({
      id: Date.now(),
      time: timeStr,
      videos
    });

    batches = saved.slice(0, MAX_BATCHES);
    currentBatchIndex = 0;
    storage.save(batches);
    renderUI();
  }

  // ================= 2. 悬浮窗 UI (Shadow DOM) =================
  const host = document.createElement('div');
  host.id = 'bili-saved-floating-root';
  document.body.appendChild(host);
  const shadow = host.attachShadow({ mode: 'open' });

  shadow.innerHTML = `
    <style>
      * { box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; }

      .floating-wrapper {
        position: fixed;
        right: 24px;
        bottom: 24px;
        z-index: 999999;
        display: flex;
        flex-direction: column;
        align-items: flex-end;
      }

      /* 圆形小电视悬浮按钮 */
      .toggle-btn {
        position: relative;
        width: 54px;
        height: 54px;
        border-radius: 50%;
        background: #FB7299;
        color: #fff;
        border: 2px solid #fff;
        cursor: pointer;
        box-shadow: 0 4px 16px rgba(251, 114, 153, 0.48);
        display: flex;
        align-items: center;
        justify-content: center;
        transition: transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1), background 0.2s;
      }
      .toggle-btn:hover {
        background: #fc8bab;
        transform: scale(1.08);
      }
      .toggle-btn:active {
        transform: scale(0.95);
      }

      /* 右上角批次数量角标 */
      .badge-count {
        position: absolute;
        top: -4px;
        right: -4px;
        min-width: 20px;
        height: 20px;
        padding: 0 5px;
        border-radius: 10px;
        background: #ff4d4f;
        color: #fff;
        font-size: 11px;
        font-weight: 700;
        line-height: 18px;
        text-align: center;
        border: 1.5px solid #fff;
        box-shadow: 0 2px 6px rgba(0,0,0,0.18);
      }

      /* 展开面板 */
      .panel {
        width: 780px;
        max-width: calc(100vw - 48px);
        background: #ffffff;
        border-radius: 12px;
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.18);
        border: 1px solid #e3e5e7;
        margin-bottom: 14px;
        overflow: hidden;
        display: none;
        animation: fadeIn 0.2s ease-out;
      }
      .panel.open { display: block; }

      @keyframes fadeIn {
        from { opacity: 0; transform: translateY(10px) scale(0.98); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }

      .panel-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 12px 16px;
        background: #f6f7f8;
        border-bottom: 1px solid #e3e5e7;
      }
      .header-title {
        font-size: 14px;
        font-weight: 600;
        color: #18191c;
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .batch-controls { display: flex; align-items: center; gap: 10px; }
      .nav-btn {
        background: #fff;
        border: 1px solid #ccd0d7;
        border-radius: 6px;
        padding: 4px 10px;
        font-size: 12px;
        color: #18191c;
        cursor: pointer;
      }
      .nav-btn:hover:not(:disabled) { border-color: #FB7299; color: #FB7299; }
      .nav-btn:disabled { opacity: 0.4; cursor: not-allowed; }
      .batch-info { font-size: 12px; color: #61666d; }
      .close-btn {
        background: none; border: none; font-size: 18px; color: #9499a0; cursor: pointer; padding: 0 4px;
      }
      .close-btn:hover { color: #18191c; }

      .video-grid {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 14px;
        padding: 16px;
        background: #fff;
      }

      .video-card {
        display: flex;
        flex-direction: column;
        text-decoration: none;
        color: inherit;
      }

      .cover-box {
        position: relative;
        width: 100%;
        aspect-ratio: 16 / 10;
        border-radius: 6px;
        overflow: hidden;
        background: #f1f2f3;
      }
      .cover-box img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        transition: transform 0.25s;
      }
      .video-card:hover .cover-box img { transform: scale(1.04); }

      .stats-mask {
        position: absolute;
        bottom: 0; left: 0; right: 0;
        padding: 16px 8px 6px;
        background: linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.75) 100%);
        color: #fff;
        font-size: 11px;
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      .stats-left { display: flex; gap: 8px; }

      .video-title {
        margin-top: 8px;
        font-size: 13px;
        font-weight: 500;
        line-height: 1.4;
        color: #18191c;
        height: 36px;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
        transition: color 0.2s;
      }
      .video-card:hover .video-title { color: #FB7299; }

      .video-meta {
        margin-top: 4px;
        font-size: 12px;
        color: #9499a0;
        display: flex;
        align-items: center;
        gap: 4px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .up-badge {
        border: 1px solid #9499a0;
        border-radius: 3px;
        font-size: 10px;
        padding: 0 2px;
        line-height: 1.2;
      }
      .empty-tip {
        grid-column: span 3;
        text-align: center;
        padding: 40px 0;
        color: #9499a0;
        font-size: 13px;
      }
    </style>

    <div class="floating-wrapper" id="floating-wrapper">
      <div class="panel" id="panel">
        <div class="panel-header">
          <span class="header-title">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
              <path d="M7.5 3.5L10.5 6.5M16.5 3.5L13.5 6.5" stroke="#FB7299" stroke-width="2" stroke-linecap="round"/>
              <rect x="3" y="6.5" width="18" height="13" rx="3" stroke="#FB7299" stroke-width="2"/>
              <path d="M7.5 11.5L9.5 13L7.5 14.5M16.5 11.5L14.5 13L16.5 14.5" stroke="#FB7299" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            刷走的视频记录
          </span>
          <div class="batch-controls">
            <button class="nav-btn" id="prev-btn">◀ 上一批 (更新)</button>
            <span class="batch-info" id="batch-info">第 1 / 1 批</span>
            <button class="nav-btn" id="next-btn">下一批 (更早) ▶</button>
          </div>
          <button class="close-btn" id="close-btn" title="收起">×</button>
        </div>
        <div class="video-grid" id="video-grid"></div>
      </div>

      <button class="toggle-btn" id="toggle-btn" title="查看推荐历史">
        <!-- 白色小电视矢量图标 -->
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none">
          <path d="M7.2 3.2L10.4 6.4M16.8 3.2L13.6 6.4" stroke="#FFFFFF" stroke-width="2.2" stroke-linecap="round"/>
          <rect x="2.8" y="6.2" width="18.4" height="13.4" rx="3.2" fill="#FFFFFF"/>
          <path d="M7.5 11L9.8 12.7L7.5 14.4" stroke="#FB7299" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M16.5 11L14.2 12.7L16.5 14.4" stroke="#FB7299" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M10.4 15.6C10.9 16.3 11.6 16.3 12 15.7C12.4 16.3 13.1 16.3 13.6 15.6" stroke="#FB7299" stroke-width="1.6" stroke-linecap="round"/>
        </svg>
        <span class="badge-count" id="badge-count">0</span>
      </button>
    </div>
  `;

  const panel = shadow.getElementById('panel');
  const toggleBtn = shadow.getElementById('toggle-btn');
  const closeBtn = shadow.getElementById('close-btn');
  const prevBtn = shadow.getElementById('prev-btn');
  const nextBtn = shadow.getElementById('next-btn');
  const batchInfo = shadow.getElementById('batch-info');
  const videoGrid = shadow.getElementById('video-grid');
  const badgeCount = shadow.getElementById('badge-count');

  function setPanelOpen(open) {
    isExpanded = open;
    panel.classList.toggle('open', isExpanded);
  }

  function renderUI() {
    badgeCount.textContent = batches.length;

    if (batches.length === 0) {
      batchInfo.textContent = '暂无记录';
      prevBtn.disabled = true;
      nextBtn.disabled = true;
      videoGrid.innerHTML = `<div class="empty-tip">正在等待抓取首页推荐视频，刷新或点击“换一换”会自动保存~</div>`;
      return;
    }

    if (currentBatchIndex < 0 || currentBatchIndex >= batches.length) currentBatchIndex = 0;

    const batch = batches[currentBatchIndex];
    batchInfo.textContent = `第 ${currentBatchIndex + 1} / ${batches.length} 批 · ${batch.time}`;
    prevBtn.disabled = currentBatchIndex === 0;
    nextBtn.disabled = currentBatchIndex >= batches.length - 1;

    videoGrid.innerHTML = batch.videos.map(v => `
      <a class="video-card" href="${escapeHtml(v.url)}" target="_blank" rel="noopener noreferrer">
        <div class="cover-box">
          <img src="${escapeHtml(v.cover)}" alt="${escapeHtml(v.title)}" loading="lazy" />
          <div class="stats-mask">
            <div class="stats-left">
              <span>▶ ${escapeHtml(v.views)}</span>
              <span>💬 ${escapeHtml(v.danmaku)}</span>
            </div>
            <span>${escapeHtml(v.duration)}</span>
          </div>
        </div>
        <div class="video-title" title="${escapeHtml(v.title)}">${escapeHtml(v.title)}</div>
        <div class="video-meta">
          <span class="up-badge">UP</span>
          <span>${escapeHtml(v.author)} ${v.date ? '· ' + escapeHtml(v.date) : ''}</span>
        </div>
      </a>
    `).join('');
  }

  toggleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setPanelOpen(!isExpanded);
  });

  closeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setPanelOpen(false);
  });

  prevBtn.addEventListener('click', () => {
    if (currentBatchIndex > 0) {
      currentBatchIndex--;
      renderUI();
    }
  });

  nextBtn.addEventListener('click', () => {
    if (currentBatchIndex < batches.length - 1) {
      currentBatchIndex++;
      renderUI();
    }
  });

  // 悬浮窗展开后，点击页面其他区域直接折叠；点击“换一换”后重新抓取
  document.addEventListener('click', (e) => {
    const rollBtn = e.target.closest && e.target.closest('.roll-btn');
    if (rollBtn) {
      const before = lastSavedSignature;
      setTimeout(() => scrapeWithRetry({ expectChangeFrom: before || null }), 1000);
    }

    if (isExpanded && !e.composedPath().includes(host)) {
      setPanelOpen(false);
    }
  }, true);

  // ================= 3. 初始化 =================
  batches = loadBatches();
  renderUI();

  scrapeWithRetry();
})();

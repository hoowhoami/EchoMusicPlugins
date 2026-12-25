const STORAGE_KEY = 'echomusic-vinyl-rotation-settings';
const DEFAULT_SETTINGS = {
  scale: 100,
};

const clamp = (value, min, max) =>
  Math.max(min, Math.min(max, Number(value) || 0));

const normalizeSettings = (value) => {
  const source = value && typeof value === 'object' ? value : {};
  return {
    ...DEFAULT_SETTINGS,
    scale: clamp(source.scale ?? DEFAULT_SETTINGS.scale, 90, 150),
  };
};

let disposeSnapshot = null;
let observerRef = null;
let disposeWatch = null;
let disposeFullscreen = null;
let isChangingTrack = false;
let activeCtx = null;
let lastIsPlaying = null;
let lastPauseTime = 0;
let vinylElementsReady = false;
let cachedCoverContainer = null;
let lastCoverContainer = null;
let lastPage = null;
let vinylActive = false;
let pluginActive = false;
let syncScheduled = false;
let trackChangeFrame = 0;
let trackChangeTimer = 0;
let state = null;
let settingsDispose = null;
let settingsStyleDispose = null;
let saveTimer = 0;

// 宿主打开播放页时会给 [data-lyric-cover] 设 opacity:0 并用飞行克隆体顶替 460ms。
// 黑胶建在该元素内部，会被一起藏住，表现为关闭再打开时封面/黑胶晚半秒才出现。
// 这里把该属性挪到零尺寸占位元素上：宿主 rect() 得 null，改走它自带的整页淡入路径
// （源码注释：Coverless pages crossfade in place, including plugin-owned content），
// 不再 hide、不再生成飞行克隆，黑胶从第一帧就随页面淡入。
const COVER_ATTR = 'data-lyric-cover';
const COVER_SENTINEL_CLASS = 'echo-vinyl-cover-sentinel';
const COVER_ACTIVE_CLASS = 'echo-vinyl-cover-active';
let coverSentinel = null;
let coverAttrOwner = null;
let wrapperOriginalClass = null;

const restoreCoverTransition = () => {
  if (coverAttrOwner) {
    if (coverAttrOwner.isConnected && !coverAttrOwner.hasAttribute(COVER_ATTR)) {
      coverAttrOwner.setAttribute(COVER_ATTR, '');
      // 接管时抹掉了 .cover-wrapper 类名，停用时一并还原，
      // 否则播放页若还开着，宿主的宽高/圆角/阴影样式会丢失。
      if (wrapperOriginalClass) coverAttrOwner.className = wrapperOriginalClass;
    }
    coverAttrOwner = null;
  }
  wrapperOriginalClass = null;
  if (coverSentinel) {
    coverSentinel.remove();
    coverSentinel = null;
  }
};

const getLyricPage = () => {
  const page = document.querySelector('.lyric-page');
  if (!page || page.classList.contains('is-plugin-page')) return null;
  return page;
};

const isCoverModeActive = () => {
  const page = getLyricPage();
  return Boolean(page && page.querySelector('.cover-mode'));
};

const deferCoverTransition = () => {
  const page = getLyricPage();
  // 只在本插件真正接管封面（封面模式）时降级，AMLL / 写真等其它皮肤保持宿主动画。
  if (!page || !page.querySelector('.cover-mode .cover-container')) {
    restoreCoverTransition();
    return;
  }

  let sentinel = coverSentinel;
  if (!sentinel || sentinel.parentElement !== page) {
    if (sentinel) sentinel.remove();
    sentinel = document.createElement('span');
    sentinel.className = COVER_SENTINEL_CLASS;
    sentinel.setAttribute(COVER_ATTR, '');
    sentinel.setAttribute('aria-hidden', 'true');
    sentinel.style.cssText =
      'position:absolute;top:0;left:0;width:0;height:0;overflow:hidden;pointer-events:none;';
    page.appendChild(sentinel);
    coverSentinel = sentinel;
  } else if (!sentinel.hasAttribute(COVER_ATTR)) {
    sentinel.setAttribute(COVER_ATTR, '');
  }

  const owner = page.querySelector(`[${COVER_ATTR}]:not(.${COVER_SENTINEL_CLASS})`);
  if (owner) {
    owner.removeAttribute(COVER_ATTR);
    coverAttrOwner = owner;
  }
};

const SETTINGS_CSS = `
.echo-vinyl-settings {
  display: grid;
  gap: 14px;
  color: var(--color-text-main);
}

.echo-vinyl-settings-row {
  display: grid;
  gap: 7px;
}

.echo-vinyl-settings-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}

.echo-vinyl-settings-title {
  font-size: 13px;
  font-weight: 760;
}

.echo-vinyl-settings-hint {
  color: var(--color-text-secondary);
  font-size: 12px;
  line-height: 1.45;
}

.echo-vinyl-settings-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
`;

const scheduleSave = (ctx) => {
  if (saveTimer) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    saveTimer = 0;
    if (!state) return;
    void ctx.storage.set(STORAGE_KEY, normalizeSettings(state.settings));
  }, 240);
};

const updateSettings = (ctx, patch) => {
  if (!state) return;
  state.settings = normalizeSettings({ ...state.settings, ...patch });
  applySettings();
  scheduleSave(ctx);
};

const isWindowFullscreen = () => {
  if (document.fullscreenElement) return true;
  try {
    const ow = window.outerWidth;
    const oh = window.outerHeight;
    const sw = window.screen?.availWidth || window.screen?.width || 0;
    const sh = window.screen?.availHeight || window.screen?.height || 0;
    if (ow && oh && sw && sh && ow >= sw * 0.95 && oh >= sh * 0.95) return true;
  } catch(e) {}
  return false;
};

const applySettings = () => {
  if (!state) return;
  const scale = (isWindowFullscreen() ? 120 : state.settings.scale) / 100;

  const group = document.querySelector('.echo-vinyl-group');
  if (group) {
    const transform = `scale(${scale})`;
    if (group.style.transform !== transform) group.style.transform = transform;
  }
};

const cancelTrackChange = () => {
  if (trackChangeFrame) {
    cancelAnimationFrame(trackChangeFrame);
    trackChangeFrame = 0;
  }
  if (trackChangeTimer) {
    window.clearTimeout(trackChangeTimer);
    trackChangeTimer = 0;
  }
  isChangingTrack = false;
};

const cleanupVinylDom = (restoreHost = false) => {
  document.querySelectorAll('.echo-vinyl-group').forEach((group) => {
    const container = group.parentElement;
    const coverWrap = group.querySelector('.echo-vinyl-cover-wrap');
    if (restoreHost && container && coverWrap) {
      coverWrap.querySelectorAll('img').forEach((img) => {
        img.style.cssText = '';
        delete img.dataset.vinylStyled;
        container.appendChild(img);
      });
    }
    group.remove();
  });
  document.querySelectorAll('.echo-vinyl-disc, .echo-vinyl-cover-wrap, .echo-vinyl-tonearm').forEach((el) => el.remove());
  document.body.classList.remove('echo-vinyl-spinning');
  document.body.classList.remove(COVER_ACTIVE_CLASS);
  vinylElementsReady = false;
  cachedCoverContainer = null;
  lastCoverContainer = null;
  lastPage = null;
};

const teardownVinyl = () => {
  cancelTrackChange();
  cleanupVinylDom(false);
  restoreCoverTransition();
  vinylActive = false;
};

const setVinylSpinning = (playing, inCoverMode = isCoverModeActive()) => {
  const shouldSpin = Boolean(playing) && !isChangingTrack && inCoverMode;
  document.body.classList.toggle('echo-vinyl-spinning', shouldSpin);
};

const syncCoverMode = () => {
  const page = getLyricPage();
  const coverMode = page?.querySelector('.cover-mode') ?? null;
  if (!coverMode) {
    if (
      vinylActive ||
      vinylElementsReady ||
      coverSentinel ||
      coverAttrOwner ||
      document.body.classList.contains(COVER_ACTIVE_CLASS) ||
      document.body.classList.contains('echo-vinyl-spinning')
    ) {
      teardownVinyl();
    }
    return;
  }

  document.body.classList.add(COVER_ACTIVE_CLASS);
  vinylActive = true;
  deferCoverTransition();

  const coverContainer = coverMode.querySelector('.cover-container');
  if (!coverContainer) {
    if (lastCoverContainer) {
      vinylElementsReady = false;
      cachedCoverContainer = null;
      lastCoverContainer = null;
      lastPage = null;
      document.body.classList.remove('echo-vinyl-spinning');
    }
    return;
  }

  if (coverContainer !== lastCoverContainer) {
    const samePage = lastPage === page && Boolean(lastCoverContainer?.isConnected);
    lastCoverContainer = coverContainer;
    lastPage = page;
    if (samePage) onTrackChange();
    vinylElementsReady = false;
    cachedCoverContainer = null;
  } else if (lastPage !== page) {
    lastPage = page;
  }

  setupVinylElements();
  applySettings();
  setVinylSpinning(activeCtx?.player?.isPlaying?.value ?? lastIsPlaying ?? false, true);
};

const scheduleCoverSync = () => {
  if (syncScheduled) return;
  syncScheduled = true;
  queueMicrotask(() => {
    syncScheduled = false;
    if (!pluginActive) return;
    syncCoverMode();
  });
};

const createSettingsComponent = (ctx) =>
  ctx.vue.defineComponent({
    name: 'VinylRotationSettings',
    setup() {
      const { h, defineAsyncComponent } = ctx.vue;
      const Slider = defineAsyncComponent(ctx.ui.components.Slider);
      const Button = defineAsyncComponent(ctx.ui.components.Button);

      const slider = (label, key, min, max, hint) =>
        h('div', { class: 'echo-vinyl-settings-row' }, [
          h('div', { class: 'echo-vinyl-settings-line' }, [
            h('span', { class: 'echo-vinyl-settings-title' }, label),
            h('span', { class: 'echo-vinyl-settings-hint' }, String(state.settings[key])),
          ]),
          h(Slider, {
            modelValue: state.settings[key],
            min,
            max,
            step: 1,
            'onUpdate:modelValue': (value) =>
              updateSettings(ctx, { [key]: Number(value) }),
          }),
          hint ? h('div', { class: 'echo-vinyl-settings-hint' }, hint) : null,
        ]);

      return () =>
        h('div', { class: 'echo-vinyl-settings' }, [
          slider('唱片缩放', 'scale', 90, 150, '调整黑胶唱片和封面的大小，基于中心缩放。'),
          h('div', { class: 'echo-vinyl-settings-actions' }, [
            h(
              Button,
              {
                variant: 'outline',
                size: 'xs',
                onClick: () => updateSettings(ctx, DEFAULT_SETTINGS),
              },
              { default: () => '恢复默认' },
            ),
          ]),
        ]);
    },
  });

function injectVinylStyles() {
  const old = document.getElementById('echo-vinyl-global-style');
  if (old) old.remove();
  
  const style = document.createElement('style');
  style.id = 'echo-vinyl-global-style';
  style.textContent = `
    body.echo-vinyl-cover-active .lyric-page .cover-mode .cover-wrapper,
    body.echo-vinyl-cover-active .lyric-page .cover-mode .cover-wrapper *,
    body.echo-vinyl-cover-active .lyric-page .cover-mode .cover-side,
    body.echo-vinyl-cover-active .lyric-page .cover-mode .cover-side *,
    body.echo-vinyl-cover-active .lyric-page .cover-mode .cover-container,
    body.echo-vinyl-cover-active .lyric-page .cover-mode .cover-container * {
      background: transparent !important;
      background-color: transparent !important;
      background-image: none !important;
      box-shadow: none !important;
      border: none !important;
      outline: none !important;
      -webkit-mask-image: none !important;
      mask-image: none !important;
    }

    body.echo-vinyl-cover-active .lyric-page .cover-mode .cover-wrapper {
      overflow: visible !important;
      border-radius: 0 !important;
      width: 510px !important;
      height: 510px !important;
      min-width: 510px !important;
      min-height: 510px !important;
      padding: 0 !important;
      margin: 0 !important;
      position: absolute !important;
      filter: none !important;
      --shadow-cover: none !important;
    }

    body.echo-vinyl-cover-active .lyric-page .cover-mode .cover-container {
      overflow: visible !important;
      position: relative !important;
      display: flex !important;
      align-items: center !important;
      justify-content: center !important;
      width: 510px !important;
      height: 510px !important;
      min-width: 510px !important;
      min-height: 510px !important;
    }

    body.echo-vinyl-cover-active .lyric-page {
      overflow: visible !important;
    }

    body.echo-vinyl-cover-active .lyric-page .lyric-page-content {
      overflow: visible !important;
    }

    body.echo-vinyl-cover-active .lyric-page .cover-mode .cover-container::before,
    body.echo-vinyl-cover-active .lyric-page .cover-mode .cover-container::after {
      content: none !important;
      display: none !important;
    }

    .echo-vinyl-group {
      position: absolute !important;
      width: 510px !important;
      height: 510px !important;
      top: 0 !important;
      left: 0 !important;
      transform-origin: 255px 255px !important;
      pointer-events: none !important;
    }

    .echo-vinyl-cover-wrap {
      width: 225px !important;
      height: 225px !important;
      border-radius: 50% !important;
      overflow: hidden !important;
      z-index: 2 !important;
      position: absolute !important;
      top: 143px !important;
      left: 193px !important;
      animation: echoVinylSpin 20s linear infinite;
      animation-play-state: paused !important;
      transform-origin: center center !important;
    }

    .echo-vinyl-cover-wrap img {
      width: 100% !important;
      height: 100% !important;
      border: none !important;
      box-shadow: 0 4px 20px rgba(0, 0, 0, 0.4) !important;
      object-fit: cover !important;
      display: block !important;
      border-radius: 50% !important;
    }

    .echo-vinyl-disc {
      position: absolute !important;
      width: 355px !important;
      height: 355px !important;
      border-radius: 50% !important;
      z-index: 1 !important;
      background: #0d0d0f !important;
      box-shadow:
        0 2px 6px rgba(0,0,0,0.6),
        0 10px 30px rgba(0,0,0,0.7),
        0 25px 70px rgba(0,0,0,0.5),
        inset 0 0 2px rgba(255,255,255,0.06) !important;
      top: 78px !important;
      left: 128px !important;
      animation: echoVinylSpin 20s linear infinite;
      animation-play-state: paused !important;
      overflow: hidden !important;
      transform-origin: center center !important;
    }

    .echo-vinyl-disc::before {
      content: '' !important;
      position: absolute !important;
      top: 0 !important;
      left: 0 !important;
      right: 0 !important;
      bottom: 0 !important;
      border-radius: 50% !important;
      background:
        repeating-radial-gradient(
          circle at center,
          rgba(16,16,18,1) 0px,
          rgba(32,32,35,1) 1.5px,
          rgba(10,10,12,1) 3px,
          rgba(14,14,16,1) 3.8px,
          rgba(26,26,29,1) 5.3px,
          rgba(8,8,10,1) 7px
        ) !important;
    }

    .echo-vinyl-disc::after {
      content: '' !important;
      position: absolute !important;
      top: 0 !important;
      left: 0 !important;
      right: 0 !important;
      bottom: 0 !important;
      border-radius: 50% !important;
      background:
        linear-gradient(
          140deg,
          rgba(255,255,255,0.18) 0%,
          rgba(255,255,255,0.10) 10%,
          rgba(255,255,255,0.04) 20%,
          transparent 35%,
          transparent 50%,
          rgba(0,0,0,0.08) 70%,
          rgba(0,0,0,0.15) 100%
        ),
        radial-gradient(
          ellipse at 35% 20%,
          rgba(255,255,255,0.12) 0%,
          transparent 35%
        ) !important;
    }

    body.echo-vinyl-spinning .echo-vinyl-disc,
    body.echo-vinyl-spinning .echo-vinyl-cover-wrap {
      animation-play-state: running !important;
    }

    .echo-vinyl-tonearm {
      position: absolute !important;
      top: 5.51px !important;
      left: 224.88px !important;
      width: 161.24px !important;
      height: 144.98px !important;
      z-index: 99999 !important;
      pointer-events: none !important;
      overflow: visible !important;
      transform-origin: 80.4px 17px !important;
      transform: rotate(-35deg) translateZ(0) !important;
      will-change: transform !important;
      transition: transform 0.4s linear !important;
    }

    body.echo-vinyl-spinning .echo-vinyl-tonearm {
      transform: rotate(0deg) translateZ(0) !important;
    }

    .echo-vinyl-tonearm img {
      width: 100% !important;
      height: 100% !important;
      display: block !important;
      overflow: visible !important;
    }

    @keyframes echoVinylSpin {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }
  `;
  document.head.appendChild(style);
}

function setupVinylElements() {
  const page = getLyricPage();
  const coverContainer = page?.querySelector('.cover-mode .cover-container') ?? null;
  deferCoverTransition();
  if (!coverContainer) return;

  if (coverContainer === cachedCoverContainer && vinylElementsReady) return;

  const hasGroup = coverContainer.querySelector('.echo-vinyl-group');
  const hasDisc = coverContainer.querySelector('.echo-vinyl-disc');
  const hasCoverWrap = coverContainer.querySelector('.echo-vinyl-cover-wrap');

  if (!hasGroup || !hasDisc || !hasCoverWrap) {
    vinylElementsReady = false;
  }

  if (!vinylElementsReady) {
    let parent = coverContainer;
    while (parent && parent !== document.body) {
      parent.style.setProperty('overflow', 'visible', 'important');
      parent = parent.parentElement;
    }

    coverContainer.style.cssText = 'background:transparent!important;background-color:transparent!important;background-image:none!important;box-shadow:none!important;border-radius:0!important;border:none!important;overflow:visible!important;position:relative!important;display:flex!important;align-items:center!important;justify-content:center!important;width:510px!important;height:510px!important;min-width:510px!important;min-height:510px!important;';
    
    const coverWrapper = coverContainer.closest('.cover-wrapper');
    if (coverWrapper) {
      if (coverWrapper.className) wrapperOriginalClass = coverWrapper.className;
      coverWrapper.className = '';
      coverWrapper.style.cssText = 'background:transparent!important;background-color:transparent!important;background-image:none!important;box-shadow:none!important;overflow:visible!important;border-radius:0!important;width:510px!important;height:510px!important;min-width:510px!important;min-height:510px!important;border:none!important;padding:0!important;margin:0!important;position:absolute!important;outline:none!important;filter:none!important;';
      
      let pw = coverWrapper.parentElement;
      while (pw && pw !== document.body) {
        pw.style.setProperty('overflow', 'visible', 'important');
        pw = pw.parentElement;
      }
    }
    
    const coverSide = page.querySelector('.cover-mode .cover-side');
    if (coverSide) {
      coverSide.style.background = 'transparent';
      coverSide.style.boxShadow = 'none';
      coverSide.style.border = 'none';

      const songInfo = coverSide.querySelector('.song-info');
      if (songInfo) songInfo.style.display = 'none';
    }

    coverContainer.querySelectorAll('*').forEach(el => {
      if (el.classList.contains('echo-vinyl-disc') || 
          el.classList.contains('echo-vinyl-cover-wrap') || 
          el.classList.contains('echo-vinyl-tonearm') ||
          el.classList.contains('echo-vinyl-group') ||
          el.tagName === 'IMG') {
        return;
      }
      const text = el.textContent?.trim();
      if (text && !el.querySelector('img')) {
        el.style.display = 'none';
      }
    });

    let group = coverContainer.querySelector('.echo-vinyl-group');
    if (!group) {
      group = document.createElement('div');
      group.className = 'echo-vinyl-group';
    }

    let coverWrap = group.querySelector('.echo-vinyl-cover-wrap');
    if (!coverWrap) {
      coverWrap = document.createElement('div');
      coverWrap.className = 'echo-vinyl-cover-wrap';
    }

    const imgs = coverContainer.querySelectorAll('img');
    imgs.forEach(img => {
      if (img.closest('.echo-vinyl-tonearm')) return;
      if (img.parentElement !== coverWrap) {
        coverWrap.appendChild(img);
      }
      if (!img.dataset.vinylStyled) {
        img.style.width = '100%';
        img.style.height = '100%';
        img.style.border = 'none';
        img.style.borderRadius = '50%';
        img.style.objectFit = 'cover';
        img.style.display = 'block';
        img.dataset.vinylStyled = '1';
      }
    });

    let disc = group.querySelector('.echo-vinyl-disc');
    if (!disc) {
      disc = document.createElement('div');
      disc.className = 'echo-vinyl-disc';
    }

    let tonearm = group.querySelector('.echo-vinyl-tonearm');
    if (!tonearm) {
      tonearm = document.createElement('div');
      tonearm.className = 'echo-vinyl-tonearm';
      tonearm.setAttribute('data-v', '3');
      tonearm.innerHTML = `<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAaUAAAF6CAYAAAC5ukdUAAAAAXNSR0IArs4c6QAAAARzQklUCAgICHwIZIgAACAASURBVHic7d17eJTVvS/w75pbZjKTO0gCoYIil0BFSBRQLIjao4WeUot2u6032lpt7cHaWtmPZ7fWthRL3ba7fbzvUis9tcWW7l1RWxRRUQMSEISQiAiSQLiYG5lJZiYz8zt/TBITIMlkZs3M+06+n+fJk/Ay85v18ihf1uVdCyAiIiIiIqK+VLobQGQWImIB0PsLOP3/Ien1XQBEAESUUpGUNJLI5BhKRGcgIgqAFYD1zTffdBw/ftxx6NAh25EjR+w+n8/q8/mUz+dTnZ2dFgAIBALIysoCANjt9khRUZE4HI6I0+mMjB8/Pjh+/PjQ2LFjg2VlZZ0AwgDCSinptwFEwxRDiahLVxDZdu3a5di/f7+zqqrK2djYaK+rq7M0NjZGWltbpbW1NdLc3Bzp6OgYNFBcLpcqKCiw5OXlWXJyciyjR4+2FBcXh4uLi4NlZWX+uXPn+ktKSoJKqVAKbo/IFBhKNOyJiLWhoSGrsrLStXnz5uyDBw/ajxw5Ejl06FD4yJEjYZ2f5XK51OjRoy1jxoyxlZaWqtLS0mBFRUX7tdde2w4gyGE+Gu4YSjRsiYiturrauX79es97773nqq2tRX19fUh3EA1k9OjR1gkTJtjOOeccmTVrVvvFF1/sO//88wPsPdFwxVCiYUdErLW1tdnPPvtszq5du5wHDhwI19TUhGIZkksWl8ulJk2aZC8rK7NccMEF7QsXLvSWlZV1KKVSFpBERsBQomFDRCwNDQ3ONWvW5FZWVmbX1NSEqqurDdcjmTFjhn3KlCnWSy+91Hv77befBBDgoggaLmzpbgBRKoiIY+3atZ4XXnght6amBpWVlf50t6k/O3bs6KypqQnV19e7d+7cmb1o0aJWEfEqpTrT3TaiZGNPiTKaiKhdu3Zlr1u3Lu+NN95wvvvuu4HGxkbT9DoKCwstc+bMccybN6/9+uuvbx07dmxHuttElEwMJcpYImKtqqryPPXUUwVbtmyRHTt2mLanMXv2bEd5ebnceOONzbNmzfJxrokyFYfvKCOJiH316tX5zz//fM6WLVuChw8fNvVS68rKyuChQ4eszc3NIxYvXmwTkZNcoUeZiKFEGUdEHL/61a8KNmzY4F6/fr1h546G6siRI+F169ZF/H5/fmNjo01EmjnPRJmGoUQZRUSyVqxYUbhx40bXK6+8kjGB1K2jo0NefPHFQCAQ8AQCAdUVTMF0t4tIF4YSZQwRyfrRj35UtHHjxqzXX3894wKpW0dHh6xfv97v9/vdwWBQiUgTg4kyBUOJMoKIOFasWFH48ssvOzdv3pyxgdRbV08wOycnJ9IVTJxjItNjKJHpiYjtV7/6VcHGjRtdwyWQur3yyit+p9PpycvLi3QN5XFVHpkaQ4lMTUSs69aty9uwYYM7RXNIpz5GcabHKk59Diqpz0Vt3LgxkJWVlVtSUhLqWpVn6pWGNLwxlMjUtmzZ4n7uuefyNm7cGEjix6he33t/nfr7QN9D/rq/yxmua9PR0SGbNm0Kut3ugrPOOisEwKv7M4hShaFEplVXV+dauXJlwaZNmzqTsJnqqUFk6fXdcsq17tf1Dp5Ir++RU671DiktmpqaIlVVVeGnn346X0Q6lVLJDGmipGEokSmJiH3VqlV5VVVVSvNRE90h0zt4rACsl112Wc6yZcumlpWVlY8cObLM6XSOsdvtI61Way4Ah4gEIpFIa2dn5/H29vbDx44d27Vz5853H3roob3btm3zIhpKYfQNKm3hVF1dHSosLHSuXr06t2vhA+eXyHS4zRCZjoioqqqq3B/+8IdFmh+O7d0rsgCwTZo0Kfuhhx668OKLL742Ly9vlsViyR9q0XA4fLyxsfGtTZs2/eWOO+7Y3tTUFAQQQpLC6ZprrnGuWLHixOTJk9t01SRKFYYSmc6BAwecDz/88FnPPfecaOwl9e4V2S688ELPo48+etW0adNuycrKmqTpM9DR0bFzy5YtT910002b6urqOnB6OCXsnHPOsS1ZsiTy4IMPHuOOD2Q2lnQ3gGgoRMTy9ttve7Zv327TFEh9wgiA469//eslr7/++pry8vKf6QwkAHC5XNPnz5//67179/72ySefnA7A0fW5VvSdo4rbhx9+GNqzZ49j/fr1HhHhPzzJVBhKZCoNDQ3OF198MaeqqkrHRH7v4Tr75z73uaL6+vrlixcvfsLpdE7VUL9fbrf7wqVLl/5+375935wxY0YuosHUHUoJB8nbb78dfPHFF3MRDT0i02AokWmIiOWll15y79u3TzSstuv+y98KwHHXXXeN/fOf//zomDFjblVKpeQvcovF4p4wYcJdGzduXPWVr3ylGIAdmoKpqakpUlNTY127dq2bvSUyE4YSmYnjrbfe8uzcuTPReZI+PaSVK1ee9+CDDz7jdrsrEm/i0OXn51/55JNPPvbtb3+7FH2DKSE7duwIvvbaazldNYlMgaFEpiAi6ve//737/fffh6ZekgWA/f777z/nu9/97n85HI5SDc2Mm9Pp/PSqVaseu+OOO0ZDUzA1NTVFDh48aN20aVO2lkYSpQBDiczCXlVV5d69e7eOXpIFgO22224rWb58+aM2m61EQ/sSlpWVNfkXv/jFqs9//vOF6DvHFLeamprOl19+2S0i7C2RKTCUyBS2bNni3L9/v62pqSmRfd16VtpNmzbN8/Of//z+rKysczQ1UYvs7OxZTzzxxHcR7S0lvCJv//794b1792bt2rWLCx7IFBhKZHgiYqmsrHRpWALe00v685//fENeXt7lGpqnXXFx8ZfffPPNRYj2lhJe9FBfXy979uxxccEDmQFDiczAtm/fPmdNTU0i5wX1rLZbuXLlhEmTJn1DU9uS4qKLLrrn5ptvHgUNwVRfXx/atm2bC9xWjEyAoUSGV1tbm3Xw4EFrggscehY33Hbbbd+2WCx5mpqXFDabbdSPf/zjr0HD3NKRI0fCdXV1toaGBs4rkeExlMjQRERt3749q7GxMdG5JAXAtnr16vPz8/Ov1NS8pCotLf3SD37wg7MRnVtKqLd07NgxbN++PUtb44iShKFERmfds2dP1okTJxKZT+pZ4LBo0aKblVKmGMZSSuUsXbr0OnwSSnE7ceJEpLq6OktE+P88GRr/AyWjszY2Ntr379+fcCh95zvfKSksLJyvo1HhUAjtbW1o+fhjNB47ho8bGtB07BhaGxvR4fUiEtazT+yYMWMWXnrppTlIcAjv2LFj4fr6+u599ogMi6FERmc9fvx4Iv+d9ixwuOGGGz5jsVjciTRGIhF4T55E04kT8La1IRgMIhwOIyKCUDiMQCCAtpMn0Xj8ONq9Xogk9pyvzWYrue+++2YiwSG8pqamSHNzc/cScyLD4r+ayNCqqqrsra2tiZZRACznnXdeQnNJkUgELU1NCPj9PUV7R86pvz7Z0oJgMIi8/HwoS/xZMH369KsAvIYEh/A+/vhjy7Fjx6yJ1CBKNoYSGdr7779v9/l8CS9yuOCCC7I9Hs+n4y0iImhpakJHe/uQ3ufzeqGUQl5BQbwfjYKCgun45EHauM9damtrk71793IFHhkau/JkWCJiOX78uLW1tTXRpeDqm9/85vh4To3t1u7zwefzISIy5K+TJ0/C74//gFyHw3HON77xjbOQ4Aq8UCgUaWho4D9EydAYSmRkyufzWVpbW+PtKXX/BW4pKys7O95GiAhaW1oQiUTi/mppbo7346GUslxxxRVjkeDw3cmTJyOtra0W7uxARsZ/NZGRqfb2dh3/cFJFRUVj431zIBCAP5DYmYId7e3o7OyE3R7f6NnYsWOL8UkonTp9FbO2trbuVXxajl4n0o2hREamOjo6LEqphIfvPB7PWfEWCPj9iCS4ig6Ihlu8oeR2u4uQYE/J7/ejs7NTy8m2RMnCUCLDa2pqSjgRbDZb3LsZBDs7EYlEeroX8X4PheLfus9utye0lB0A/H6/dIUSkWExlIgGoZSCNYEl3T11NLSFKNMxlMjwCgsL1eHDhxPqLYVCobgnhRx2OywaQskW59AdAHR2dvoS/Xyn06nsdjvnksjQGEpkZOJyuSIJ7tcmAMTr9R6Pt0CW06mlp5TliP+cPZ/P14gEFyc4nU50hRKDiQyLoURGJtnZ2REk/uiCNDY21sX7ZofDAYfDgVBn/CexZzmdCfWU6urqjuKTMIk7VHJycuJ++JYoFficEhmZuN3uSH5+frzTMd1/+Uaqq6s/ircRSink5uXBarHA0usr1l9brVbk5sV/fJOIRF5++eU6JBgmubm5lry8vEiCqxmJkoqhRIallIqcddZZ4dzc3ISH7x555JEDkUikJd4iruxsuNxuWLvCxtoreAb7tTsnB1lOZ9w3EAwGP3z88cePd99LvHVsNpulpKQkkdN7iZKOoUSGNnHixE63251wKL377rvtXq/3vXiLKKWQm58Pp8vVpzc02Fe2242c3NwEmg80NzfvBBBGAvveAUBOTo6aMmVK/GOQRCnAUCJDKy8v78xLYOiriwCI7Nu3b0MiRSwWC3ILCuDOyYHNau3TKzr1y2a1wpObC09eHpRKbDH4zp07X0KCgQQAI0aMiIwaNUrPQU9EScJQIqMLn3XWWYnsEt495BX+wx/+8HokEkloabVSCtkeD3KLipDt8cDucMBqtUaH6mw2OBwOZOfkIG/ECLjc7oQDKRwON/z0pz/djmhPKe7hu8LCQktBQUF3b4vIsBhKZHThoqKiznPPPTeRc4AEQOThhx9uaGpq2qSjUVarFU63GzkFBcgbMQL5I0cir6gInoICOLOztTzXBAD19fXr33jjjTYk2FMaNWqUtbS0NAiAc0pkaAwlMrrw1KlTAyNHjkw4lACEn3/++adFxBR/MYtI229/+9s/45NeUtxGjhxpKSsrCyil2FMiQ2MokaEppWTmzJmBoqKihBc7AAjdeuutu1paWhKaW0qVI0eO/OWBBx74CAkO3QHAqFGjMHPmzMS2OidKAYYSGd6kSZMC48aNC7tcrkQmaLp7S51PPPHEryORSMJnrCdTKBQ6dt999z2F6HBbQkN3o0ePto4dOzZUUlLClXdkeAwlMoPQeeed5588eXIiO5D0LHhYvnz5B7W1tY9raltSbN26ddXTTz99DNFQSqiXVFpaaquoqOgA55PIBBhKZHhKqcjs2bM7Ro8enci8EvBJbyl03XXX/aG1tfUVDc3T7ujRo3+65JJLnoeGQAKA0tJSNXXq1A7u5EBmwFAiU5g1a5b/3HPPDRUWFiY6txQBEN69e7f3+9///v2BQOBDTU3Uwufzbb3tttseAtAJDQ/MnnvuudYpU6YEzj///KCuNhIlE0OJzKKzvLzcN23atPh3NY3q6S098cQTDStXrrwjFAo1aGhfwgKBQM0999zzvb///e9N0DCXBACTJ0+2X3HFFT6lFOeTyBQYSmQKSim56aabfBMnTkSCCx6AXose7r///g8feuihrwaDwXoNzYyb3+9/75577rn90UcfPYJoLynhQCosLLSMGzcuPH/+/HYtjSRKAYYSmUnw4osv9k6fPl1Hb6knmJYvX77v3nvvvdHn821LvIlD19LSsuHrX//67b/+9a/roSmQAGDGjBmOefPmtXXVJDIFhhKZhlIqctVVV/kmT56sq7ckiM7bBH/5y1/WXXfddXccPnx4tYikbP5l//79v1mwYME9a9asOYq+gZRwL2ny5Mnha6+91scFDmQmDCUylZKSEv9nP/tZb3l5eZaGcn16TC+88EJjaWnpyr/97W+3+f3+PRrq9yscDqOtrQ1btmx5c8eOHSfRdw4p4RCZM2eO4+qrrz4JgAscyFQYSmQqSqnI9ddf3zZz5syQhiXiQK8VeYgGQ/Caa6558zOf+cxXqqqq/i0QCNRq+IwekUgEPp8PXq8XVqsVF1544bSuz014pV23srIy29SpU4MLFy70spdEZsNQIjMK3nTTTa0zZsxIdG6pt55VeQCC77zzTktFRcVz06dPv279+vVfa25u/ke8hwSKCILBILxeL9ra2gAATqcTdrsdo0aNqoCmMOo2efJk29KlS1u54o7MKJEn5InSQiklItI+b948V2Njo7OyslLXEFV3MHTvNRepra0NLVq0aBOANy677LKcZcuWTS0rKysfN27cN6xWa9aZdgOPRCIIh8MIhUIIh8MIh8M9x6Lb7fY+hwC63e6Z0BhIc+fOdS5atKht0qRJXHFHpsRQIlNSSnXW1dW1fvTRR1mHDh2yHjlyRNfhdd0BEen1PQzA8uqrrwZfffXVzQDeOnLkyOzs7OyLRKIvF5Ges5OUUn2CpzuIuq/3fp3Vah35m9/8Zuydd95Zl2jDy8rKbBdffHHw1ltvPamU4mF+ZEoMJTKtsWPHdlRWVjY3NzePWLduXaSjo0Pn/In0+q4QDSfV/RUOh991uVw9odSbUuq0r+7rvb93W7BgwUwACYVSYWGhpby83HrzzTc3KaW4GziZFueUyNRmzZrlW7JkSeuCBQt0rMbrT+9VehEA4cbGxi02mw12u/20L5vNBqvV2nMibe8e0plOoh05cuTMRBrncrnU/PnzHUuXLm0uKyvjsB2ZGntKZGpKqbCItB46dMjm9/vdr7zyij/JHykAsGbNmq2rVq1Cfz2locjJybkokQYtWLAga8mSJSfnz5/fxkP8yOwSfQCRyBBExLFixYqif/zjH87XX389JcNXwWDwTbvdPk5DqdC8efMmxtPuyy+/3LlkyRLv7bff3qSU4tEUZHrsKVFGUEoFRaSps7OzCEBWKoKpvb19e15e3jgNpWw/+9nPZl5yySVvD+VNn/3sZ7OuuOKK9ttvv72FgUSZgqFEGUMpFRCRRrvdXuh0Op3//Oc/kxpMLS0t2/Py8q7RUevss8+eCSCmUHK5XGrBggVZV155pW/ZsmXNSinu2kAZg6FEGaU7mNxud4HdbnevX78+aXNMO3fu3Hr22WdrqZWfnx/TYgeXy6WuvvrqrCuvvJJDdpSRGEqUcbqH8nJzcyNZWVk5W7ZsCR4+fFj7AoC777675vOf/7xPKeVOtJbL5Rp0scPo0aOt8+fPty9evLjl2muvPclAokzEhQ6UsUTEWlVV5XnqqacKXnvtNdm7d6/2bXfa29ufc7lcc3TUWr169SVLly49eKbfmz17tqO8vFxuvPHG5lmzZnm5yo4yFXtKlLG6louftNvtoeLi4ry33nor64033gjqfMjW6/Vu1RVKl1xyyUwAB3tfKywstMyZM8cxb9689uuvv7517NixHTo+i8ioGEqU0bp2yfaJSOfatWs9o0ePzq2pqYGu/fLq6+u3jxw5UkcpjBgxYiaAvwLRuaNPf/rTjpkzZ8qiRYuau3b85garlPEYSjQsdM0ztcydO9e/Zs2a3NGjR2fX1NSEqqurE5qXeeyxx7Y+/vjjWtro8XguAoAZM2bYp0yZYr300ku9ixYtaistLfXzCAoaLjinRMOOiFhra2uzn3322Zxdu3Y5Dxw4EK6pqQnFO6wXDAZfs9vtE3S0bcWKFZ+22+0fL1y40FtWVtbBjVVpuGEo0bAlIrbq6mrn+vXrPe+9956rtrYW9fX1oaHuON7S0vJwXl7edTraFA6HF1ut1vVcWUfDFYfvaNjq+ovfKyIdDQ0NWZWVla7NmzdnHzx40FlfXy+xBlRzc/N2XaFktVorlFL/raMWkRkxlGjY6xoiaxeRji9+8Ysnd+3a5di/f7+zqqrK2djY6Kirq7M0NjZGTp48GWlpaZHm5uY+x2Rs375967hx43Q1Z66uQkRmxOE7ojMQEQXACsBaW1vrqK6udhw6dMh25MgRu8/nswYCAUtrays6OzstgUAA69ev366UytXw0V4ABRy+IyKiAYmIRURsIuIQEWfXl0tEskXkBdGnIt33SpQuPOSPKEZKqYhSKqSUCiql/F1fHUqpdgCva/woDuHRsMVQItKjUmOtSzTWIjIVzikRaSAiTgBt0LN46KhSqkRDHSLTYU+JSAOllB/ANk3likVknKZaRKbCUCLSR+cQ3nyNtYhMg6FEpM9rGmvN0liLyDQYSkT66OwpcQUeDUtc6ECkkYjsBTBZU7kCpVSLplpEpsCeEpFenFciSgBDiUivNzXW4vNKNOwwlIj02qyxFueVaNjhnBKRZiLSDCBfQ6kQovNKXg21iEyBPSUi/TZpqmMDMFtTLSJTYCgR6afzeSUO4dGwwlAi0k/nvNI8jbWIDI9zSkSaiYgNQDMAj4ZyfgA5PPSPhgv2lIg06woQXb0lJwAe+kfDBkOJKDl0Pq/EITwaNhhKRMnB55WI4sA5JaIk6Dr0rxnR4bdEtSilCjTUITI89pSIkkDzoX/5InKBplpEhsZQIkoenfNK8zXWIjIshhJR8mzSWIuLHWhY4JwSUZKIiAdAm6ZynFeiYYE9JaIk6dpI9V1N5TivRMMCQ4kouTZprDVfYy0iQ2IoESWXzs1ZOa9EGY9zSkRJJCL5iD6vpAPnlSjjsadElERKqRZwXokoZgwlouTbpLEWD/2jjMZQIko+zisRxYhzSkRJpnle6ahSqkRTLSLDYU+JKMk0zysVi8hkTbWIDIehRJQamzTWmq+xFpGhMJSIUkPnvNL/0liLyFA4p0SUAnxeiSg27CkRpQCfVyKKDUOJKHU2aaw1X2MtIsNgKBGlDp9XIhoE55SIUkTzvJIXQIFSKqSpHpEhsKdElCKa55U8ACo01SIyDIYSUWq9orEWh/Ao4zCUiFLrZY21rtBYi8gQOKdElEIi4kF0XsmmoZwf0Xklv4ZaRIbAnhJRCimlvAC2aSrnBI+yoAzDUCJKPW45RNQPhhJR6r2ksdZ8jbWI0o5zSkQpJiJOROeVnBrKhQCM7FpuTmR67CkRpVjXwoRKTeVsYG+JMghDiSg9/qGx1uUaaxGlFUOJKD02aazF55UoY3BOiSgNRMQG4ASAfE0lxyulDmqqRZQ27CkRpUHXRqqbNJZkb4kyAkOJKH04r0R0Cg7fEaWJiEwGsFdTOR6RThmBPSWiNFFK1QA4qKlcvojwKAsyPYYSUXpt0liLQ3hkegwlovTSOa90lcZaRGnBOSWiNBKREYguDdfBj+iWQ15N9YhSjj0lojRSSn0MvUdZzNdUiygtGEpE6afziPSFGmsRpRxDiSj9dB5lwYdoydQ4p0SUZl1bDjUD8GgqeZ5S6gNNtYhSij0lojRLwpZDXIVHpsVQIjIGnUvDeUQ6mRaH74gMQPOWQ15El4b7NdUjShn2lIgMQPOWQx4AczXVIkophhKRcehchfcFjbWIUoahRGQc6zXW4mIHMiXOKREZhIh4EN1yyKmpJJeGk+mwp0RkEF171m3WWJK9JTIdhhKRsehcGs55JTIdDt8RGYjmpeHcNZxMhz0lIgPRvDTcCe6FRybDUCIyHp1Lw7lrOJkKQ4nIeHQuDV+ksRZR0nFOichgRMSJ6K7hupaGz1FKVWqqRZRU7CkRGUzXnnUvayzJITwyDYYSkTFxCI+GJQ7fERmQiJQCqNNYcqxSql5jPaKkYE+JyIC6AuRdjSWXaKxFlDQMJSLj0jmEx3klIiKKn4jMFn06RWREuu+JaDDsKREZVNcy7qOaytnADVrJBBhKRMb2vMZaX9JYiygpGEpExvYXjbWu6Howl8iwGEpExrYJgK5dvj3gEB4ZHEOJyMC6dnfQuUErh/DI0BhKRMb33xprLeYQHhkZQ4nI+J4HENJUywNgvqZaRNoxlIgMTinVgujcki4cwiPDYigRmYPOVXiLRcSmsR6RNgwlInPQ+bzSCHAIjwyKoURkAl0btG7WWPLLGmsRacNQIjIPnUN4/8JVeGREDCUi83hOYy0+SEuGxFAiMokkDOFxFR4ZDkOJyFx0r8LjEB4ZCkOJyFx0D+Et1liPKGEMJSIT4So8ynQMJSLz0TmEt4gn0pKRMJSIzOdZ6NsLzwbgXzTVIkoYQ4nIZJRSR6F3L7wbNNYiSghDicic/qSx1mwRmaCxHlHcGEpE5vQ3AH6N9W7WWIuIiIYbEVkn+tRx53AyAvaUiMzraY21SsFth8gAGEpE5vUSgI811uMQHqUdQ4nIpJRSfuhd8LBYRIo11iMaMoYSkbmt0VjLBuArGusREdFwIyJ7NS542Jfu+6HhjT0lIvPTueBhgogs0liPiIiGExEpFpFOjb2lv6f7noiIyMREZK3GUBLhDg+UJhy+I8oMOofwAOBbmusRxUSluwFElDiJ7sZwANGHYHVoATBeKdWiqR5RTNhTIsoASqkQgP/SWDIf7C1RGrCnRJQhJPrgax2izxvpcBTR3pLOjV+JBsSeElGG6Dpn6W8aSxYD+JrGekRENJyIyFzNq/AaRMSZ7vui4YM9JaIMopTaDGC3xpLFAG7XWI+IiIYTEflaEnpLnnTfFxERmZCIOLuCRKcfp/u+iIjIpERkueZQ6hSRyem+LyIiMiERyReRNs3BtCHd90WZjwsdiDJQ104MOh+mBYArROROzTWJiGg4kOju4R2ae0sdInJBuu+NMhd7SkQZquth2sc1l3UCWCs8Np2IiIYqSb0lEZE3hA/VUhKwp0SUwZLUWwKAuQBWJ6EuERFlMhEZISLNSegtifD5JSIiGioR+V6SQklE5JZ03x8REZmIiNhEZF+SQqlTRK5K9z0SEZGJiMiiJIWSSPRB3Yp03yMREZmIiDyXxGBqEJFx6b5HIiIyCUnuogcRkb0iMiLd90lERCYhIv+SxFASiT7DxKMuiIgoNiLyWJKD6UURsaX7PomIyAQkeubSjiQH0x/TfZ9ERGQSIlIq+g8DPNXD6b5PIiIyCRGpEP3nLp1qebrvk4iITEJEFkv0Adhkuivd90lERCYh+o9PP1WniCxJ930SEZFJSPJX5DGYiIgoNhLdH+9vSQ6mNhGZm+57JSIiExARj4hsTkEwzU735DNLvgAAEPBJREFUvRIRkQlI9LTavUkOpgYRmZzueyUiIhMQkQmS/GeYGExERBQbSc0zTA0iUpzueyUiIhMQkbmS/GeY9jKYiIgoJiKyhMFERESGISJ3JjmURKIbxPLICyIiGpyI/N8UBBPPYiIiotiIyC8ZTEREZBgi8iyDiYiIDEGi2xE9l4JgWic8vZaIiAbTFUzJ3o5IRGQtg4mIiAYlqdknj8FERESxEZERkvx98hhMREQUG0nNBq4MJiIiik1XMNWlIJj+mO57JSIiExCRyZL8ncVFRB5O970SEZEJMJiIiMhQRGSaJP/ICwYTERHFRqJHXjCYiIjIGBhMRERkKAwmIiIyFEnNIYEMJiIiig2DiYiIDIXBREREhsJgIiIiQxGRr6UglBhMREQUGxG5i8FERESGwWAiIiJDYTAREZGhMJiIiMhQGExERGQoDCYiIjIUBhMRERlKCoPpURGxpft+iYjI4FIYTGsZTERENCgGExERGQqDiYiIDIXBREREhsJgIiIiQ2EwERGRoaQwmF4VEU+675eIiAwuhcH0BoOJiIgGxWAiIiJDYTAREZGhpDCY3haR4nTfLxERGVwKg2kvg4mIiAbFYCIiIkNhMBERkaGIyO0i0hlP0hw4cEC+973vyc9//nNpa2sb9OUiMjnd95uJVLobQESkk4gsAfBHADHvynD48GEsX74cra2tAIBPfepTeOCBB1BYWDjQ244CuEwpVZNIe6kvhhIRZZyhBNOJEydw77334uOPP+5zvbi4GA888ACKiwccqWMwaWZJdwOIiHRTSj0H4HoAocFe+/jjj58WSABw9OhRLF++HHV1dQO9vRjAOyIyt/uCiOSLyE0i8lcRqRSRDSLygIhMGfqdDD8MJSLKSLEGk83Wf2eqqakJ9957L/bs2TNQCQ+AF0VkrojMBlAJ4GkAXwQwC8AVAP4dwFYRWS4i1iHdyDDD4TsiymiDDeW1trbi/vvvx/79+/ut4XA4cNddd2Hu3Ln9vgaAD0AHgBGDNOk/ASxXSnUM8rphiaFERBlPRBYDeAbRXs1pOjo6sGrVKmzbtq3fGkop3HbbbVi4cKGOJq0BcKdSqlVHsUzCUCKiYaFr3udF9BNM4XAYjzzyCDZs2DBgnRtuuAFf/vKXdTTpBQC3KKVO6CiWKRhKRDRsDBZMALB69WqsW7duwDpf+MIX8NWvflVHkyoBLFFKHdZRLBMwlIhoWIklmNauXYtnnnlmwDqXX345vvWtbw24UCJGtQAWKqX6n9QaRrj6joiGFaXUZgBXI/qM0Rlde+21uOOOO2Cx9P9XpMfj0RFIADAJwCYRqdBRzOzYUyKiYalrm6BXEX3W6Izefvtt/Md//AcCgUCf65dffjmWLVumu0nHAdyolPqn7sJmwp4SEQ1LXbswXIYBekxz5szBT37yE+Tk5PRcKy8vx7e+9a1kNOksAH8SES2rKIiIyIREZLKINAy0+2pdXZ3ccsstsmzZsojP5xvqXq9D5RORO9L950JERGkiIqUSPZKiX8eOHQu3tLREkp1IXYIicp+IcIqFiGg4EpFi6T+YQiISTlEg9faQiGSl+8+GiIjSQM4cTJGur3T5rYjkDN56IiLKOCLiEZHNXYEQlvQGUre/iUhRuv9siIgoDSQaTG9Jeobs+vO6iJSk+88m2bgknIjodDYA2TDW35GXAtggIuPS3ZBkMtIfOBGRUdwAYHq6G3EGUwG8JiJGbJsWDCUiotP9a7ob0B8R+ZSIvCQil6W7LcnAUCIiOl1ZuhtwJiLS/WNxJBJ5LhQKfSmd7UkGhhIR0ekM99Bqr0Dq/rkQwO9CodDX09WmZGAoERGdrjrdDejtDIHU/d0D4DednZ33pqVhScBQIiI63bPpbkC3AQKp+2cHgJWdnZ0ru342NcN1UYmI0k1ECgC8gehqt3S3pc/3Qa49abfb71ZKeVPZRp0YSkREZyAi5wH4B4DxaWxDn++xXBORv2ZlZX1dKdWUwqZqw1AiIuqHiIwF8N8AZqThs/t8H8q1SCTyajgc/lePx9PvWVFGxVAiIhqAiIwC8AcAl6fwM/t8j+daJBLZqZT63y6X61DSG6wRFzoQEQ1AKXUMwLUAnkvF5+kIJABQSk0H8FogEEj7vNhQMJSIiAahlGoGcAuAJ5L5OYMFTazXetUZFw6HN3R0dFyqu63JwlAiIoqBUsoH4E4AK5NRfwhBM9RrJZFIZJ3P5/uC5iYnBUOJiChGSqlOpdS/Afg+gKCuuprCZ6BrRSLyjNfrvVVXm5OFoURENERKqVUAvgkg4eeBUhBI3d9zRORRr9f73UTbnExcfUdEFCcRuQbAk4juQxfP+0/7OQXXIgBWejyeHyqlQvG0O5kYSkRECRCR+QD+CKB4iO877edEV9wN5T1KqUc9Hs/3lFLtva5nA5gAIAdAI4D9SqnOodxXohhKREQJEpHzAfwdwKdifP2AP6fw2p9yc3NvR3QqZxmArwIY06up1QB+CeAZpZQ/lntLFEOJiEgDETkbwPMApsXw2j7f03lNKbUpJyfHDeDCAZq8BsCdSqnWwe4tUQwlIiJNRKQE0R3GPzPAa/p8T+c1pRTcbjcslpjWvL0A4Bal1IlYXhwvrr4jItJEKdUA4BpE98s7jZECCQCys7NjDSQA+ByA/xGRMYO+MgEMJSIijZRSjQBuBLC69/VUhs+ZPvdU2dnZsFqtg99QX7MBbBSRc4f6xlgxlIiINFNKtQG4A8BDQGqCZii1XS4XbDbb0G7qExMBbBKRingLDIShRESUBEqpAIB7ANwHoM+y6mQETazXXC4X7Hb7EO/mNKUA1ovIZxMtdCoudCAiSjIRuT0SifwCgDud80lOpxNZWVla7qlLC4A7lFLajo9nKBERpUAoFPoygMcA5AOpD6SsrCw4nc5+2xcIBPDBBx/AYrHg3HPPhcPhiPXW2gHco5R6JNY3DIShRESUIp2dnVcqpdaIyFlA6gLJ4XDA5XIN2LZ9+/ahtrYWAFBUVISZM2cOpVcVAnA/gJ8ppSKxvulMOKdERJQidrt9g9Vq/RyA+lStuLPb7QP2kLr1DqDGxkZUVlaio6Nj0Pd1sQH4CYBVIpLQ+CBDiYgohZRSVeFweD6AWiC+RQ9nunamwLJarXC5XFBq8EGx0tJSTJgwoefXbW1teOutt9DW1jboe3u5G8BjIpIzlDf1xuE7IqI0aG9vH2O1Wp9D9Nkf7cN3FosFbrc7pkDq7cMPP0RNTQ0ikegoXFZWFmbOnImioqKhlPkfAEu7ntkaEoYSEVGatLW1jbTb7b9DdLcErdsHeTyeIQdSt7q6OuzZswehUPRkC7vdjunTp6O4eEgboW8GcF3XLhcxYygREaVRU1NTntvt/k0kEvlK97VEA2kI+9n16+jRo9i5cyc6O6OPWNlsNkydOhVjx44dSpk9ABYppQ7G+gaGEhFRmomIq6Oj40Gl1LcT3c/O7XbHs33QGTU2NmL79u0IBAIAokOCkyZNwrnnDmmXoUMAvqCUejeWFzOUiIgMQESsfr//30Xk/4qItdd1nPpzf6vvsrOzE9k+6Iza2tqwdevWPivxJkyYgIkTJw6lN3YUwA1KqY2DvZChRERkIO3t7f9HRFYCcA2lt5Sdna1j+6Az6ujowDvvvIOTJ0/2XDv77LNRVlY2lF5ZE4DblFJ/GehFDCUiIoPp6Oj4Sjgc/g2APCC2/eyGsANDXAKBALZv347Gxk8W1JWUlOD8888fShh6AdytlHqyvxcwlIiIDMjn8y2MRCK/AzACSOl+dv0KBoPYtWsXjh492nNtxIgRmDFjxlDaEATwA6XUg2f6TYYSEZFBtbe3zw6Hw38RkdHd14ayn10yhEIhVFdX49ChQz3X8vLyUFFRMehWRqf4OYB/V0oFe19kKBERGdjJkycnicgLSqlzhrqfXbJEIhHU1tZi//79Pdeys7Nx0UUXwePxDKXUYwC+o5Tyd19gKBERGVxjY+NYm822DkA5EH1mKNbtg5Lpgw8+wPvvv9+z+4PT6UR5eTkKCgqGUuZupdTD3b9gKBERmYDX6x0VCoXWWK3WK+LZPihZPvroI1RXVyMcDgMAHA4Hpk+fjlGjRsVa4jiAyUqpZoChRERkGu3t7WOcTud2pdRZ/b2mrq4Ozc3NOOecc4Y6lBa3hoYG7Nq1q8/uD9OmTUNpaWmsJa5WSr0ERLcbJyIiE3C5XDMB9BtILS0t2LlzJwDg+PHj8QylxaWkpAR2ux07duxAIBBAKBTqCanx48fHUqJniwgeXUFEZB7XDfSbVqu1Z1jP7/fjnXfewbFjx1LSsBEjRuCiiy7qWXwRiURQXV2N2traMx67cYpA9w8MJSIi8xgz0G/m5ORg5syZPQ+zBoNB7NixA/X19SlpXF5eHubMmdMzbCgi2LdvH2pqagYLpr3dPzCUiIjMY9CjYEtKSlBeXt7zMGv3UNqBAweS3jggujR89uzZKCws7Lm2f//+noUQZ7ALQFX3LxhKRETmURnLixIcSkuY0+lERUVFzwq80tLS/jZv9QO4l88pERGZkIhMBvAOgJiW1bW3t2Pr1q3wer0918aNG4cpU6ZoO95iIOFwGMFgEA6H40yfFwKwTCn1SO+L7CkREZmEUqoGwIpYX3+mobSDBw/2Wb6dTFarFS6Xq78AvP/UQALYUyIiMhURcQD4IYB/Q4x/hweDQezcubPPSryRI0dixowZSd9dvB8PAbhHKXXaWCJDiYjIhETkuwB+CiCm7blDoRB2797dZyVefn4+KioqUr2p628BfFMpFTjTbzKUiIhMSkSWAvglgJxYXh+JRLB3794+K/HcbjcuuugiuN3uJLWyj3UAblJKeft7AUOJiMjERGQxgKcAFMX4+p6NVLtX4nWvlsvPz09iS7EJwJeUUk0DvYihRERkciLyGQDPAiiJ9T0HDx7E3r17+2ykOmPGDIwcOTIZTdwJ4Cql1NHBXshQIiLKACIyDcDzAM6O9T2HDx/G7t27e1bi2e12TJs2DWPGDLhxxFAdBPAZpVRdLC9mKBERZQgR+RSAvwM4P9b3nDhxAjt27EAwGD0A1mq1YsqUKRg3bpyOJh0BcKVSqjrWNzCUiIgyiIgUA/gjgPmxvqelpQXbtm2D3x/dWEEphYkTJ2LChAmJnNv0MYDFSqk3h/ImhhIRUYYRkUIATwK4Jtb3+Hw+bN26FT6fr+fa+PHjMWXKlP62CBrISQA3KKWeH+obGUpERBlIRDyILhf/aqzv8fv92LZtG1paWnqulZaWYtq0abDZYj5+rwPAN5RSzwylvd0YSkREGapr94efALgn1vd0H3dx4sSJnmujRo3C9OnTY9n9IQzgbqXUf8bTXoChRESU8URkOYAfAYhpT6HOzk7s3r0bhw8f7rlWUFCAioqKniMx+nG/UupHibSVG7ISEWU4pdRKAN8G4BvstUB0afj555/fZwVec3Nzn2G9M/gVgB8n0EwADCUiomFBKfUEgFsANMfyeqvViqlTp2LixIkAors+5OT0u5vR0wCWK6UiGppKRETDhYhcLiJHZQi8Xq8EAoH+fvt/RCQ33fdFREQmJSIzROTQUIKpH6+LSEx77hEREfVLRMaLSHUCgfSeiMS81x4REdGARGS0iGyOI5A+EpGY99gjIiKKiYiMkOi8UKyOiEjMe+sRERENiYjkisjvYgikj0VkXrrbS0REGU5EnCKyUkT6W2b3kYhcnux2cEcHIiLqISIVAJYCqACQC6AO0eMw/p9S6uN0to2IiIiIiIiIiIiIiIiIiIjIUP4/nD6kknii8/0AAAAASUVORK5CYII=" alt="">`;
    }

    if (!group.contains(disc)) group.appendChild(disc);
    if (!group.contains(coverWrap)) group.appendChild(coverWrap);
    if (!group.contains(tonearm)) group.appendChild(tonearm);
    if (!coverContainer.contains(group)) coverContainer.appendChild(group);

    vinylElementsReady = true;
    cachedCoverContainer = coverContainer;
  }
}

function onTrackChange() {
  if (isChangingTrack) return;
  isChangingTrack = true;
  document.body.classList.remove('echo-vinyl-spinning');
  if (trackChangeFrame) cancelAnimationFrame(trackChangeFrame);
  if (trackChangeTimer) window.clearTimeout(trackChangeTimer);

  trackChangeFrame = requestAnimationFrame(() => {
    trackChangeFrame = 0;
    trackChangeTimer = window.setTimeout(() => {
      trackChangeTimer = 0;
      isChangingTrack = false;
      setVinylSpinning(activeCtx?.player?.isPlaying?.value ?? lastIsPlaying ?? false);
    }, 100);
  });
}

export async function activate(ctx) {
  if (disposeSnapshot) { try { disposeSnapshot(); } catch(e) {} disposeSnapshot = null; }
  if (observerRef) { observerRef.disconnect(); observerRef = null; }
  if (disposeWatch) { try { disposeWatch(); } catch(e) {} disposeWatch = null; }
  if (settingsDispose) { try { settingsDispose(); } catch(e) {} settingsDispose = null; }
  if (settingsStyleDispose) { try { settingsStyleDispose(); } catch(e) {} settingsStyleDispose = null; }
  if (saveTimer) { window.clearTimeout(saveTimer); saveTimer = 0; }
  cancelTrackChange();
  activeCtx = ctx;

  cleanupVinylDom(true);
  restoreCoverTransition();
  vinylActive = false;
  pluginActive = true;

  state = ctx.vue.reactive({
    settings: normalizeSettings(await ctx.storage.get(STORAGE_KEY)),
  });

  injectVinylStyles();
  syncCoverMode();
  applySettings();

  const onResize = () => applySettings();
  document.addEventListener('fullscreenchange', onResize);
  window.addEventListener('resize', onResize);
  disposeFullscreen = () => {
    document.removeEventListener('fullscreenchange', onResize);
    window.removeEventListener('resize', onResize);
  };

  settingsStyleDispose = ctx.css.inject(SETTINGS_CSS, { id: 'echomusic-vinyl-rotation-settings' });
  settingsDispose = ctx.ui.settings.define({
    title: '黑胶唱片',
    description: '调整黑胶唱片和封面的缩放比例，以及唱针高度。',
    component: createSettingsComponent(ctx),
  });

  if (ctx && ctx.player) {
    try {
      lastIsPlaying = ctx.player.isPlaying?.value;
      setVinylSpinning(Boolean(lastIsPlaying));
      if (ctx.vue && ctx.vue.watch) {
        disposeWatch = ctx.vue.watch(ctx.player.isPlaying, (val) => {
          if (isChangingTrack) return;
          const now = Date.now();
          if (val) {
            if (lastPauseTime && (now - lastPauseTime) < 600) {
              lastPauseTime = 0;
              onTrackChange();
              return;
            }
            setVinylSpinning(true);
          } else {
            lastPauseTime = now;
            setVinylSpinning(false);
          }
          lastIsPlaying = val;
        });
      }
    } catch(e) {}
  }

  if (ctx && ctx.nowPlaying) {
    ctx.nowPlaying.getSnapshot().then((snapshot) => {
      lastIsPlaying = snapshot?.playback?.isPlaying;
      setVinylSpinning(Boolean(lastIsPlaying));
    }).catch(() => {});

    disposeSnapshot = ctx.nowPlaying.onSnapshot((snapshot) => {
      if (isChangingTrack) return;
      const val = snapshot?.playback?.isPlaying;
      const now = Date.now();
      if (val) {
        if (lastPauseTime && (now - lastPauseTime) < 600) {
          lastPauseTime = 0;
          onTrackChange();
          return;
        }
        setVinylSpinning(true);
      } else if (val === false) {
        lastPauseTime = now;
        setVinylSpinning(false);
      }
      lastIsPlaying = val;
    });
  }

  // 播放页每次挂载、卸载或切换皮肤都会触发 DOM 变化；统一在微任务中同步，
  // 只有处于「封面」皮肤时才挂载黑胶与唱针，其它皮肤彻底清理。
  observerRef = new MutationObserver(() => {
    scheduleCoverSync();
  });
  observerRef.observe(document.body, { childList: true, subtree: true });

  syncCoverMode();
}

export function deactivate(ctx) {
  pluginActive = false;
  cancelTrackChange();
  activeCtx = null;
  if (disposeSnapshot) {
    try { disposeSnapshot(); } catch(e) {}
  }
  if (observerRef) observerRef.disconnect();
  if (disposeWatch) { try { disposeWatch(); } catch(e) {} disposeWatch = null; }
  if (disposeFullscreen) { disposeFullscreen(); disposeFullscreen = null; }
  if (settingsDispose) { try { settingsDispose(); } catch(e) {} settingsDispose = null; }
  if (settingsStyleDispose) { try { settingsStyleDispose(); } catch(e) {} settingsStyleDispose = null; }
  if (saveTimer) { window.clearTimeout(saveTimer); saveTimer = 0; }
  state = null;

  cleanupVinylDom(true);
  restoreCoverTransition();
  vinylActive = false;
  document.getElementById('echo-vinyl-global-style')?.remove();

  const coverMode = getLyricPage()?.querySelector('.cover-mode');
  if (coverMode) {
    const c = coverMode.querySelector('.cover-container');
    if (c) {
      c.style.cssText = '';
      c.querySelectorAll('*').forEach(el => { el.style.cssText = ''; });
    }
    // 接管时对 cover-wrapper / cover-side / song-info 写入的内联样式一并还原，
    // 使停用后（即使播放页还开着）恢复宿主原样。属性此时已还原，故按属性定位。
    const w = coverMode.querySelector('[data-lyric-cover]') ?? coverMode.querySelector('.cover-wrapper');
    if (w) w.style.cssText = '';
    const side = coverMode.querySelector('.cover-side');
    if (side) {
      side.style.background = '';
      side.style.boxShadow = '';
      side.style.border = '';
      const songInfo = side.querySelector('.song-info');
      if (songInfo) songInfo.style.display = '';
    }
  }
}

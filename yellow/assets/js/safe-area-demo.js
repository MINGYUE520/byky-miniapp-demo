/**
 * 百医可依居民端 HTML 原型 · 桌面预览默认全面屏安全区与会议模拟模块
 * ------------------------------------------------------------
 * 【运行环境与边界规范】
 * 1. 普通桌面浏览器直接打开（>=760px 且非移动触屏设备）：
 *    默认启用「iPhone 灵动岛」安全区预览（顶部 59px 状态栏 + 底部 34px Home Indicator），
 *    开箱即见真实全面屏布局效果，并在会议演示面板中支持切换其他机型。
 * 2. 真实手机打开（iPhone / Android / 微信客户端 / 移动端 390px 视口）：
 *    严禁显示任何模拟灵动岛或模拟状态栏，--demo-safe-top / --demo-safe-bottom 强制为 0px，
 *    完全由真实浏览器 / WebView 通过 CSS env(safe-area-inset-*) 处理系统安全区。
 * 3. 正式微信小程序上线必须移除本脚本，改用 wx.getWindowInfo() 与
 *    wx.getMenuButtonBoundingClientRect() 动态计算导航高度与胶囊避让区域。
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'byky_demo_safe_area_v2';
  var DEFAULT_DESKTOP_PRESET = 'iphone-island';

  var PRESETS = {
    'iphone-island': {
      key: 'iphone-island',
      label: 'iPhone 灵动岛',
      short: '灵动岛',
      top: 59,
      bottom: 34,
      cutout: 'island',
      barColor: '#161412',
      note: '桌面默认预览：模拟 iPhone 灵动岛顶部 59px + 底部 34px（仅桌面演示，非真实设备参数）'
    },
    'iphone-notch': {
      key: 'iphone-notch',
      label: 'iPhone 刘海屏',
      short: '刘海屏',
      top: 47,
      bottom: 34,
      cutout: 'notch',
      barColor: '#161412',
      note: '桌面模拟：iPhone 刘海屏顶部 47px + 底部手势区 34px（仅演示）'
    },
    'android-punch': {
      key: 'android-punch',
      label: '安卓挖孔屏',
      short: '挖孔屏',
      top: 34,
      bottom: 16,
      cutout: 'punch',
      barColor: '#1f1d1a',
      note: '桌面模拟：安卓居中挖孔屏顶部 34px + 底部手势条 16px（仅演示）'
    },
    normal: {
      key: 'normal',
      label: '普通安卓屏幕',
      short: '普通屏',
      top: 0,
      bottom: 0,
      cutout: 'none',
      barColor: '#1f1d1a',
      note: '桌面模拟：普通浏览器 / 非全面屏，顶部 0px，底部 0px'
    },
    'gesture-only': {
      key: 'gesture-only',
      label: '底部手势区',
      short: '底部手势',
      top: 0,
      bottom: 34,
      cutout: 'gesture',
      barColor: '#161412',
      note: '桌面模拟：普通顶部 + 底部 Home Indicator 34px（仅演示）'
    }
  };

  var ORDER = ['iphone-island', 'iphone-notch', 'android-punch', 'normal', 'gesture-only'];
  var currentKey = 'normal';
  var overlayEl = null;
  var panelRoot = null;

  function isRealMobileDevice() {
    var ua = navigator.userAgent || '';
    if (/iPhone|iPod|Android.*Mobile|Windows Phone|HarmonyOS|MicroMessenger/i.test(ua)) {
      return true;
    }
    if (
      window.matchMedia &&
      window.matchMedia('(pointer: coarse)').matches &&
      !window.matchMedia('(any-pointer: fine)').matches
    ) {
      return true;
    }
    return false;
  }

  function isDesktopPreview() {
    return window.innerWidth >= 760 && !isRealMobileDevice();
  }

  function injectStyles() {
    if (document.getElementById('byky-safe-demo-style')) return;
    var style = document.createElement('style');
    style.id = 'byky-safe-demo-style';
    style.textContent = [
      '.byky-hw-overlay{position:fixed;inset:0;pointer-events:none;z-index:90;display:flex;justify-content:center}',
      '.byky-hw-frame{position:relative;width:100%;max-width:430px;height:100%}',
      '.byky-hw-top{position:absolute;top:0;left:0;right:0;display:flex;align-items:center;justify-content:space-between;padding:0 24px;font:600 14px/1 "Baiyi Sans SC",sans-serif;font-variant-numeric:tabular-nums;letter-spacing:-.01em;user-select:none}',
      '.byky-hw-top.is-island{height:59px;padding:4px 24px 0}',
      '.byky-hw-top.is-notch{height:47px;padding:2px 20px 0;font-size:13.5px}',
      '.byky-hw-top.is-punch{height:34px;padding:0 16px;font-size:12px}',
      '.byky-hw-time{min-width:46px;text-align:left}',
      '.byky-hw-status{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;font-weight:600}',
      '.byky-hw-status svg{display:block;flex:none}',
      '.byky-hw-sig{width:16px!important;height:11px!important;fill:currentColor!important;stroke:none!important}',
      '.byky-hw-bat{width:24px!important;height:12px!important;fill:none!important;stroke:currentColor!important;stroke-width:1.2!important}',
      '.byky-hw-bat .bat-fill{fill:currentColor!important;stroke:none!important}',
      '.byky-hw-island{position:absolute;top:11px;left:50%;transform:translateX(-50%);width:120px;height:34px;border-radius:999px;background:#0b0b0d;box-shadow:0 1px 4px rgba(0,0,0,.22)}',
      '.byky-hw-island::after{content:"";position:absolute;right:12px;top:50%;transform:translateY(-50%);width:11px;height:11px;border-radius:50%;background:radial-gradient(circle at 38% 38%,#2b3348 0%,#121622 52%,#08090c 100%);box-shadow:inset 0 0 0 1px rgba(255,255,255,.07)}',
      '.byky-hw-notch{position:absolute;top:0;left:50%;transform:translateX(-50%);width:148px;height:30px;border-radius:0 0 18px 18px;background:#0b0b0d}',
      '.byky-hw-punch{position:absolute;top:10px;left:50%;transform:translateX(-50%);width:14px;height:14px;border-radius:50%;background:#111;box-shadow:0 0 0 1.5px rgba(255,255,255,.32)}',
      '.byky-hw-bottom{position:absolute;bottom:0;left:0;right:0;display:flex;align-items:flex-end;justify-content:center;padding-bottom:8px}',
      '.byky-hw-homebar{width:134px;height:5px;border-radius:999px;background:rgba(22,20,18,.8)}',
      '.byky-hw-homebar.is-android{width:92px;height:4px;margin-bottom:-2px;background:rgba(22,20,18,.48)}',
      '.demo-safe-divider{height:1px;background:#ebe4d8;margin:4px 0 2px}',
      '.demo-safe-head{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:13px;font-weight:700;color:#253a2e}',
      '.demo-safe-badge{font-size:10.5px;font-weight:600;padding:2px 7px;border-radius:999px;background:#e2ece3;color:#253a2e;white-space:nowrap}',
      '.demo-safe-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;margin-top:6px}',
      '.demo-safe-grid button{min-height:32px;padding:5px 6px;border-radius:9px;font-size:11.5px;font-weight:600;border:1px solid #dfd6c7;background:#faf7f1;color:#4a4339;text-align:center;cursor:pointer;transition:background .15s,border-color .15s,color .15s}',
      '.demo-safe-grid button:hover{background:#f2ece0}',
      '.demo-safe-grid button[aria-pressed=true]{background:#253a2e;border-color:#253a2e;color:#fff}',
      '.demo-safe-grid button:last-child{grid-column:1/-1}',
      '.demo-safe-note{margin:6px 0 0;font-size:11px;line-height:1.5;color:#7a7266}',
      '.demo-safe-float{display:none}',
      '@media(min-width:760px){.demo-safe-float{display:flex;flex-direction:column;gap:6px;position:fixed;top:20px;right:20px;width:232px;background:#fffdf9;border:1px solid #e5ddd0;border-radius:16px;padding:14px 13px;box-shadow:0 10px 30px rgba(42,34,24,.10);z-index:25;color:#342c24}}'
    ].join('\n');
    document.head.appendChild(style);
  }

  function ensureOverlay() {
    if (overlayEl) return overlayEl;
    overlayEl = document.createElement('div');
    overlayEl.className = 'byky-hw-overlay';
    overlayEl.id = 'bykySafeAreaOverlay';
    overlayEl.setAttribute('aria-hidden', 'true');
    overlayEl.hidden = true;
    document.body.appendChild(overlayEl);
    return overlayEl;
  }

  var SIGNAL_SVG = '<svg class="byky-hw-sig" width="16" height="11" viewBox="0 0 16 11" fill="currentColor" stroke="none" aria-hidden="true"><rect x="0.5" y="7.2" width="2.6" height="3.3" rx="0.8"/><rect x="4.5" y="5.1" width="2.6" height="5.4" rx="0.8"/><rect x="8.5" y="2.8" width="2.6" height="7.7" rx="0.8"/><rect x="12.5" y="0.5" width="2.6" height="10" rx="0.8"/></svg>';
  var BATTERY_SVG = '<svg class="byky-hw-bat" width="24" height="12" viewBox="0 0 25 12" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><rect x="0.8" y="1.2" width="20.2" height="9.6" rx="2.6" opacity=".88"/><rect class="bat-fill" x="2.6" y="3" width="16.6" height="6" rx="1.3" fill="currentColor" stroke="none"/><path d="M22.6 4.2v3.6" stroke-width="1.6" stroke-linecap="round" opacity=".65"/></svg>';

  function renderOverlay(preset) {
    var el = ensureOverlay();
    if (!preset || (preset.top === 0 && preset.bottom === 0)) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    var cutoutHtml = '';
    var topMod = '';
    if (preset.cutout === 'island') {
      cutoutHtml = '<div class="byky-hw-island"></div>';
      topMod = 'is-island';
    } else if (preset.cutout === 'notch') {
      cutoutHtml = '<div class="byky-hw-notch"></div>';
      topMod = 'is-notch';
    } else if (preset.cutout === 'punch') {
      cutoutHtml = '<div class="byky-hw-punch"></div>';
      topMod = 'is-punch';
    }

    var topHtml = preset.top > 0
      ? '<div class="byky-hw-top ' + topMod + '" style="height:' + preset.top + 'px;color:' + preset.barColor + '">' +
          '<span class="byky-hw-time">9:41</span>' +
          cutoutHtml +
          '<span class="byky-hw-status">' + SIGNAL_SVG + '<span>5G</span>' + BATTERY_SVG + '</span>' +
        '</div>'
      : '';

    var bottomHtml = preset.bottom > 0
      ? '<div class="byky-hw-bottom" style="height:' + preset.bottom + 'px">' +
          '<div class="byky-hw-homebar ' + (preset.cutout === 'punch' ? 'is-android' : '') + '"></div>' +
        '</div>'
      : '';

    el.innerHTML = '<div class="byky-hw-frame">' + topHtml + bottomHtml + '</div>';
    el.hidden = false;
  }

  function syncScrollGuard() {
    var guard = document.getElementById('safeTopGuard');
    if (!guard) return;
    var scrolled = (window.scrollY || document.documentElement.scrollTop || 0) > 8;
    guard.classList.toggle('is-scrolled', scrolled);
  }

  function updatePanelUI() {
    if (!panelRoot) return;
    var preset = PRESETS[currentKey] || PRESETS.normal;
    var badge = panelRoot.querySelector('[data-safe-badge]');
    var note = panelRoot.querySelector('[data-safe-note]');
    if (badge) badge.textContent = preset.short;
    if (note) note.textContent = preset.note;
    panelRoot.querySelectorAll('[data-safe-preset]').forEach(function (btn) {
      btn.setAttribute('aria-pressed', String(btn.dataset.safePreset === currentKey));
    });
  }

  function applyPreset(key, persist) {
    // 真实手机强制屏蔽任何模拟参数与遮罩层
    if (isRealMobileDevice()) {
      key = 'normal';
      persist = false;
    }
    var preset = PRESETS[key] || PRESETS.normal;
    currentKey = preset.key;
    var root = document.documentElement;
    root.style.setProperty('--demo-safe-top', preset.top + 'px');
    root.style.setProperty('--demo-safe-bottom', preset.bottom + 'px');
    root.dataset.demoDevice = preset.key;
    renderOverlay(preset);
    updatePanelUI();
    syncScrollGuard();
    if (persist) {
      try { sessionStorage.setItem(STORAGE_KEY, preset.key); } catch (e) {}
    }
    return preset;
  }

  function buildControlsHtml() {
    return (
      '<div class="demo-safe-head">' +
        '<span>机型安全区预览</span>' +
        '<span class="demo-safe-badge" data-safe-badge>灵动岛</span>' +
      '</div>' +
      '<div class="demo-safe-grid">' +
        ORDER.map(function (k) {
          var p = PRESETS[k];
          return '<button type="button" data-safe-preset="' + p.key + '" aria-pressed="false">' + p.label + '</button>';
        }).join('') +
      '</div>' +
      '<p class="demo-safe-note" data-safe-note></p>'
    );
  }

  function mountPanel() {
    var slot = document.getElementById('demoSafeAreaSlot');
    if (slot) {
      slot.innerHTML = '<div class="demo-safe-divider"></div>' + buildControlsHtml();
      panelRoot = slot;
    } else {
      var aside = document.createElement('aside');
      aside.className = 'demo-safe-float';
      aside.setAttribute('aria-label', '桌面会议机型安全区切换');
      aside.innerHTML = buildControlsHtml();
      document.body.appendChild(aside);
      panelRoot = aside;
    }
    panelRoot.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-safe-preset]');
      if (!btn) return;
      applyPreset(btn.dataset.safePreset, true);
    });
    updatePanelUI();
  }

  function getInitialPreset() {
    // 1. 真实手机绝对不启用桌面模拟
    if (isRealMobileDevice()) {
      return 'normal';
    }
    // 2. 桌面浏览器若带明确调试参数则优先使用
    var params = new URLSearchParams(location.search);
    var urlPreset = params.get('demoDevice');
    if (urlPreset && PRESETS[urlPreset]) {
      return urlPreset;
    }
    // 3. 普通桌面浏览器直接打开（>=760px）：恢复当前会话选择，否则默认 iPhone 灵动岛
    if (isDesktopPreview()) {
      try {
        var saved = sessionStorage.getItem(STORAGE_KEY);
        if (saved && PRESETS[saved]) return saved;
      } catch (e) {}
      return DEFAULT_DESKTOP_PRESET;
    }
    // 4. 移动端窄视口（<760px，如 390px 模拟测试且无参数）保持原生 0px 安全区表现
    return 'normal';
  }

  function init() {
    injectStyles();
    mountPanel();
    applyPreset(getInitialPreset(), false);
    window.addEventListener('scroll', syncScrollGuard, { passive: true });
    window.addEventListener('resize', function () {
      if (isRealMobileDevice()) {
        if (currentKey !== 'normal') applyPreset('normal', false);
        return;
      }
      var params = new URLSearchParams(location.search);
      if (params.get('demoDevice')) return;
      if (window.innerWidth < 760 && currentKey !== 'normal') {
        applyPreset('normal', false);
      } else if (isDesktopPreview() && currentKey === 'normal') {
        try {
          var saved = sessionStorage.getItem(STORAGE_KEY);
          applyPreset(saved && PRESETS[saved] ? saved : DEFAULT_DESKTOP_PRESET, false);
        } catch (e) {
          applyPreset(DEFAULT_DESKTOP_PRESET, false);
        }
      }
    });
  }

  window.BYKY_SAFE_AREA_DEMO = {
    set: function (key) { return applyPreset(key, true); },
    get: function () { return PRESETS[currentKey] || PRESETS.normal; },
    isDesktopPreview: isDesktopPreview,
    isRealMobileDevice: isRealMobileDevice,
    presets: PRESETS,
    syncScrollGuard: syncScrollGuard
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

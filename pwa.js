/* 五十音读音测验 — PWA 安装引导
 * 独立文件，不侵入 app.js：注册 Service Worker，并在浏览器允许时提供「安装到桌面」按钮。
 */
(function () {
  'use strict';

  /* 1. 注册 Service Worker */
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js').catch(function (err) {
        console.warn('SW register failed:', err);
      });
    });
  }

  var bar = document.getElementById('installBar');
  var btn = document.getElementById('btnInstall');
  var close = document.getElementById('btnInstallClose');
  if (!bar || !btn) return;

  var deferredPrompt = null;

  function isStandalone() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  }

  function hideBar() {
    bar.hidden = true;
  }

  function showBar(text) {
    if (isStandalone()) return;            /* 已经是安装态就不显示 */
    try {
      if (localStorage.getItem('kanadrill_install_dismissed') === '1') return;
    } catch (e) {}
    if (text) document.getElementById('installText').textContent = text;
    bar.hidden = false;
  }

  /* 2. 浏览器支持安装（Chrome/Edge/Android）：接住提示，改由自定义按钮触发 */
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredPrompt = e;
    showBar('');
  });

  btn.addEventListener('click', function () {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      deferredPrompt.userChoice.then(function () {
        deferredPrompt = null;
        hideBar();
      });
    } else {
      /* iOS Safari：无法程序化安装，给出手动指引 */
      showIosHint();
    }
  });

  /* 3. iOS / 不支持 beforeinstallprompt：按钮改成打开「添加到主屏幕」说明 */
  function showIosHint() {
    document.getElementById('installText').innerHTML =
      '点底部「分享」→「添加到主屏幕」，即可像 App 一样全屏使用';
  }

  var ua = navigator.userAgent;
  var isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIOS && !isStandalone()) {
    btn.textContent = '怎么安装';
    showBar('');
  }

  /* 4. 关闭按钮：本次会话不再提示 */
  if (close) {
    close.addEventListener('click', function () {
      try { localStorage.setItem('kanadrill_install_dismissed', '1'); } catch (e) {}
      hideBar();
    });
  }

  /* 5. 安装完成后收起提示 */
  window.addEventListener('appinstalled', hideBar);
})();

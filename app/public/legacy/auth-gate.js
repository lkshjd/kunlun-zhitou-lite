/*
 * auth-gate.js — 主窗口的登录态适配层（无侵入注入，不修改压缩产物）
 *
 * 做四件事：
 *   1. 按当前登录账号的功能权限，隐藏左侧菜单里没有权限的入口
 *      （真正的拦截在主进程 ipcGuard；这里只是别让用户点了才报错）
 *   2. 同样按 bidder 权限隐藏主进程注入的「投标人资料」竖条入口
 *   3. 若落地的页面恰好是没权限的（应用无路由，默认页固定），自动切到第一个有权限的页面
 *   4. 在右下角显示「当前账号 / 角色」，并提供「用户管理」「切换账号(退出登录)」入口
 *      —— 主窗口原本没有这两个入口，管理员无法进入用户管理
 *
 * React 重新渲染会把菜单 DOM 换掉，所以用 MutationObserver 反复应用。
 *
 * 该脚本只依赖 window.yibiaoBridge（preload 通过 contextBridge 暴露）。
 */
(function () {
  'use strict';

  // 左侧菜单 label → 需要的功能 key（与 authStore.FEATURES 对齐）
  var PAGE_TO_FEATURE = {
    '项目管理': 'project',
    '技术方案': 'workspace',
    '商务标': 'workspace',
    '知识库': 'knowledge',
    '标书查重': 'duplicateCheck',
    '废标项检查': 'review',
    '投标机会': 'project',
    '标书审核': 'review',
    '测试页': 'config',
    '设置': 'config',
  };

  var ROLE_LABEL = { admin: '管理员', sub_admin: '二级管理员', user: '普通用户' };

  // 谁能看到「用户管理」入口：
  //   admin      → 管全部账号
  //   sub_admin  → 管自己创建的账号（只能分配自己拥有的功能，后端 authStore 已强制）
  //   普通用户    → 不显示
  function canManageUsers() {
    if (!state.me) return false;
    return state.me.role === 'admin' || state.me.role === 'sub_admin';
  }

  function getBridge() {
    return (typeof window !== 'undefined' && (window.yibiaoBridge || window.yibiao)) || null;
  }

  var state = { me: null, tried: false };

  function allowed(featureKey) {
    if (!state.me) return true;
    if (state.me.role === 'admin') return true;
    if (!featureKey) return true;
    return (state.me.permissions || []).indexOf(featureKey) >= 0;
  }

  // ---------- 1. 菜单隐藏 ----------
  function applyMenuGate() {
    if (!state.me || state.me.role === 'admin') return;
    var nodes = document.querySelectorAll('nav.sidebar-nav button[aria-label], .settings-trigger[aria-label]');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var label = el.getAttribute('aria-label') || '';
      var key = PAGE_TO_FEATURE[label];
      if (key && !allowed(key)) {
        el.style.display = 'none';
        el.setAttribute('aria-hidden', 'true');
      } else {
        el.style.display = '';
        el.removeAttribute('aria-hidden');
      }
    }
  }

  // ---------- 1b. 主进程注入的「投标人资料」竖条同样受 bidder 权限控制 ----------
  var BIDDER_ENTRY_ID = 'yb-bidder-profile-entry';

  function applyBidderEntryGate() {
    var entry = document.getElementById(BIDDER_ENTRY_ID);
    if (!entry) return;
    if (allowed('bidder')) {
      entry.style.display = '';
      entry.removeAttribute('aria-hidden');
    } else {
      entry.style.display = 'none';
      entry.setAttribute('aria-hidden', 'true');
    }
  }

  // ---------- 1c. 落地页兜底 ----------
  // 应用没有路由，"当前页"由 aria-current="page" 标记。若账号对该页所属功能
  // 没权限，页面里的 IPC 调用会整片报错（表现为"所有功能都用不了"）。
  // 此时自动切到第一个有权限的菜单（只做一次，之后交给用户）。
  var redirected = false;

  function applyLandingRedirect() {
    if (redirected) return;
    if (!state.me || state.me.role === 'admin') { redirected = true; return; }
    var navs = document.querySelectorAll('nav.sidebar-nav button[aria-label]');
    if (!navs.length) return; // 菜单还没渲染，下一轮再看
    var active = document.querySelector('nav.sidebar-nav button[aria-label][aria-current="page"]')
      || document.querySelector('.settings-trigger[aria-current="page"]');
    if (!active) return; // 认不出当前页，不要乱点
    if (active.style.display !== 'none') { redirected = true; return; } // 当前页有权限
    for (var i = 0; i < navs.length; i++) {
      if (navs[i].style.display !== 'none') {
        redirected = true;
        try { navs[i].click(); } catch (e) { /* 忽略 */ }
        return;
      }
    }
    redirected = true; // 一个可用的都没有
  }

  // ---------- 2. 右下角账号栏 ----------
  var BAR_ID = 'yb-auth-bar';

  function ensureBar() {
    if (document.getElementById(BAR_ID)) return;
    if (!document.body) return;

    var bar = document.createElement('div');
    bar.id = BAR_ID;
    bar.style.cssText = [
      'position:fixed', 'right:16px', 'bottom:16px', 'z-index:2147483000',
      'display:flex', 'align-items:center', 'gap:8px',
      'padding:7px 10px', 'border-radius:999px',
      'background:rgba(255,255,255,0.96)',
      'border:1px solid #e5e7eb',
      'box-shadow:0 6px 20px rgba(15,23,42,0.12)',
      'font:12px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif',
      'color:#1a1f36',
    ].join(';');

    var who = document.createElement('span');
    who.id = 'yb-auth-who';
    who.style.cssText = 'padding-left:2px;white-space:nowrap';
    bar.appendChild(who);

    function mkBtn(text, primary) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.style.cssText = [
        'border:0', 'cursor:pointer', 'border-radius:999px',
        'padding:5px 11px', 'font-size:12px', 'font-weight:600',
        primary
          ? 'background:linear-gradient(135deg,#667eea,#764ba2);color:#fff'
          : 'background:#f3f4f6;color:#374151',
      ].join(';');
      return b;
    }

    var btnUsers = mkBtn('用户管理', false);
    btnUsers.id = 'yb-auth-users';
    btnUsers.onclick = function () {
      var api = getBridge();
      if (!api || !api.user) return;
      Promise.resolve(api.user.openManager()).catch(function (e) {
        alert('打开用户管理失败：' + ((e && e.message) || e));
      });
    };
    bar.appendChild(btnUsers);

    var btnLogout = mkBtn('退出登录', true);
    btnLogout.onclick = function () {
      if (!window.confirm('确定退出登录？退出后需要重新输入账号密码。')) return;
      var api = getBridge();
      if (!api || !api.auth) return;
      Promise.resolve(api.auth.logout())
        .catch(function () { /* 忽略 */ })
        .then(function () {
          // 主进程没有"回到登录页"的通道，直接提示用户重启软件
          alert('已退出登录，请重新启动软件以回到登录页。');
        });
    };
    bar.appendChild(btnLogout);

    document.body.appendChild(bar);
    refreshBar();
  }

  function refreshBar() {
    var who = document.getElementById('yb-auth-who');
    var btnUsers = document.getElementById('yb-auth-users');
    if (!who) return;
    if (state.me) {
      who.textContent = '当前账号：' + state.me.username + '（' + (ROLE_LABEL[state.me.role] || state.me.role) + '）';
    } else {
      who.textContent = '';
    }
    if (btnUsers) {
      btnUsers.style.display = canManageUsers() ? '' : 'none';
    }
  }

  // ---------- 3. DOM 变化后反复应用 ----------
  var scheduled = false;
  function scheduleApply() {
    if (scheduled) return;
    scheduled = true;
    (window.requestAnimationFrame || window.setTimeout)(function () {
      scheduled = false;
      try {
        if (state.me) {
          applyMenuGate();
          applyBidderEntryGate();
          applyLandingRedirect();
          ensureBar();
          refreshBar();
        }
      } catch (e) { /* 不影响主界面 */ }
    });
  }

  function startObserver() {
    if (!document.body) { setTimeout(startObserver, 60); return; }
    var mo = new MutationObserver(scheduleApply);
    mo.observe(document.body, { childList: true, subtree: true });
    scheduleApply();
  }

  // ---------- 启动 ----------
  async function boot() {
    var api = getBridge();
    if (!api || !api.auth) { setTimeout(boot, 120); return; }
    try {
      var me = await api.auth.getCurrentUser();
      if (!me && !state.tried) {
        // 主窗口刚起来时可能还没拿到会话，重试几次
        state.tried = true;
        setTimeout(boot, 300);
        return;
      }
      state.me = me || null;
    } catch (e) {
      state.me = null;
    }
    startObserver();
  }

  boot();
})();

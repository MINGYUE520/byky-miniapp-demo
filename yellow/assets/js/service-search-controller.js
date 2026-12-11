/**
 * 百医可依小程序 V2.1 · 医疗/养生共用服务检索 UI 控制器
 * ------------------------------------------------------------------
 * V2.1 核心精修：
 * 1. enableCategoryPanel 配置项：医疗页为 true（两列全部分类面板），养生页为 false（单层 8 分类，零面板 DOM 依赖与空节点风险）。
 * 2. 两页一级分类栏左侧均固定「全部」按钮，其余分类独立横向滑动。
 * 3. 提交新的非空搜索词触发全局搜索：清空旧分类/方向/区域/时间，保留当前城市与有效排序；清空搜索词仅清除关键词，不恢复已清除旧条件。
 * 4. 筛选草稿严格隔离：重置条件仅修改 draft，不改正式 state、不刷新列表；仅点「查看结果」提交，关闭/遮罩/Esc 全部放弃草稿；排序展示与实际状态 100% 一致。
 * 5. 拒绝定位后再次点击「距离优先」，直接重新弹出位置授权说明。
 * 6. 预约返回单卡局部刷新严禁放宽 dateRange 或跨执业点借号；约满展示「当前筛选时段已约满」，下线/审核撤销立即移除卡片。
 * 7. 显式处理目录加载失败、正式 API 异步 Promise 竞态防覆盖与请求失败报错（绝不静默回退虚构数据）。
 */
(function (global) {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function siteNameIncludesDistrict(institutionName, district) {
    if (!institutionName || !district) return false;
    if (institutionName.indexOf(district) !== -1) return true;
    var stem = district.replace(/[区县市]$/, '');
    return stem.length >= 2 && institutionName.indexOf(stem) !== -1;
  }

  function formatSiteExtraMeta(site) {
    var showDistrict = site.district && !siteNameIncludesDistrict(site.institutionName, site.district);
    return [showDistrict ? site.district : '', site.distanceText || ''].filter(Boolean).join(' · ');
  }

  function formatSiteAddress(site) {
    var parts = [];
    if (site.address) {
      if (site.district && site.address.indexOf(site.district) !== 0) {
        parts.push(site.district);
      }
      parts.push(site.address);
    } else if (site.district) {
      parts.push(site.district);
    }
    if (site.distanceText) parts.push(site.distanceText);
    return parts.join(' · ');
  }

  var DATE_RANGE_LABELS = {
    all: '不限时间',
    today: '今日可约',
    tomorrow: '明日可约',
    '3days': '近3日可约',
    weekend: '周末可约'
  };

  function createServiceSearchPage(config) {
    var adapter = global.BYKYDataAdapter;
    var $ = function (id) { return document.getElementById(id); };
    var domain = config.domain === 'wellness' ? 'wellness' : 'medical';
    var isWellness = domain === 'wellness';
    var categoryMode = config.categoryMode || (config.enableCategoryPanel === false ? 'flat-expandable' : 'hierarchical');
    var enableCategoryPanel = categoryMode === 'hierarchical' && config.enableCategoryPanel !== false;
    var enableFlatExpand = categoryMode === 'flat-expandable';

    // 清理旧版本跨页面遗留缓存，保证首页重进恢复默认状态、切换专区不继承不兼容筛选
    try {
      sessionStorage.removeItem('byky_preventive_state_v2');
      sessionStorage.removeItem('byky_wellness_state_v2');
    } catch (e) {}

    // 解析合法 URL 参数并经 normalizeQueryParams 校验隔离（兼容旧链接与历史 ID）
    var urlParams = {};
    try {
      var sp = new URLSearchParams(global.location.search);
      if (sp.get('city')) urlParams.city = sp.get('city');
      if (sp.get('categoryId')) urlParams.categoryId = sp.get('categoryId');
      if (sp.get('directionId')) urlParams.directionId = sp.get('directionId');
      if (sp.get('level1')) urlParams.level1 = sp.get('level1');
      if (sp.get('level2')) urlParams.level2 = sp.get('level2');
      if (sp.get('keyword')) urlParams.keyword = sp.get('keyword');
      if (sp.get('district')) urlParams.district = sp.get('district');
      if (sp.get('dateRange')) urlParams.dateRange = sp.get('dateRange');
      if (sp.get('sortBy')) urlParams.sortBy = sp.get('sortBy');
    } catch (e) {}

    var initial = adapter.normalizeQueryParams(domain, urlParams);

    var state = {
      domain: domain,
      city: initial.city,
      categoryId: initial.categoryId,
      directionId: initial.directionId,
      keyword: initial.keyword,
      district: initial.district,
      dateRange: initial.dateRange,
      sortBy: initial.sortBy,
      savedScrollY: 0,
      hasBookedInSession: false
    };

    var catPanelOpen = false;
    var catDraftL1Id = 'all';
    var lastCatTrigger = null;
    var flatCatsExpanded = false;

    var currentResult = null;
    var activeDetailKey = null;
    var activeDetailOriginalSiteId = null;
    var detailDirty = false;
    var lastSheetTrigger = null;
    var toastTimer = null;
    var activeRequestSeq = 0;

    var draft = {
      dateRange: 'all',
      district: '全部区域',
      sortBy: 'soonest'
    };

    var listEl = $(config.listElementId);

    function showToast(msg, ms) {
      var el = $('toast');
      if (!el) return;
      el.textContent = msg;
      el.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(function () { el.hidden = true; }, ms || 2200);
    }

    function scrollToListStart() {
      var anchor = $('listAnchor');
      if (anchor && global.scrollY > 56) {
        anchor.scrollIntoView({ behavior: 'auto', block: 'start' });
      }
    }

    function syncBodyScrollLock() {
      var overlayOpen = $('overlay') && !$('overlay').hidden;
      var detailOpen = $('detailView') && !$('detailView').hidden;
      var locked = (enableCategoryPanel && catPanelOpen) || overlayOpen || detailOpen;
      document.body.style.overflow = locked ? 'hidden' : '';
    }

    function ensureTabVisible(container, el, edgePad) {
      if (!container || !el) return;
      var pad = typeof edgePad === 'number' ? edgePad : 0;
      var viewLeft = container.scrollLeft;
      var viewRight = viewLeft + container.clientWidth;
      var elLeft = el.offsetLeft;
      var elRight = elLeft + el.offsetWidth;
      if (elLeft < viewLeft) {
        container.scrollLeft = Math.max(0, elLeft - pad);
      } else if (elRight > viewRight - 4) {
        var needed = elRight - container.clientWidth + 10;
        var children = container.children;
        var snapped = needed;
        for (var i = 0; i < children.length; i++) {
          if (children[i].offsetLeft >= needed) {
            snapped = children[i].offsetLeft;
            break;
          }
        }
        container.scrollLeft = Math.max(0, Math.min(snapped, elLeft));
      }
    }

    function getQueryPayload() {
      return {
        domain: state.domain,
        city: state.city,
        categoryId: state.categoryId,
        directionId: enableCategoryPanel ? state.directionId : '',
        keyword: state.keyword,
        district: state.district,
        dateRange: state.dateRange,
        sortBy: state.sortBy
      };
    }

    function buildHelpers() {
      return {
        esc: esc,
        siteNameIncludesDistrict: siteNameIncludesDistrict,
        formatSiteExtraMeta: formatSiteExtraMeta,
        formatSiteAddress: formatSiteAddress
      };
    }

    function syncFlatExpandUI() {
      if (!enableFlatExpand) return;
      var l1Row = $('wellnessL1Row') || $('l1Row');
      var toggleBtn = $('btnFlatToggle') || $('btnFlatCatToggle');
      var expandedPanel = $('l1FlatExpanded');
      if (l1Row) l1Row.classList.toggle('is-expanded', flatCatsExpanded);
      if (toggleBtn) {
        toggleBtn.setAttribute('aria-expanded', String(flatCatsExpanded));
        toggleBtn.setAttribute('aria-label', flatCatsExpanded ? '收起养生分类' : '展开全部养生分类');
      }
      if (expandedPanel) expandedPanel.hidden = !flatCatsExpanded;
    }

    function setFlatCatsExpanded(next) {
      if (!enableFlatExpand) return;
      flatCatsExpanded = Boolean(next);
      syncFlatExpandUI();
      if (!flatCatsExpanded) {
        var l1Scroll = $('l1Scroll');
        if (l1Scroll) {
          if (!state.categoryId || state.categoryId === 'all') {
            l1Scroll.scrollLeft = 0;
          } else {
            var activeTab = l1Scroll.querySelector('.l1-tab.is-active');
            if (activeTab) ensureTabVisible(l1Scroll, activeTab, 8);
          }
        }
      }
    }

    /* ----------------------------------------------------------------
     * 1. 主页面一级分类栏（左侧固定「全部」，医疗保留两列面板，养生支持原位两排展开）
     * ---------------------------------------------------------------- */
    function renderCategoryBar(catalog) {
      var btnAll = $('btnL1All');
      var l1Scroll = $('l1Scroll');
      if (!l1Scroll) return;

      var isAllActive = !state.categoryId || state.categoryId === 'all';
      if (btnAll) {
        btnAll.classList.toggle('is-active', isAllActive);
        btnAll.setAttribute('aria-selected', String(isAllActive));
      }

      var scrollableCats = (Array.isArray(catalog) ? catalog : []).filter(function (c) { return c.id !== 'all'; });
      var prevScrollLeft = l1Scroll.scrollLeft;
      l1Scroll.innerHTML = scrollableCats.map(function (cat) {
        var active = cat.id === state.categoryId;
        return (
          '<button class="l1-tab' + (active ? ' is-active' : '') + '" ' +
          'type="button" role="tab" aria-selected="' + active + '" ' +
          'data-cat-id="' + esc(cat.id) + '">' + esc(cat.name) + '</button>'
        );
      }).join('');
      l1Scroll.scrollLeft = prevScrollLeft;

      if (isAllActive) {
        l1Scroll.scrollLeft = 0;
      } else {
        var activeTab = l1Scroll.querySelector('.l1-tab.is-active');
        if (activeTab) ensureTabVisible(l1Scroll, activeTab, 8);
      }

      if (enableFlatExpand) {
        var expandedPanel = $('l1FlatExpanded');
        if (expandedPanel) {
          // 9 项（全部 + 8 个扁平业务分类）：第1排4项（右侧保留收起箭头），第2排5项占满安全边距内全部内容宽
          var row1Items = [{ id: 'all', name: '全部' }].concat(scrollableCats.slice(0, 3));
          var row2Items = scrollableCats.slice(3);
          var renderFlatBtn = function (item) {
            var active = item.id === 'all' ? isAllActive : (item.id === state.categoryId);
            return (
              '<button class="l1-flat-item' + (active ? ' is-active' : '') + '" ' +
              'type="button" role="tab" aria-selected="' + active + '" ' +
              'data-cat-id="' + esc(item.id) + '">' + esc(item.name) + '</button>'
            );
          };
          expandedPanel.innerHTML =
            '<div class="l1-flat-line is-row-1">' + row1Items.map(renderFlatBtn).join('') + '</div>' +
            '<div class="l1-flat-line is-row-2">' + row2Items.map(renderFlatBtn).join('') + '</div>';
        }
        syncFlatExpandUI();
      }

      if (enableCategoryPanel) {
        var btnAllCats = $('btnAllCats');
        var subDot = $('catSubDot');
        if (btnAllCats) btnAllCats.setAttribute('aria-expanded', String(catPanelOpen));
        if (subDot) subDot.hidden = !Boolean(state.directionId);
      }
    }

    /* ----------------------------------------------------------------
     * 2. 美团式两列「全部分类」面板（仅 enableCategoryPanel === true 启用）
     * ---------------------------------------------------------------- */
    function renderCategoryPanel(scrollActiveIntoView) {
      if (!enableCategoryPanel) return;
      var leftEl = $('catLeftList');
      var rightEl = $('catRightList');
      var rightPanel = $('catRightPanel');
      if (!leftEl || !rightEl || !rightPanel) return;

      var catalog = (currentResult && Array.isArray(currentResult.catalog) && currentResult.catalog.length)
        ? currentResult.catalog
        : adapter.getCatalogTree(domain);

      leftEl.innerHTML = catalog.map(function (cat) {
        var active = cat.id === catDraftL1Id;
        return (
          '<button class="cat-left-item' + (active ? ' is-active' : '') + '" ' +
          'type="button" role="tab" aria-selected="' + active + '" ' +
          'data-cat-l1-id="' + esc(cat.id) + '">' + esc(cat.name) + '</button>'
        );
      }).join('');

      var draftObj = catalog.find(function (c) { return c.id === catDraftL1Id; }) || catalog[0];
      var rightHtml = '';

      if (!draftObj || draftObj.id === 'all') {
        var isAllCommitted = state.categoryId === 'all' && !state.directionId;
        rightHtml =
          '<button class="cat-right-item is-all-option' + (isAllCommitted ? ' is-active' : '') + '" ' +
            'type="button" data-cat-target-l1-id="all" data-cat-dir-id="">' +
            '<span>全部疾病与服务方向</span>' +
            (isAllCommitted ? '<span class="cat-right-check">已选</span>' : '') +
          '</button>' +
          '<div class="cat-right-hint">点击左侧一级分类，可查看并选择对应的二级接诊方向。</div>';
      } else {
        var isL1AllActive = state.categoryId === draftObj.id && !state.directionId;
        var allLabel = '全部' + draftObj.name;
        var items = [
          '<button class="cat-right-item is-all-option' + (isL1AllActive ? ' is-active' : '') + '" ' +
            'type="button" data-cat-target-l1-id="' + esc(draftObj.id) + '" data-cat-dir-id="">' +
            '<span>' + esc(allLabel) + '</span>' +
            (isL1AllActive ? '<span class="cat-right-check">已选</span>' : '') +
          '</button>'
        ];

        var children = Array.isArray(draftObj.children) ? draftObj.children : [];
        children.forEach(function (dir) {
          var isSelected = state.categoryId === draftObj.id && state.directionId === dir.id;
          items.push(
            '<button class="cat-right-item' + (isSelected ? ' is-active' : '') + '" ' +
              'type="button" data-cat-target-l1-id="' + esc(draftObj.id) + '" data-cat-dir-id="' + esc(dir.id) + '">' +
              '<span>' + esc(dir.name) + '</span>' +
              (isSelected ? '<span class="cat-right-check">已选</span>' : '') +
            '</button>'
          );
        });

        if (!children.length) {
          items.push('<div class="cat-right-hint">该分类暂无细分方向，点击上方「' + esc(allLabel) + '」即可查看相关医生。</div>');
        }
        rightHtml = items.join('');
      }

      rightEl.innerHTML = rightHtml;

      if (scrollActiveIntoView) {
        var activeLeft = leftEl.querySelector('.cat-left-item.is-active');
        if (activeLeft) activeLeft.scrollIntoView({ block: 'nearest' });
        var activeRight = rightEl.querySelector('.cat-right-item.is-active');
        if (activeRight) activeRight.scrollIntoView({ block: 'nearest' });
        else rightPanel.scrollTop = 0;
      }
    }

    function openCategoryPanel() {
      if (!enableCategoryPanel) return;
      var overlay = $('catOverlay');
      if (!overlay) return;
      if ($('overlay') && !$('overlay').hidden) closeSheet();
      lastCatTrigger = document.activeElement;
      catDraftL1Id = state.categoryId || 'all';
      catPanelOpen = true;
      overlay.hidden = false;
      if ($('btnAllCats')) $('btnAllCats').setAttribute('aria-expanded', 'true');
      syncBodyScrollLock();
      renderCategoryPanel(true);
      if ($('btnCatClose')) $('btnCatClose').focus();
    }

    function closeCategoryPanel() {
      if (!enableCategoryPanel || !catPanelOpen) return;
      catPanelOpen = false;
      if ($('catOverlay')) $('catOverlay').hidden = true;
      if ($('btnAllCats')) $('btnAllCats').setAttribute('aria-expanded', 'false');
      syncBodyScrollLock();
      if (lastCatTrigger && typeof lastCatTrigger.focus === 'function') lastCatTrigger.focus();
    }

    /* ----------------------------------------------------------------
     * 3. 快捷筛选栏（今日可约、周末可约、距离优先、筛选）
     * ---------------------------------------------------------------- */
    function renderFilterBar() {
      var loc = adapter.getLocationState();
      var isToday = state.dateRange === 'today';
      var isWeekend = state.dateRange === 'weekend';
      var isDist = state.sortBy === 'distance' && loc.status === 'granted';

      $('btnTodayOnly').setAttribute('aria-pressed', String(isToday));
      $('btnTodayOnly').classList.toggle('is-active', isToday);

      $('btnWeekendOnly').setAttribute('aria-pressed', String(isWeekend));
      $('btnWeekendOnly').classList.toggle('is-active', isWeekend);

      $('btnDistanceSort').setAttribute('aria-pressed', String(isDist));
      $('btnDistanceSort').classList.toggle('is-active', isDist);

      var hasSheetExtra = state.district !== '全部区域' ||
        state.dateRange === 'tomorrow' ||
        state.dateRange === '3days' ||
        (isWellness && state.sortBy === 'price_asc');
      $('btnMoreFilter').classList.toggle('is-active', hasSheetExtra);
      $('moreFilterDot').hidden = !hasSheetExtra;
    }

    /* ----------------------------------------------------------------
     * 4. 共用已选条件条（展示中文名，支持逐项删除与全部清除）
     * ---------------------------------------------------------------- */
    function renderActiveConditionsBar() {
      var bar = $('activeFiltersBar');
      var list = $('activeFilterChips');
      if (!bar || !list) return;

      var chips = [];
      if (state.categoryId && state.categoryId !== 'all') {
        chips.push({
          key: 'category',
          label: '分类：' + adapter.getCatalogDisplayName(state.categoryId, domain)
        });
      }
      if (enableCategoryPanel && state.directionId) {
        chips.push({
          key: 'direction',
          label: '方向：' + adapter.getCatalogDisplayName(state.directionId, domain)
        });
      }
      if (state.keyword) {
        chips.push({
          key: 'keyword',
          label: '关键词：' + state.keyword
        });
      }
      if (state.dateRange !== 'all') {
        chips.push({
          key: 'dateRange',
          label: DATE_RANGE_LABELS[state.dateRange] || state.dateRange
        });
      }
      if (state.district !== '全部区域') {
        chips.push({
          key: 'district',
          label: state.district
        });
      }
      if (state.sortBy === 'distance' && adapter.getLocationState().status === 'granted') {
        chips.push({ key: 'sortBy', label: '距离优先' });
      } else if (isWellness && state.sortBy === 'price_asc') {
        chips.push({ key: 'sortBy', label: '参考价优先' });
      }

      if (!chips.length) {
        bar.hidden = true;
        list.innerHTML = '';
        return;
      }

      bar.hidden = false;
      list.innerHTML = chips.map(function (c) {
        return (
          '<button class="cond-chip" type="button" data-remove-cond="' + esc(c.key) + '" aria-label="移除' + esc(c.label) + '">' +
            '<span>' + esc(c.label) + '</span>' +
            '<svg aria-hidden="true"><use href="#ic-close"/></svg>' +
          '</button>'
        );
      }).join('');
    }

    /* ----------------------------------------------------------------
     * 5. 结果列表、加载态、显式报错态与诚实空状态
     * ---------------------------------------------------------------- */
    function renderErrorState(title, message) {
      listEl.innerHTML =
        '<div class="empty-state is-error" role="alert">' +
          '<div class="empty-ico"><svg aria-hidden="true"><use href="#ic-close"/></svg></div>' +
          '<h3>' + esc(title) + '</h3>' +
          '<p>' + esc(message) + '</p>' +
          '<div class="empty-actions">' +
            '<button class="empty-btn is-primary" type="button" data-empty-act="retryLoad">重新加载</button>' +
          '</div>' +
        '</div>';
    }

    function renderLoadingState() {
      listEl.innerHTML =
        '<div class="empty-state is-loading" aria-busy="true">' +
          '<p>正在加载最新服务信息…</p>' +
        '</div>';
    }

    function renderResultList(items) {
      if (!items.length) {
        var hasTime = state.dateRange !== 'all';
        var hasArea = state.district !== '全部区域';
        var hasKw = Boolean(state.keyword);
        var hasCat = state.categoryId !== 'all' || (enableCategoryPanel && Boolean(state.directionId));
        var entityLabel = isWellness ? '服务项目' : '医生';

        var reason = '更多机构正在陆续入驻，您可切换分类、调整预约时间或扩大区域范围。';
        if (hasKw) {
          reason = '当前关键词「' + esc(state.keyword) + '」下暂无符合条件的' + entityLabel + '，可清空搜索词或调整筛选条件。';
        } else if (hasTime && !hasArea) {
          reason = '当前预约时间范围内暂无可约' + entityLabel + '，可调整预约时间或查看全部' + entityLabel + '。';
        } else if (hasArea) {
          reason = '当前行政区暂无符合条件的' + entityLabel + '，可扩大区域范围或查看全部' + entityLabel + '。';
        }

        var actions = [];
        if (hasKw) {
          actions.push('<button class="empty-btn is-primary" type="button" data-empty-act="clearKeyword">清空搜索词</button>');
        }
        if (hasTime) {
          actions.push('<button class="empty-btn' + (actions.length ? '' : ' is-primary') + '" type="button" data-empty-act="clearTime">调整预约时间</button>');
        }
        if (hasArea) {
          actions.push('<button class="empty-btn" type="button" data-empty-act="clearArea">扩大区域范围</button>');
        }
        if (hasCat || !actions.length) {
          actions.push('<button class="empty-btn' + (actions.length ? '' : ' is-primary') + '" type="button" data-empty-act="viewAll">查看全部' + entityLabel + '</button>');
        }

        listEl.innerHTML =
          '<div class="empty-state">' +
            '<div class="empty-ico"><svg aria-hidden="true"><use href="#ic-search"/></svg></div>' +
            '<h3>暂无符合条件的' + entityLabel + '</h3>' +
            '<p>' + reason + '</p>' +
            '<div class="empty-actions">' + actions.join('') + '</div>' +
          '</div>';
        return;
      }

      var cardClass = isWellness ? 'well-card' : 'doc-card';
      var keyAttr = isWellness ? 'data-project-id' : 'data-record-key';
      var helpers = buildHelpers();

      listEl.innerHTML = items.map(function (item) {
        var key = config.getItemKey(item);
        return '<article class="' + cardClass + '" ' + keyAttr + '="' + esc(key) + '">' + config.renderItemCard(item, helpers) + '</article>';
      }).join('');
    }

    function applyQueryResult(res, reqSeq) {
      if (reqSeq !== activeRequestSeq) return;
      currentResult = res;

      if (!res || res.ok === false) {
        var isCatalogErr = res && res.error && String(res.error).indexOf('CATALOG') === 0;
        renderCategoryBar((res && res.catalog) || []);
        renderFilterBar();
        renderActiveConditionsBar();
        renderErrorState(
          isCatalogErr ? '目录配置加载失败' : '服务数据加载失败',
          (res && res.message) || '请检查网络或刷新页面重试。'
        );
        $('btnResetDemoSlots').hidden = true;
        return;
      }

      renderCategoryBar(res.catalog);
      renderFilterBar();
      renderActiveConditionsBar();
      renderResultList(res.items || []);
      $('btnResetDemoSlots').hidden = !state.hasBookedInSession;
    }

    function renderAll() {
      $('cityLabel').textContent = state.city;
      $('searchInput').value = state.keyword;
      $('btnSearchClear').hidden = !state.keyword;

      var loc = adapter.getLocationState();
      if (state.sortBy === 'distance' && loc.status !== 'granted') {
        state.sortBy = 'soonest';
      }

      var normalized = adapter.normalizeQueryParams(domain, getQueryPayload());
      state.categoryId = normalized.categoryId;
      state.directionId = enableCategoryPanel ? normalized.directionId : '';
      state.dateRange = normalized.dateRange;
      state.sortBy = normalized.sortBy;
      state.district = normalized.district;
      state.keyword = normalized.keyword;

      var reqSeq = ++activeRequestSeq;
      var out = adapter.queryServices(getQueryPayload());

      if (out && typeof out.then === 'function') {
        renderFilterBar();
        renderActiveConditionsBar();
        renderLoadingState();
        out.then(function (resolved) {
          applyQueryResult(resolved, reqSeq);
        }).catch(function (err) {
          applyQueryResult({
            ok: false,
            error: 'API_REQUEST_FAILED',
            message: (err && err.message) || '服务数据加载失败，请稍后重试。',
            catalog: adapter.getCatalogTree(domain)
          }, reqSeq);
        });
        return;
      }

      applyQueryResult(out, reqSeq);
    }

    /**
     * 预约返回单卡局部刷新（V2.1 P0）：
     * - 严格保持当前筛选条件、原执业点与原 dateRange
     * - 最后号源约满时展示「当前筛选时段已约满」，绝不跨日或跨执业点冒充有号
     * - 下线/失效/审核撤销时立即移除卡片
     */
    function refreshSingleCard(itemKey, originalSiteId) {
      var refreshOut = config.refreshSingleItem(itemKey, originalSiteId, getQueryPayload());
      var attr = isWellness ? 'data-project-id' : 'data-record-key';
      var cardEl = listEl.querySelector('[' + attr + '="' + CSS.escape(itemKey) + '"]');

      if (!refreshOut || refreshOut.status === 'removed' || !refreshOut.item) {
        if (cardEl) cardEl.remove();
        if (currentResult && Array.isArray(currentResult.items)) {
          currentResult.items = currentResult.items.filter(function (it) {
            return config.getItemKey(it) !== itemKey;
          });
          if (isWellness) currentResult.projects = currentResult.items;
          else currentResult.doctors = currentResult.items;
          if (!currentResult.items.length) renderResultList([]);
        }
        $('btnResetDemoSlots').hidden = !state.hasBookedInSession;
        return;
      }

      var updated = refreshOut.item;
      if (cardEl) {
        cardEl.innerHTML = config.renderItemCard(updated, buildHelpers());
        cardEl.classList.toggle('is-filtered-full', Boolean(updated.isFilteredRangeFull));
      }
      if (currentResult && Array.isArray(currentResult.items)) {
        currentResult.items = currentResult.items.map(function (it) {
          return config.getItemKey(it) === itemKey ? updated : it;
        });
        if (isWellness) currentResult.projects = currentResult.items;
        else currentResult.doctors = currentResult.items;
      }
      $('btnResetDemoSlots').hidden = !state.hasBookedInSession;
    }

    /* ----------------------------------------------------------------
     * 6. 底部弹层（筛选草稿隔离、城市切换、定位授权与预约确认）
     * ---------------------------------------------------------------- */
    function openSheet(title, html) {
      if (enableCategoryPanel && catPanelOpen) closeCategoryPanel();
      if ($('overlay').hidden) lastSheetTrigger = document.activeElement;
      $('sheetTitle').textContent = title;
      $('sheetBody').innerHTML = html;
      $('overlay').hidden = false;
      syncBodyScrollLock();
      $('btnSheetClose').focus();
    }

    function closeSheet() {
      $('overlay').hidden = true;
      syncBodyScrollLock();
      if (lastSheetTrigger && typeof lastSheetTrigger.focus === 'function') lastSheetTrigger.focus();
    }

    function openLocationAuthSheet() {
      var targetDesc = isWellness ? '养生服务门店' : '医疗机构';
      var fallbackDesc = isWellness ? '查找项目' : '查找医生';
      var loc = adapter.getLocationState();
      var retryHint = loc.status === 'denied'
        ? '<p class="sheet-subnote" style="margin-top:8px;margin-bottom:0">提示：此前已暂不授权定位；在正式微信小程序中，若系统定位权限被永久拒绝，将引导前往系统设置页手动开启。</p>'
        : '';

      openSheet(
        '位置信息授权说明',
        '<div class="loc-prompt-card">' +
          '<strong>「百医可依」申请获取您的当前位置</strong>' +
          '仅用于计算您与' + targetDesc + '的实际距离并按附近排序（当前原型演示环境使用演示坐标，正式环境严格调用系统真实定位）。拒绝授权后，仍可按当前城市、行政区与近期可约时间' + fallbackDesc + '。' +
        '</div>' +
        retryHint +
        '<div class="sheet-actions">' +
          '<button class="btn-outline" type="button" data-loc-decision="deny">暂不授权</button>' +
          '<button class="btn-primary" type="button" data-loc-decision="allow">允许定位</button>' +
        '</div>'
      );
    }

    function openMoreFilterSheet() {
      // 从正式 state 复制草稿（绝不恢复未提交草稿）
      var loc = adapter.getLocationState();
      draft.dateRange = state.dateRange;
      draft.district = state.district;
      draft.sortBy = (state.sortBy === 'distance' && loc.status !== 'granted') ? 'soonest' : state.sortBy;

      var dateOpts = [
        { k: 'all', label: '不限时间' },
        { k: 'today', label: '今日可约' },
        { k: 'tomorrow', label: '明日可约' },
        { k: '3days', label: '近3日可约' },
        { k: 'weekend', label: '周末可约' }
      ];

      var dateHtml = dateOpts.map(function (o) {
        return '<button class="opt-btn' + (draft.dateRange === o.k ? ' is-active' : '') + '" type="button" data-draft-date="' + o.k + '">' + o.label + '</button>';
      }).join('');

      var distHtml = adapter.getCityDistricts(state.city).map(function (d) {
        return '<button class="opt-btn' + (draft.district === d ? ' is-active' : '') + '" type="button" data-draft-district="' + esc(d) + '">' + esc(d) + '</button>';
      }).join('');

      // 排序展示与真实 state.sortBy 保持 100% 一致：距离优先时绝不错误高亮「近期可约优先」
      var sortGroupHtml = '';
      if (isWellness) {
        sortGroupHtml =
          '<div class="filter-group">' +
            '<div class="filter-group-title">排序方式</div>' +
            '<div class="option-grid">' +
              '<button class="opt-btn' + (draft.sortBy === 'soonest' ? ' is-active' : '') + '" type="button" data-draft-sort="soonest">近期可约优先</button>' +
              '<button class="opt-btn' + (draft.sortBy === 'distance' ? ' is-active' : '') + '" type="button" data-draft-sort="distance">距离优先</button>' +
              '<button class="opt-btn' + (draft.sortBy === 'price_asc' ? ' is-active' : '') + '" type="button" data-draft-sort="price_asc">参考价优先</button>' +
            '</div>' +
          '</div>';
      }

      openSheet(
        '筛选',
        '<div class="filter-group"><div class="filter-group-title">预约时间范围</div><div class="option-grid">' + dateHtml + '</div></div>' +
        '<div class="filter-group"><div class="filter-group-title">' + esc(state.city) + ' · 行政区</div><div class="option-grid">' + distHtml + '</div></div>' +
        sortGroupHtml +
        '<div class="sheet-actions">' +
          '<button class="btn-outline" type="button" data-filter-act="reset">重置条件</button>' +
          '<button class="btn-primary" type="button" data-filter-act="apply">查看结果</button>' +
        '</div>'
      );
    }

    function openCitySheet() {
      var html = '<p class="sheet-subnote">无需定位授权即可手动切换城市。</p><div class="option-grid">' +
        adapter.CITIES.map(function (c) {
          return '<button class="opt-btn' + (c === state.city ? ' is-active' : '') + '" type="button" data-pick-city="' + esc(c) + '">' + esc(c) + '</button>';
        }).join('') + '</div>';
      openSheet('选择城市', html);
    }

    /* ----------------------------------------------------------------
     * 7. 详情子视图保活与单卡局部刷新
     * ---------------------------------------------------------------- */
    var detailCtx = {
      esc: esc,
      state: state,
      adapter: adapter,
      siteNameIncludesDistrict: siteNameIncludesDistrict,
      formatSiteExtraMeta: formatSiteExtraMeta,
      formatSiteAddress: formatSiteAddress,
      openSheet: openSheet,
      closeSheet: closeSheet,
      showToast: showToast,
      markDirty: function () {
        state.hasBookedInSession = true;
        detailDirty = true;
      },
      getQueryPayload: getQueryPayload,
      getActiveDetailKey: function () { return activeDetailKey; },
      setDetailHtml: function (html) { $('detailContent').innerHTML = html; }
    };

    function openDetail(itemKey, focusSchedule, targetSiteId) {
      var item = currentResult && (currentResult.items || []).find(function (it) {
        return config.getItemKey(it) === itemKey;
      });
      if (!item) return;

      state.savedScrollY = global.scrollY || 0;
      activeDetailKey = itemKey;
      activeDetailOriginalSiteId = targetSiteId || (item.primarySite ? item.primarySite.siteId : null);
      detailDirty = false;

      config.onOpenDetail(item, focusSchedule, detailCtx, targetSiteId || null);
      $('detailView').hidden = false;
      syncBodyScrollLock();

      if (focusSchedule) {
        setTimeout(function () {
          var el = $('detailScheduleCard');
          if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 40);
      } else {
        $('detailContent').scrollTop = 0;
      }
    }

    function closeDetail() {
      var dirtyKey = detailDirty ? activeDetailKey : null;
      var dirtySiteId = detailDirty ? activeDetailOriginalSiteId : null;
      $('detailView').hidden = true;
      syncBodyScrollLock();
      global.scrollTo(0, state.savedScrollY);

      if (dirtyKey) {
        refreshSingleCard(dirtyKey, dirtySiteId);
        showToast(isWellness ? '已刷新该项目最新可约时段' : '已刷新该医师最新号源状态');
      }

      activeDetailKey = null;
      activeDetailOriginalSiteId = null;
      detailDirty = false;
    }

    /* ----------------------------------------------------------------
     * 8. 统一事件绑定
     * ---------------------------------------------------------------- */
    $('btnBackHome').addEventListener('click', function () {
      global.location.href = '../../index.html';
    });
    $('btnCity').addEventListener('click', openCitySheet);
    $('btnMoreFilter').addEventListener('click', openMoreFilterSheet);

    $('btnTodayOnly').addEventListener('click', function () {
      state.dateRange = state.dateRange === 'today' ? 'all' : 'today';
      renderAll();
    });

    $('btnWeekendOnly').addEventListener('click', function () {
      state.dateRange = state.dateRange === 'weekend' ? 'all' : 'weekend';
      renderAll();
    });

    // V2.1：拒绝定位后再次点击「距离优先」，直接打开位置授权说明
    $('btnDistanceSort').addEventListener('click', function () {
      var loc = adapter.getLocationState();
      if (state.sortBy === 'distance' && loc.status === 'granted') {
        state.sortBy = 'soonest';
        renderAll();
        return;
      }
      if (loc.status === 'granted') {
        state.sortBy = 'distance';
        renderAll();
      } else {
        openLocationAuthSheet();
      }
    });

    // 固定「全部」按钮
    if ($('btnL1All')) {
      $('btnL1All').addEventListener('click', function () {
        state.categoryId = 'all';
        state.directionId = '';
        if (enableFlatExpand && flatCatsExpanded) setFlatCatsExpanded(false);
        renderAll();
        scrollToListStart();
      });
    }

    // 其余一级分类横向栏
    $('l1Scroll').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-cat-id]');
      if (!btn) return;
      state.categoryId = btn.dataset.catId || 'all';
      state.directionId = '';
      renderAll();
      scrollToListStart();
    });

    // 养生单层扁平分类：原位两排展开与自动收起
    if (enableFlatExpand) {
      var flatToggleBtn = $('btnFlatToggle') || $('btnFlatCatToggle');
      if (flatToggleBtn) {
        flatToggleBtn.addEventListener('click', function () {
          setFlatCatsExpanded(!flatCatsExpanded);
        });
      }
      if ($('l1FlatExpanded')) {
        $('l1FlatExpanded').addEventListener('click', function (e) {
          var btn = e.target.closest('[data-cat-id]');
          if (!btn) return;
          state.categoryId = btn.dataset.catId || 'all';
          state.directionId = '';
          flatCatsExpanded = false;
          syncFlatExpandUI();
          renderAll();
          scrollToListStart();
        });
      }
    }

    // 仅在 enableCategoryPanel === true 时绑定两列分类面板 DOM（养生页绝不依赖这些节点）
    if (enableCategoryPanel) {
      if ($('btnAllCats')) {
        $('btnAllCats').addEventListener('click', function () {
          if (catPanelOpen) closeCategoryPanel();
          else openCategoryPanel();
        });
      }
      if ($('catLeftList')) {
        $('catLeftList').addEventListener('click', function (e) {
          var btn = e.target.closest('[data-cat-l1-id]');
          if (!btn) return;
          var l1Id = btn.dataset.catL1Id || 'all';
          if (l1Id === 'all') {
            state.categoryId = 'all';
            state.directionId = '';
            closeCategoryPanel();
            renderAll();
            scrollToListStart();
            return;
          }
          catDraftL1Id = l1Id;
          renderCategoryPanel(false);
          if ($('catRightPanel')) $('catRightPanel').scrollTop = 0;
        });
      }
      if ($('catRightList')) {
        $('catRightList').addEventListener('click', function (e) {
          var btn = e.target.closest('[data-cat-target-l1-id]');
          if (!btn) return;
          var targetL1Id = btn.dataset.catTargetL1Id || 'all';
          var targetDirId = btn.dataset.catDirId || '';
          if (targetL1Id === 'all') {
            state.categoryId = 'all';
            state.directionId = '';
          } else {
            state.categoryId = targetL1Id;
            state.directionId = targetDirId;
          }
          closeCategoryPanel();
          renderAll();
          scrollToListStart();
        });
      }
      if ($('btnCatClose')) $('btnCatClose').addEventListener('click', closeCategoryPanel);
      if ($('catOverlay')) {
        $('catOverlay').addEventListener('click', function (e) {
          if (e.target === $('catOverlay')) closeCategoryPanel();
        });
      }
    }

    // 已选条件条：逐项删除 + 全部清除
    if ($('activeFilterChips')) {
      $('activeFilterChips').addEventListener('click', function (e) {
        var btn = e.target.closest('[data-remove-cond]');
        if (!btn) return;
        var key = btn.dataset.removeCond;
        if (key === 'category') {
          state.categoryId = 'all';
          state.directionId = '';
        } else if (key === 'direction') {
          state.directionId = '';
        } else if (key === 'keyword') {
          state.keyword = '';
        } else if (key === 'dateRange') {
          state.dateRange = 'all';
        } else if (key === 'district') {
          state.district = '全部区域';
        } else if (key === 'sortBy') {
          state.sortBy = 'soonest';
        }
        renderAll();
      });
    }

    if ($('btnClearAllFilters')) {
      $('btnClearAllFilters').addEventListener('click', function () {
        state.categoryId = 'all';
        state.directionId = '';
        state.keyword = '';
        state.district = '全部区域';
        state.dateRange = 'all';
        state.sortBy = 'soonest';
        renderAll();
        scrollToListStart();
      });
    }

    // V2.1 全局搜索：提交新非空关键词清除旧分类/方向/区域/时间，保留城市与有效排序
    $('searchInput').addEventListener('input', function () {
      $('btnSearchClear').hidden = !$('searchInput').value;
    });

    $('btnSearchClear').addEventListener('click', function () {
      $('searchInput').value = '';
      $('btnSearchClear').hidden = true;
      state.keyword = '';
      renderAll();
      $('searchInput').focus();
    });

    $('searchForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var nextKeyword = String($('searchInput').value || '').trim();
      if (nextKeyword) {
        state.categoryId = 'all';
        state.directionId = '';
        state.district = '全部区域';
        state.dateRange = 'all';
        state.keyword = nextKeyword;
      } else {
        state.keyword = '';
      }
      renderAll();
      scrollToListStart();
    });

    $('btnResetDemoSlots').addEventListener('click', function () {
      adapter.clearSlotOverrides();
      state.hasBookedInSession = false;
      renderAll();
      showToast(isWellness ? '已恢复演示时段' : '已恢复演示号源');
    });

    listEl.addEventListener('click', function (e) {
      var sched = e.target.closest('[data-open-schedule]');
      if (sched) {
        e.stopPropagation();
        openDetail(sched.dataset.openSchedule, true, sched.dataset.siteId || null);
        return;
      }
      var hit = e.target.closest('[data-open-detail]');
      if (hit) {
        openDetail(hit.dataset.openDetail, false, hit.dataset.siteId || null);
        return;
      }
      var emptyAct = e.target.closest('[data-empty-act]');
      if (emptyAct) {
        var act = emptyAct.dataset.emptyAct;
        if (act === 'retryLoad') {
          renderAll();
          return;
        }
        if (act === 'clearKeyword') {
          state.keyword = '';
        } else if (act === 'clearTime') {
          state.dateRange = 'all';
        } else if (act === 'clearArea') {
          state.district = '全部区域';
        } else if (act === 'viewAll') {
          state.categoryId = 'all';
          state.directionId = '';
          state.keyword = '';
          state.dateRange = 'all';
          state.district = '全部区域';
        }
        renderAll();
      }
    });

    $('btnDetailBack').addEventListener('click', closeDetail);

    $('detailContent').addEventListener('click', function (e) {
      var siteBtn = e.target.closest('[data-switch-site]');
      if (siteBtn && typeof config.onSwitchDetailSite === 'function') {
        config.onSwitchDetailSite(siteBtn.dataset.switchSite, detailCtx);
        return;
      }
      var bookBtn = e.target.closest('[data-book-slot]');
      if (bookBtn && !bookBtn.disabled && typeof config.onBookSlot === 'function') {
        config.onBookSlot(bookBtn.dataset.bookSlot, Number(bookBtn.dataset.slotRem), bookBtn.dataset.slotLabel, detailCtx);
      }
    });

    $('sheetBody').addEventListener('click', function (e) {
      var locDec = e.target.closest('[data-loc-decision]');
      if (locDec) {
        if (locDec.dataset.locDecision === 'allow') {
          adapter.grantMockLocation(state.city);
          state.sortBy = 'distance';
          closeSheet();
          renderAll();
          showToast('已授权定位（演示坐标），按距离排序');
        } else {
          adapter.denyLocation();
          if (state.sortBy === 'distance') state.sortBy = 'soonest';
          closeSheet();
          renderAll();
          showToast('未开启定位，已保持近期可约排序');
        }
        return;
      }

      var draftDate = e.target.closest('[data-draft-date]');
      if (draftDate) {
        draft.dateRange = draftDate.dataset.draftDate;
        $('sheetBody').querySelectorAll('[data-draft-date]').forEach(function (b) {
          b.classList.toggle('is-active', b.dataset.draftDate === draft.dateRange);
        });
        return;
      }

      var draftDist = e.target.closest('[data-draft-district]');
      if (draftDist) {
        draft.district = draftDist.dataset.draftDistrict;
        $('sheetBody').querySelectorAll('[data-draft-district]').forEach(function (b) {
          b.classList.toggle('is-active', b.dataset.draftDistrict === draft.district);
        });
        return;
      }

      var draftSort = e.target.closest('[data-draft-sort]');
      if (draftSort) {
        draft.sortBy = draftSort.dataset.draftSort;
        $('sheetBody').querySelectorAll('[data-draft-sort]').forEach(function (b) {
          b.classList.toggle('is-active', b.dataset.draftSort === draft.sortBy);
        });
        return;
      }

      var fAct = e.target.closest('[data-filter-act]');
      if (fAct) {
        // V2.1 严格草稿隔离：重置条件仅更新 draft 与弹层内高亮，绝不改正式 state，绝不调用 renderAll
        if (fAct.dataset.filterAct === 'reset') {
          draft.dateRange = 'all';
          draft.district = '全部区域';
          draft.sortBy = 'soonest';
          $('sheetBody').querySelectorAll('[data-draft-date]').forEach(function (b) {
            b.classList.toggle('is-active', b.dataset.draftDate === 'all');
          });
          $('sheetBody').querySelectorAll('[data-draft-district]').forEach(function (b) {
            b.classList.toggle('is-active', b.dataset.draftDistrict === '全部区域');
          });
          $('sheetBody').querySelectorAll('[data-draft-sort]').forEach(function (b) {
            b.classList.toggle('is-active', b.dataset.draftSort === 'soonest');
          });
          return;
        }

        // 点击「查看结果」一次性提交草稿
        state.district = draft.district;
        state.dateRange = draft.dateRange;
        if (isWellness) {
          if (draft.sortBy === 'distance' && adapter.getLocationState().status !== 'granted') {
            closeSheet();
            renderAll();
            openLocationAuthSheet();
            return;
          }
          state.sortBy = draft.sortBy;
        }
        closeSheet();
        renderAll();
        return;
      }

      var cityBtn = e.target.closest('[data-pick-city]');
      if (cityBtn) {
        state.city = adapter.setSelectedCity(cityBtn.dataset.pickCity);
        state.district = '全部区域';
        if (adapter.getLocationState().status === 'granted') adapter.grantMockLocation(state.city);
        closeSheet();
        renderAll();
        return;
      }

      var confirmBtn = e.target.closest('[data-confirm-book]');
      if (confirmBtn && typeof config.onConfirmBooking === 'function') {
        config.onConfirmBooking(confirmBtn.dataset.confirmBook, Number(confirmBtn.dataset.confirmRem), detailCtx);
      }
    });

    $('btnSheetClose').addEventListener('click', closeSheet);
    $('overlay').addEventListener('click', function (e) { if (e.target === $('overlay')) closeSheet(); });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (!$('overlay').hidden) closeSheet();
        else if (enableCategoryPanel && catPanelOpen) closeCategoryPanel();
        else if (enableFlatExpand && flatCatsExpanded) setFlatCatsExpanded(false);
        else if (!$('detailView').hidden) closeDetail();
      }
    });

    renderAll();

    return {
      getState: function () { return Object.assign({}, state); },
      getCurrentResult: function () { return currentResult; },
      renderAll: renderAll
    };
  }

  global.BYKYSearchController = {
    createServiceSearchPage: createServiceSearchPage
  };
})(window);

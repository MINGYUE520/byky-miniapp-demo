/**
 * 百医可依小程序 V2.3 · 统一服务检索轻量化数据适配层
 * ------------------------------------------------------------------
 * V2.3 升级要点（在 V2.1 零回归基础上）：
 * 1. 医疗目录升级为 15 个活跃一级 + 67 个活跃二级（补齐针灸与外治、健康管理、医疗康复），公开方向上限仍为 6 项，卡片展示按命中优先级动态排序。
 * 2. 养生目录继续保持 8 个单层活跃一级分类（0 活跃二级），保留 45 条停用历史 ID 与多级迁移链，严格医疗与非医疗域隔离。
 * 3. 医生维度新增可选核验医龄字段（experienceYears / experienceVerified），严禁接收营销性 experienceLabel 或自动推断。
 * 4. 执业点维度新增可选核验诊查费字段（onlinePaymentEnabled / consultationFeeYuan / feeVerified），支持单价、免诊查费及多排班差异化收费，仅数据透传与展示。
 * 5. 预约返回局部刷新严格保持原执业点、原 dateRange 及对应医龄/诊查费字段；正式 API 钩子内置防御清洗，请求失败显式报错，严禁静默回退到 Mock。
 */
(function (global) {
  'use strict';

  var CITY_STORAGE_KEY = 'byky_selected_city_v1';
  var LOC_STORAGE_KEY = 'byky_location_state_v1';
  var SLOT_OVERRIDE_KEY = 'byky_mock_slot_overrides_v2';

  var MAX_PUBLIC_DIRECTIONS_PER_SITE = 6;

  var REGULATED_WELLNESS_CATEGORIES = [
    'wellness_moxibustion',
    'wellness_tuina',
    'wellness_guasha_cupping'
  ];

  // 按实际服务内容识别受控非医疗技术，禁止通过归入「其他项目」绕过审核
  var REGULATED_TECHNIQUE_CONTENT_RE = /(推拿|按摩|开背|循经|经络推抚|艾灸|温灸|悬灸|温和灸|刮痧|拔罐|走罐|闪罐)/;

  var PROHIBITED_WELLNESS_TECHNIQUES = [
    '针刺', '针灸', '毫针', '放血', '刺络', '瘢痕灸', '发泡灸', '化脓灸',
    '牵引', '颈椎牵引', '腰椎牵引', '扳法', '斜扳', '整骨复位', '正骨复位',
    '中医微创', '小针刀', '埋线', '穴位注射', '火针', '电针', '梅花针', '挑治'
  ];

  var PROHIBITED_MEDICAL_CLAIMS = [
    '诊断', '确诊', '治疗', '根治', '治愈', '疗效', '处方', '开药',
    '辨证施治', '临床治愈', '专治', '包治', '药到病除', '降血压', '降血糖', '消炎杀菌', '抗癌'
  ];

  /* ================================================================
   * 一、加载 V2.1 统一目录配置、旧 ID 迁移对照与同义词表（含失败显式诊断）
   * ================================================================ */
  function loadCatalogBundle() {
    if (global.BYKYCatalogV2Data && global.BYKYCatalogV2Data.catalog) {
      return { ok: true, data: global.BYKYCatalogV2Data };
    }
    if (typeof require === 'function') {
      try {
        var cat = require('../data/unified-catalog-v2.json');
        var mig = require('../data/legacy-id-migration-v2.json');
        var syn = require('../data/search-synonyms-v2.json');
        return { ok: true, data: { version: cat.version, catalog: cat, migration: mig, synonyms: syn } };
      } catch (e) {
        return { ok: false, error: 'CATALOG_REQUIRE_FAILED', detail: String(e && e.message || e) };
      }
    }
    return { ok: false, error: 'CATALOG_BUNDLE_MISSING', detail: '未加载 BYKYCatalogV2Data 目录数据脚本' };
  }

  var bundleState = loadCatalogBundle();
  var bundle = bundleState.ok ? bundleState.data : {
    version: '0.0.0',
    catalog: { version: '0.0.0', items: [] },
    migration: { categoryMigrations: [], directionMigrations: [] },
    synonyms: { domains: { medical: {}, wellnessCategoryBroad: {} } }
  };

  var UNIFIED_CATALOG_ITEMS = (bundle.catalog && Array.isArray(bundle.catalog.items))
    ? bundle.catalog.items.slice()
    : [];
  var LEGACY_MIGRATION = bundle.migration || { categoryMigrations: [], directionMigrations: [] };
  var SEARCH_SYNONYMS = bundle.synonyms || { domains: { medical: {}, wellnessCategoryBroad: {} } };

  var CATALOG_BY_ID = Object.create(null);
  UNIFIED_CATALOG_ITEMS.forEach(function (item) {
    CATALOG_BY_ID[item.id] = item;
  });

  // 机构目录外候选方向队列（默认 pending_review，审核通过前绝不进入生产搜索）
  var candidateDirectionsQueue = [];

  function getCatalogStatus(domain) {
    if (!bundleState.ok || !UNIFIED_CATALOG_ITEMS.length) {
      return {
        ok: false,
        error: bundleState.error || 'CATALOG_EMPTY',
        message: '目录配置加载失败，请刷新页面重试。'
      };
    }
    if (domain) {
      var d = domain === 'wellness' ? 'wellness' : 'medical';
      var hasActiveL1 = UNIFIED_CATALOG_ITEMS.some(function (i) {
        return i.domain === d && i.parent_id === null && i.status === 'active';
      });
      if (!hasActiveL1) {
        return {
          ok: false,
          error: 'CATALOG_DOMAIN_EMPTY',
          message: '当前业务目录未就绪，请刷新页面重试。'
        };
      }
    }
    return {
      ok: true,
      version: bundle.catalog ? bundle.catalog.version : '2.3.0',
      totalRecords: UNIFIED_CATALOG_ITEMS.length
    };
  }

  /* ================================================================
   * 二、城市、行政区与定位状态（默认未授权，不强制弹窗、不伪造距离）
   * ================================================================ */
  var CITIES = ['成都', '绵阳', '重庆', '昆明', '拉萨', '呼和浩特'];

  var CITY_DISTRICTS = {
    '成都': ['全部区域', '武侯区', '青羊区', '金牛区', '锦江区', '高新区'],
    '绵阳': ['全部区域', '涪城区', '游仙区'],
    '重庆': ['全部区域', '渝中区', '江北区', '南岸区'],
    '昆明': ['全部区域', '五华区', '盘龙区'],
    '拉萨': ['全部区域', '城关区'],
    '呼和浩特': ['全部区域', '新城区', '回民区']
  };

  // 仅用于明确标注的演示原型模式；正式小程序生产环境严禁展示模拟距离
  var DEMO_USER_COORDS = {
    '成都': { lat: 30.6586, lng: 104.0648 },
    '绵阳': { lat: 31.4675, lng: 104.7417 },
    '重庆': { lat: 29.5630, lng: 106.5516 },
    '昆明': { lat: 25.0406, lng: 102.7123 },
    '拉萨': { lat: 29.6525, lng: 91.1721 },
    '呼和浩特': { lat: 40.8415, lng: 111.7519 }
  };

  var memStorage = Object.create(null);

  function sGet(k) {
    try {
      if (global.sessionStorage) return global.sessionStorage.getItem(k);
    } catch (e) {}
    return Object.prototype.hasOwnProperty.call(memStorage, k) ? memStorage[k] : null;
  }

  function sSet(k, v) {
    memStorage[k] = String(v);
    try {
      if (global.sessionStorage) global.sessionStorage.setItem(k, String(v));
    } catch (e) {}
  }

  function queryParam(name) {
    try {
      if (global.location && typeof global.location.search === 'string') {
        return new URLSearchParams(global.location.search).get(name);
      }
    } catch (e) {}
    return null;
  }

  function getSelectedCity() {
    var fromUrl = queryParam('city');
    if (fromUrl && CITIES.indexOf(fromUrl) !== -1) {
      sSet(CITY_STORAGE_KEY, fromUrl);
      return fromUrl;
    }
    var saved = sGet(CITY_STORAGE_KEY);
    if (saved && CITIES.indexOf(saved) !== -1) return saved;
    return '成都';
  }

  function setSelectedCity(city) {
    var next = CITIES.indexOf(city) !== -1 ? city : '成都';
    sSet(CITY_STORAGE_KEY, next);
    return next;
  }

  function getCityDistricts(city) {
    return (CITY_DISTRICTS[city] || ['全部区域']).slice();
  }

  function getLocationState() {
    var raw = sGet(LOC_STORAGE_KEY);
    if (raw) {
      try {
        var parsed = JSON.parse(raw);
        if (parsed && (parsed.status === 'idle' || parsed.status === 'granted' || parsed.status === 'denied')) {
          return parsed;
        }
      } catch (e) {}
    }
    return { status: 'idle', coords: null, isDemoCoords: false, updatedAt: 0 };
  }

  function setLocationState(status, coords, isDemo) {
    var next = {
      status: status,
      coords: status === 'granted' ? (coords || null) : null,
      isDemoCoords: status === 'granted' ? Boolean(isDemo) : false,
      updatedAt: Date.now()
    };
    sSet(LOC_STORAGE_KEY, JSON.stringify(next));
    return next;
  }

  function grantMockLocation(city) {
    return setLocationState('granted', DEMO_USER_COORDS[city] || DEMO_USER_COORDS['成都'], true);
  }

  function denyLocation() {
    return setLocationState('denied', null, false);
  }

  function resetLocationState() {
    return setLocationState('idle', null, false);
  }

  function calcDistanceKm(lat1, lng1, lat2, lng2) {
    if (typeof lat1 !== 'number' || typeof lng1 !== 'number' || typeof lat2 !== 'number' || typeof lng2 !== 'number') {
      return null;
    }
    var toRad = function (d) { return d * Math.PI / 180; };
    var R = 6371;
    var dLat = toRad(lat2 - lat1);
    var dLng = toRad(lng2 - lng1);
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
            Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 10) / 10;
  }

  function formatDistance(km) {
    if (typeof km !== 'number' || !isFinite(km)) return '';
    if (km < 1) return Math.max(100, Math.round(km * 1000 / 50) * 50) + 'm';
    return km.toFixed(1) + 'km';
  }

  /* ================================================================
   * 三、预约号源局部状态覆盖（预约返回时只局部刷新受影响卡片）
   * ================================================================ */
  function loadSlotOverrides() {
    var raw = sGet(SLOT_OVERRIDE_KEY);
    if (!raw) return {};
    try {
      var obj = JSON.parse(raw);
      return obj && typeof obj === 'object' ? obj : {};
    } catch (e) { return {}; }
  }

  function saveSlotOverrides(map) {
    sSet(SLOT_OVERRIDE_KEY, JSON.stringify(map || {}));
  }

  function hydrateSlots(slots) {
    var overrides = loadSlotOverrides();
    return (Array.isArray(slots) ? slots : []).map(function (s) {
      var rem = Object.prototype.hasOwnProperty.call(overrides, s.slotId)
        ? Math.max(0, Number(overrides[s.slotId]) || 0)
        : Math.max(0, Number(s.remainingCount) || 0);
      return Object.assign({}, s, { remainingCount: rem });
    });
  }

  function consumeSlot(slotId, currentRemaining) {
    var overrides = loadSlotOverrides();
    var base = Object.prototype.hasOwnProperty.call(overrides, slotId)
      ? Number(overrides[slotId])
      : Number(currentRemaining);
    var next = Math.max(0, (isFinite(base) ? base : 0) - 1);
    overrides[slotId] = next;
    saveSlotOverrides(overrides);
    return next;
  }

  function clearSlotOverrides() {
    saveSlotOverrides({});
  }

  function normalizeDateRange(dateRange, todayOnly) {
    if (todayOnly) return 'today';
    var valid = ['all', 'today', 'tomorrow', '3days', 'weekend'];
    return valid.indexOf(dateRange) !== -1 ? dateRange : 'all';
  }

  function matchDateFilter(slot, dateRange) {
    if (slot.remainingCount <= 0) return false;
    if (!dateRange || dateRange === 'all') return true;
    if (dateRange === 'today') return Boolean(slot.isToday);
    if (dateRange === 'tomorrow') return slot.dateKey === 'tomorrow';
    if (dateRange === '3days') return slot.dateKey === 'today' || slot.dateKey === 'tomorrow' || slot.dateKey === 'day3';
    if (dateRange === 'weekend') return Boolean(slot.isWeekend);
    return true;
  }

  function getNearestSlot(slots, dateRange) {
    var valid = slots.filter(function (s) { return matchDateFilter(s, dateRange); });
    if (!valid.length) return null;
    valid.sort(function (a, b) { return a.sortMinutes - b.sortMinutes; });
    return valid[0];
  }

  function formatNearestSlot(slot, emptyLabel) {
    if (!slot) return emptyLabel || '近期暂无可约号源';
    return '最近可约：' + slot.dateLabel + slot.timeLabel + '起';
  }

  /* ================================================================
   * 四、统一目录查询、多级迁移链与历史订单兼容（按 domain 严格隔离）
   * ================================================================ */
  function getCatalogItemById(id, domain) {
    if (!id || id === 'all') return null;
    var item = CATALOG_BY_ID[id];
    if (!item) return null;
    if (domain && item.domain !== domain) return null;
    return item;
  }

  function getDirectionNavCategoryIds(item) {
    if (!item || !item.parent_id) return [];
    var list = [item.parent_id];
    if (Array.isArray(item.nav_category_ids)) {
      item.nav_category_ids.forEach(function (cid) {
        if (list.indexOf(cid) === -1) list.push(cid);
      });
    }
    return list;
  }

  function directionBelongsToCategory(directionId, categoryId, domain) {
    if (!categoryId || categoryId === 'all') return true;
    var dir = getCatalogItemById(directionId, domain);
    if (!dir || dir.status !== 'active' || !dir.parent_id) return false;
    var navIds = getDirectionNavCategoryIds(dir);
    return navIds.indexOf(categoryId) !== -1;
  }

  function getDirectionSynonyms(directionId, domain) {
    var item = getCatalogItemById(directionId, domain);
    var fromItem = item && Array.isArray(item.synonyms) ? item.synonyms : [];
    var domMap = (SEARCH_SYNONYMS.domains && SEARCH_SYNONYMS.domains[domain]) || {};
    var fromCfg = Array.isArray(domMap[directionId]) ? domMap[directionId] : [];
    var merged = [];
    fromItem.concat(fromCfg).forEach(function (term) {
      if (term && merged.indexOf(term) === -1) merged.push(term);
    });
    return merged;
  }

  function getCatalogDisplayName(id, domain) {
    if (!id || id === 'all') return '全部';
    var item = getCatalogItemById(id, domain);
    if (item && item.status === 'active') return item.name;
    var resolved = resolveLegacyId(id, domain);
    if (resolved && resolved.targetId) {
      var target = getCatalogItemById(resolved.targetId, domain);
      if (target) return target.name;
    }
    return item ? item.name : String(id);
  }

  /**
   * 构造指定业务域的完整活跃目录树（含前端虚拟「全部」节点，永不因供给量缩减）
   * - medical：15 个活跃一级 + 67 个活跃二级（V2.3.0）
   * - wellness：8 个单层活跃一级 + 0 个活跃二级
   */
  function getCatalogTree(domain) {
    var d = domain === 'wellness' ? 'wellness' : 'medical';
    var activeL1 = UNIFIED_CATALOG_ITEMS
      .filter(function (i) { return i.domain === d && i.parent_id === null && i.status === 'active'; })
      .sort(function (a, b) { return a.sort_order - b.sort_order; });

    var activeL2 = UNIFIED_CATALOG_ITEMS
      .filter(function (i) { return i.domain === d && i.parent_id !== null && i.status === 'active'; })
      .sort(function (a, b) { return a.sort_order - b.sort_order; });

    var tree = [
      {
        id: 'all',
        domain: d,
        name: '全部',
        parent_id: null,
        kind: d === 'wellness' ? 'wellness_service' : 'service_direction',
        synonyms: [],
        status: 'active',
        sort_order: 0,
        children: []
      }
    ];

    activeL1.forEach(function (cat) {
      var children = d === 'wellness'
        ? []
        : activeL2
            .filter(function (dir) { return getDirectionNavCategoryIds(dir).indexOf(cat.id) !== -1; })
            .map(function (dir) {
              return Object.assign({}, dir, {
                synonyms: getDirectionSynonyms(dir.id, d),
                nav_category_ids: getDirectionNavCategoryIds(dir)
              });
            });

      tree.push(Object.assign({}, cat, {
        synonyms: (cat.synonyms || []).slice(),
        children: children
      }));
    });

    return tree;
  }

  /**
   * 追踪多级 replaced_by 迁移链（检测循环引用、跨域引用、无效目标及最终活跃状态）
   */
  function followReplacementChain(startItem, expectedDomain) {
    var visited = Object.create(null);
    visited[startItem.id] = true;
    var chain = [startItem.id];
    var cur = startItem;
    var searchIntent = startItem.legacy_search_intent || '';

    while (cur && cur.status === 'deprecated') {
      if (!cur.replaced_by) {
        return { ok: false, error: 'missing_replaced_by', chain: chain };
      }
      var next = CATALOG_BY_ID[cur.replaced_by];
      if (!next) {
        return { ok: false, error: 'invalid_target', chain: chain };
      }
      if (next.domain !== startItem.domain || (expectedDomain && next.domain !== expectedDomain)) {
        return { ok: false, error: 'cross_domain_chain', chain: chain };
      }
      if (visited[next.id]) {
        return { ok: false, error: 'cycle_detected', chain: chain.concat(next.id) };
      }
      visited[next.id] = true;
      chain.push(next.id);
      if (!searchIntent && next.legacy_search_intent) {
        searchIntent = next.legacy_search_intent;
      }
      cur = next;
    }

    if (!cur || cur.status !== 'active') {
      return { ok: false, error: 'terminal_not_active', chain: chain };
    }

    return {
      ok: true,
      terminal: cur,
      chain: chain,
      searchIntent: searchIntent
    };
  }

  /**
   * 校验目录内全部停用记录的迁移链完整性（用于发布前与自动化核验）
   */
  function validateMigrationChains() {
    var errors = [];
    var multiHop = [];
    UNIFIED_CATALOG_ITEMS.forEach(function (item) {
      if (item.status !== 'deprecated') return;
      var res = followReplacementChain(item, item.domain);
      if (!res.ok) {
        errors.push({ id: item.id, error: res.error, chain: res.chain });
      } else if (res.chain.length > 2) {
        multiHop.push({ from: item.id, to: res.terminal.id, chain: res.chain });
      }
    });
    return { ok: errors.length === 0, errors: errors, multiHop: multiHop };
  }

  /**
   * 解析旧 ID 或旧中文名称（支持多级迁移链；严禁 AI 猜测，未命中标 pending_manual_review）
   */
  function resolveLegacyId(input, domain) {
    var raw = String(input || '').trim();
    if (!raw || raw === 'all' || raw === '全部') {
      return {
        status: 'active',
        domain: domain || null,
        input: raw,
        targetId: 'all',
        targetParentId: null,
        displayName: '全部',
        isDeprecated: false,
        searchIntent: '',
        chain: ['all']
      };
    }

    // 1. 直接命中统一目录（支持活跃节点与多级停用节点）
    var exact = CATALOG_BY_ID[raw];
    if (exact && (!domain || exact.domain === domain)) {
      if (exact.status === 'active') {
        return {
          status: 'active',
          domain: exact.domain,
          input: raw,
          targetId: exact.id,
          targetParentId: exact.parent_id || null,
          displayName: exact.name,
          isDeprecated: false,
          searchIntent: '',
          chain: [exact.id]
        };
      }
      var traced = followReplacementChain(exact, domain);
      if (traced.ok) {
        return {
          status: 'migrated',
          domain: traced.terminal.domain,
          input: raw,
          targetId: traced.terminal.id,
          targetParentId: traced.terminal.parent_id || null,
          displayName: traced.terminal.name,
          legacyDisplayName: exact.name,
          isDeprecated: true,
          searchIntent: traced.searchIntent || '',
          chain: traced.chain
        };
      }
      return {
        status: 'invalid_migration_chain',
        error: traced.error,
        domain: exact.domain,
        input: raw,
        targetId: null,
        targetParentId: null,
        displayName: exact.name,
        isDeprecated: true,
        searchIntent: '',
        chain: traced.chain
      };
    }

    // 2. 查询显式旧 ID / 旧中文名称迁移对照表
    var catMig = (LEGACY_MIGRATION.categoryMigrations || []).find(function (m) {
      if (domain && m.domain !== domain) return false;
      return m.legacyId === raw || m.legacyName === raw;
    });
    if (catMig && CATALOG_BY_ID[catMig.targetId]) {
      var cTarget = CATALOG_BY_ID[catMig.targetId];
      if (cTarget.status === 'deprecated') {
        var cChain = followReplacementChain(cTarget, domain);
        if (cChain.ok) cTarget = cChain.terminal;
      }
      if (cTarget && cTarget.status === 'active') {
        return {
          status: 'migrated',
          domain: cTarget.domain,
          input: raw,
          targetId: cTarget.id,
          targetParentId: cTarget.parent_id || null,
          displayName: cTarget.name,
          isDeprecated: catMig.legacyId !== cTarget.id,
          searchIntent: catMig.searchIntent || '',
          chain: catMig.chain || [raw, cTarget.id]
        };
      }
    }

    var dirMig = (LEGACY_MIGRATION.directionMigrations || []).find(function (m) {
      if (domain && m.domain !== domain) return false;
      return m.legacyName === raw || m.legacyId === raw;
    });
    if (dirMig && CATALOG_BY_ID[dirMig.targetId]) {
      var dTarget = CATALOG_BY_ID[dirMig.targetId];
      if (dTarget.status === 'deprecated') {
        var dChain = followReplacementChain(dTarget, domain);
        if (dChain.ok) dTarget = dChain.terminal;
      }
      if (dTarget && dTarget.status === 'active') {
        return {
          status: 'migrated',
          domain: dTarget.domain,
          input: raw,
          targetId: dTarget.id,
          targetParentId: dTarget.parent_id || null,
          displayName: dTarget.name,
          isDeprecated: true,
          searchIntent: dirMig.searchIntent || '',
          chain: [raw, dTarget.id]
        };
      }
    }

    // 3. 无法确认对应关系：绝不猜测，标记待人工核验
    return {
      status: 'pending_manual_review',
      domain: domain || null,
      input: raw,
      targetId: null,
      targetParentId: null,
      displayName: raw,
      isDeprecated: false,
      searchIntent: '',
      chain: []
    };
  }

  /**
   * 历史预约订单兼容解析（V2.1 强制保护订单交易快照）：
   * - 优先保留原订单快照字段（projectId、projectName、priceYuan、durationMinutes、doctorName）
   * - 严禁将一级分类 ID 当作历史订单中的实际预约项目 ID
   * - 仅对导航分类进行兼容解析，不修改任何历史交易信息
   */
  function resolveHistoricalAppointment(record) {
    if (!record || typeof record !== 'object') {
      return { ok: false, error: 'invalid_record' };
    }
    var domain = record.domain === 'wellness' ? 'wellness' : 'medical';
    var catRes = record.categoryId ? resolveLegacyId(record.categoryId, domain) : null;
    var dirRes = record.directionId ? resolveLegacyId(record.directionId, domain) : null;

    var resolvedCatId = null;
    var resolvedDirId = null;

    if (domain === 'wellness') {
      // 养生域 V2.1 仅有一级活跃分类，旧二级 ID 兼容映射到活跃一级，绝不写入 projectId
      if (catRes && catRes.targetId && catRes.targetId !== 'all') {
        resolvedCatId = catRes.targetId;
      } else if (dirRes && dirRes.targetId && dirRes.targetId !== 'all') {
        resolvedCatId = dirRes.targetId;
      }
    } else {
      if (catRes && catRes.targetId && catRes.targetId !== 'all') {
        var catTarget = CATALOG_BY_ID[catRes.targetId];
        if (catTarget && catTarget.parent_id) {
          resolvedCatId = catTarget.parent_id;
          resolvedDirId = catTarget.id;
        } else {
          resolvedCatId = catRes.targetId;
        }
      }
      if (dirRes && dirRes.targetId && dirRes.targetId !== 'all') {
        resolvedDirId = dirRes.targetId;
        if (!resolvedCatId && dirRes.targetParentId) resolvedCatId = dirRes.targetParentId;
      }
    }

    // 保留原订单交易快照，绝不以分类迁移覆盖历史交易信息
    var orderSnapshot = {
      appointmentId: record.appointmentId || null,
      projectId: record.projectId || null,
      projectName: record.projectName || null,
      priceYuan: typeof record.priceYuan === 'number' ? record.priceYuan : null,
      durationMinutes: typeof record.durationMinutes === 'number' ? record.durationMinutes : null,
      doctorId: record.doctorId || null,
      doctorName: record.doctorName || null,
      slotLabel: record.slotLabel || null
    };

    return {
      ok: true,
      domain: domain,
      appointmentId: record.appointmentId || null,
      // 显式保留原预约项目 ID（绝不用一级分类 ID 冒充）
      preservedProjectId: orderSnapshot.projectId,
      orderSnapshot: orderSnapshot,
      resolvedCategoryId: resolvedCatId,
      resolvedDirectionId: resolvedDirId,
      safeDisplayTitle: orderSnapshot.projectName || orderSnapshot.doctorName || '',
      safeDisplayCategory: resolvedCatId ? getCatalogDisplayName(resolvedCatId, domain) : (record.categoryName || (catRes ? catRes.displayName : '')),
      safeDisplayDirection: resolvedDirId ? getCatalogDisplayName(resolvedDirId, domain) : (record.directionName || (dirRes ? dirRes.displayName : '')),
      hadDeprecatedId: Boolean((catRes && catRes.isDeprecated) || (dirRes && dirRes.isDeprecated)),
      needsManualReview: Boolean((catRes && catRes.status === 'pending_manual_review') || (dirRes && dirRes.status === 'pending_manual_review'))
    };
  }

  function submitCandidateDirection(payload) {
    if (!payload || !payload.proposedName || !payload.domain) {
      return { ok: false, reason: 'missing_required_fields' };
    }
    var entry = {
      candidateId: 'cand-' + Date.now() + '-' + (candidateDirectionsQueue.length + 1),
      domain: payload.domain === 'wellness' ? 'wellness' : 'medical',
      doctor_id: payload.doctorId || null,
      practice_site_id: payload.practiceSiteId || null,
      proposedName: String(payload.proposedName).trim(),
      suggestedParentId: payload.suggestedParentId || null,
      review_status: 'pending_review',
      createdAt: new Date().toISOString()
    };
    candidateDirectionsQueue.push(entry);
    return { ok: true, candidate: entry };
  }

  function getCandidateDirections() {
    return candidateDirectionsQueue.slice();
  }

  /* ================================================================
   * 五、养生服务非医疗属性合规审核规则引擎（防御性前端校验，后端为最终权威）
   * ================================================================ */
  function validateWellnessCompliance(proj) {
    var reasons = [];
    if (!proj || typeof proj !== 'object') {
      return { pass: false, reasons: ['invalid_project'] };
    }

    if (proj.reviewStatus !== 'approved') {
      reasons.push('review_status_not_approved:' + String(proj.reviewStatus || 'unknown'));
    }

    var textBlob = [
      proj.projectName || '',
      proj.serviceContent || '',
      (proj.serviceSteps || []).join(' '),
      (proj.searchAliases || []).join(' ')
    ].join(' ');

    PROHIBITED_WELLNESS_TECHNIQUES.forEach(function (term) {
      if (textBlob.indexOf(term) !== -1) {
        reasons.push('prohibited_technique:' + term);
      }
    });

    PROHIBITED_MEDICAL_CLAIMS.forEach(function (term) {
      if (textBlob.indexOf(term) !== -1) {
        reasons.push('prohibited_medical_claim:' + term);
      }
    });

    // V2.1：新项目必须挂在活跃的 8 个养生一级分类上，严禁使用已停用二级分类作为上架依据
    var catIds = [];
    if (Array.isArray(proj.categoryIds) && proj.categoryIds.length) {
      catIds = proj.categoryIds.slice();
    } else if (proj.primaryCategoryId) {
      catIds = [proj.primaryCategoryId];
    }

    var validActiveCats = catIds.filter(function (id) {
      var item = getCatalogItemById(id, 'wellness');
      return Boolean(item && item.status === 'active' && item.parent_id === null);
    });
    if (!validActiveCats.length) {
      reasons.push('no_valid_active_wellness_category');
    }
    if (proj.primaryCategoryId && validActiveCats.indexOf(proj.primaryCategoryId) === -1) {
      reasons.push('invalid_primary_category:' + String(proj.primaryCategoryId));
    }
    if (catIds.some(function (id) {
      var item = CATALOG_BY_ID[id];
      return !item || item.domain !== 'wellness' || item.status !== 'active' || item.parent_id !== null;
    })) {
      reasons.push('contains_deprecated_or_invalid_category_id');
    }

    // 所有养生项目均须核验机构经营范围
    var comp = proj.compliance || {};
    if (comp.businessScopeMatched !== true) {
      reasons.push('missing_institution_business_scope_verification');
    }

    // 无论分类标注为何（包括标注「其他项目」），只要实际服务内容或所属分类涉及推拿/艾灸/刮痧/拔罐，一律强制通过非医疗技术规范审核
    var touchesRegulatedCat = validActiveCats.some(function (id) {
      return REGULATED_WELLNESS_CATEGORIES.indexOf(id) !== -1;
    });
    var touchesRegulatedContent = REGULATED_TECHNIQUE_CONTENT_RE.test(textBlob);

    if ((touchesRegulatedCat || touchesRegulatedContent) && comp.nonMedicalStandardVerified !== true) {
      reasons.push('missing_non_medical_technical_standard_review');
    }

    return { pass: reasons.length === 0, reasons: reasons };
  }

  /* ================================================================
   * 五之二、V2.3 可选医龄与执业点诊查费防御解析（仅数据透传与展示）
   * ================================================================ */
  function isValidNonNegativeFee(val) {
    return typeof val === 'number' && isFinite(val) && val >= 0;
  }

  function formatFeeAmount(val) {
    var rounded = Math.round(val * 100) / 100;
    return '¥' + String(rounded);
  }

  /**
   * 解析医生可选核验医龄：
   * - 仅在 experienceVerified === true 且 experienceYears 为有效正整数时生成客观文案「XX年医龄」
   * - 严禁读取或透传任何营销性 experienceLabel，严禁根据姓名/年龄/职称自动推断
   */
  function resolveExperienceInfo(doc) {
    if (!doc || typeof doc !== 'object') {
      return {
        experienceYears: null,
        experienceVerified: false,
        experienceText: ''
      };
    }
    var verified = doc.experienceVerified === true;
    var years = doc.experienceYears;
    var validYears = typeof years === 'number' && isFinite(years) && Math.floor(years) === years && years > 0 && years <= 80;
    if (!verified || !validYears) {
      return {
        experienceYears: validYears ? years : null,
        experienceVerified: false,
        experienceText: ''
      };
    }
    return {
      experienceYears: years,
      experienceVerified: true,
      experienceText: years + '年医龄'
    };
  }

  /**
   * 解析执业点可选核验诊查费（按单个执业点独立计算，绝不跨执业点继承）：
   * - 仅当 onlinePaymentEnabled === true 且 feeVerified === true 且存在有效非负数字时展示
   * - 缺失/null/非法值绝不解释为 0 元；显式核验的 0 元明确展示为「诊查费 ¥0（免诊查费）」
   * - 同一执业点不同排班存在差异收费时，卡片展示「诊查费以所选排班为准」，详情按排班逐项展示
   */
  function resolveSiteFeeInfo(site) {
    var enabled = Boolean(site && site.onlinePaymentEnabled === true);
    var verified = Boolean(site && site.feeVerified === true);
    var siteFee = (site && isValidNonNegativeFee(site.consultationFeeYuan))
      ? Math.round(site.consultationFeeYuan * 100) / 100
      : null;

    var hiddenResult = {
      onlinePaymentEnabled: enabled,
      feeVerified: verified,
      consultationFeeYuan: siteFee,
      showFee: false,
      isVariable: false,
      isZero: false,
      feeAmountText: '',
      feeText: '',
      feeNote: ''
    };

    if (!site || !enabled || !verified) {
      return hiddenResult;
    }

    var slots = Array.isArray(site.slots) ? site.slots : [];
    var distinctFees = [];
    slots.forEach(function (sl) {
      var eff = null;
      if (sl && isValidNonNegativeFee(sl.consultationFeeYuan)) {
        eff = Math.round(sl.consultationFeeYuan * 100) / 100;
      } else if (siteFee !== null) {
        eff = siteFee;
      }
      if (eff !== null && distinctFees.indexOf(eff) === -1) {
        distinctFees.push(eff);
      }
    });

    if (distinctFees.length > 1) {
      return {
        onlinePaymentEnabled: true,
        feeVerified: true,
        consultationFeeYuan: null,
        showFee: true,
        isVariable: true,
        isZero: false,
        feeAmountText: '',
        feeText: '诊查费以所选排班为准',
        feeNote: '不同排班时段诊查费不同'
      };
    }

    var effectiveFee = distinctFees.length === 1 ? distinctFees[0] : siteFee;
    if (effectiveFee === null) {
      return hiddenResult;
    }

    var amtText = formatFeeAmount(effectiveFee);
    if (effectiveFee === 0) {
      return {
        onlinePaymentEnabled: true,
        feeVerified: true,
        consultationFeeYuan: 0,
        showFee: true,
        isVariable: false,
        isZero: true,
        feeAmountText: amtText,
        feeText: '诊查费 ' + amtText + '（免诊查费）',
        feeNote: '免诊查费'
      };
    }

    return {
      onlinePaymentEnabled: true,
      feeVerified: true,
      consultationFeeYuan: effectiveFee,
      showFee: true,
      isVariable: false,
      isZero: false,
      feeAmountText: amtText,
      feeText: '诊查费 ' + amtText,
      feeNote: ''
    };
  }

  /* ================================================================
   * 六、V2.3 稳定 ID Mock 演示供给（标注演示数据，不自动赋予新增外治方向）
   * ================================================================ */
  function buildMockDoctors() {
    return [
      {
        doctorId: 'doc-1001',
        name: '周明远',
        title: '主任中医师',
        avatarUrl: '../../assets/images/doctors/shanyuan-doctor.webp',
        // 使用既有诊所头像样例，不附加未经确认的虚构医龄
        experienceYears: null,
        experienceVerified: false,
        bio: '从事中医内科临床工作，经机构核验主要接诊脾胃消化及肝胆相关辨证诊疗与随访。',
        isMockData: true,
        practiceSites: [
          {
            siteId: 'site-1001-jn',
            institutionId: 'inst-shanyuan',
            institutionName: '金牛善元中医诊所',
            storeId: 'store-shanyuan-01',
            city: '成都',
            district: '金牛区',
            address: '金牛区抚琴西路 118 号',
            lat: 30.6782,
            lng: 104.0415,
            onlinePaymentEnabled: true,
            consultationFeeYuan: 30,
            feeVerified: true,
            directions: [
              { doctor_id: 'doc-1001', practice_site_id: 'site-1001-jn', direction_id: 'chronic_gastritis', review_status: 'approved', sort_order: 1 },
              { doctor_id: 'doc-1001', practice_site_id: 'site-1001-jn', direction_id: 'stomach_discomfort', review_status: 'approved', sort_order: 2 },
              { doctor_id: 'doc-1001', practice_site_id: 'site-1001-jn', direction_id: 'fatty_liver', review_status: 'approved', sort_order: 3 },
              { doctor_id: 'doc-1001', practice_site_id: 'site-1001-jn', direction_id: 'chronic_hepatitis_b', review_status: 'approved', sort_order: 4 },
              { doctor_id: 'doc-1001', practice_site_id: 'site-1001-jn', direction_id: 'peptic_ulcer', review_status: 'pending_review', sort_order: 5 }
            ],
            slots: [
              { slotId: 'm-1001-jn-1', dateKey: 'today', dateLabel: '今日', timeLabel: '14:00', period: '下午', remainingCount: 1, sortMinutes: 840, isToday: true, isWeekend: false },
              { slotId: 'm-1001-jn-2', dateKey: 'tomorrow', dateLabel: '明日', timeLabel: '09:30', period: '上午', remainingCount: 4, sortMinutes: 2010, isToday: false, isWeekend: false }
            ]
          },
          {
            siteId: 'site-1001-wh',
            institutionId: 'inst-renhe-wh',
            institutionName: '武侯仁和中医门诊部',
            storeId: 'store-renhe-wh',
            city: '成都',
            district: '武侯区',
            address: '武侯区一环路南三段 42 号',
            lat: 30.6378,
            lng: 104.0632,
            // 多执业点独立收费验证：该执业点诊查费 ¥50，与金牛诊所 ¥30 独立核验、互不继承
            onlinePaymentEnabled: true,
            consultationFeeYuan: 50,
            feeVerified: true,
            directions: [
              { doctor_id: 'doc-1001', practice_site_id: 'site-1001-wh', direction_id: 'stomach_discomfort', review_status: 'approved', sort_order: 1 },
              { doctor_id: 'doc-1001', practice_site_id: 'site-1001-wh', direction_id: 'diarrhea_ibs', review_status: 'approved', sort_order: 2 },
              { doctor_id: 'doc-1001', practice_site_id: 'site-1001-wh', direction_id: 'constitution_identification', review_status: 'approved', sort_order: 3 }
            ],
            slots: [
              { slotId: 'm-1001-wh-1', dateKey: 'tomorrow', dateLabel: '明日', timeLabel: '14:30', period: '下午', remainingCount: 3, sortMinutes: 2310, isToday: false, isWeekend: false },
              { slotId: 'm-1001-wh-2', dateKey: 'weekend', dateLabel: '周六', timeLabel: '09:00', period: '上午', remainingCount: 1, sortMinutes: 4860, isToday: false, isWeekend: true }
            ]
          }
        ]
      },
      {
        doctorId: 'doc-1002',
        name: '赵景和',
        title: '主任中医师',
        avatarUrl: '',
        // 明确虚构的演示测试人物：验证「有核验医龄 + 有核验诊查费」完整卡片形态
        experienceYears: 22,
        experienceVerified: true,
        bio: '专注中医内科脾胃消化及心脑血管长期调治与规范复诊管理。',
        isMockData: true,
        practiceSites: [
          {
            siteId: 'site-1002-qy',
            institutionId: 'inst-renhe-qy',
            institutionName: '青羊仁和中医门诊部',
            storeId: 'store-renhe-qy',
            city: '成都',
            district: '青羊区',
            address: '青羊区青羊上街 68 号',
            lat: 30.6621,
            lng: 104.0428,
            onlinePaymentEnabled: true,
            consultationFeeYuan: 50,
            feeVerified: true,
            // 6 个较长方向（含满上限 6 项），同时可用于验收 375px 两行自然省略与无布局溢出
            directions: [
              { doctor_id: 'doc-1002', practice_site_id: 'site-1002-qy', direction_id: 'chronic_gastritis', review_status: 'approved', sort_order: 1 },
              { doctor_id: 'doc-1002', practice_site_id: 'site-1002-qy', direction_id: 'gastroesophageal_reflux', review_status: 'approved', sort_order: 2 },
              { doctor_id: 'doc-1002', practice_site_id: 'site-1002-qy', direction_id: 'functional_constipation', review_status: 'approved', sort_order: 3 },
              { doctor_id: 'doc-1002', practice_site_id: 'site-1002-qy', direction_id: 'hypertension', review_status: 'approved', sort_order: 4 },
              { doctor_id: 'doc-1002', practice_site_id: 'site-1002-qy', direction_id: 'coronary_heart_disease', review_status: 'approved', sort_order: 5 },
              { doctor_id: 'doc-1002', practice_site_id: 'site-1002-qy', direction_id: 'dizziness_palpitation', review_status: 'approved', sort_order: 6 }
            ],
            slots: [
              { slotId: 'm-1002-qy-1', dateKey: 'today', dateLabel: '今日', timeLabel: '15:30', period: '下午', remainingCount: 2, sortMinutes: 930, isToday: true, isWeekend: false },
              { slotId: 'm-1002-qy-2', dateKey: 'tomorrow', dateLabel: '明日', timeLabel: '10:00', period: '上午', remainingCount: 3, sortMinutes: 2040, isToday: false, isWeekend: false }
            ]
          }
        ]
      },
      {
        doctorId: 'doc-1003',
        name: '陈启安',
        title: '主治中医师',
        avatarUrl: '',
        // 虚构测试人物：验证「有核验医龄 + 无诊查费（未开通线上支付）」
        experienceYears: 14,
        experienceVerified: true,
        bio: '专注于中医骨伤及骨关节相关规范医疗评估。',
        isMockData: true,
        practiceSites: [
          {
            siteId: 'site-1003-jj',
            institutionId: 'inst-xinglin-jj',
            institutionName: '锦江杏林中医诊所',
            storeId: 'store-xinglin-jj',
            city: '成都',
            district: '锦江区',
            address: '锦江区水碾河路 39 号',
            lat: 30.6512,
            lng: 104.0985,
            onlinePaymentEnabled: false,
            consultationFeeYuan: null,
            feeVerified: false,
            directions: [
              { doctor_id: 'doc-1003', practice_site_id: 'site-1003-jj', direction_id: 'cervical_spondylosis', review_status: 'approved', sort_order: 1 },
              { doctor_id: 'doc-1003', practice_site_id: 'site-1003-jj', direction_id: 'lumbar_disc_herniation', review_status: 'approved', sort_order: 2 },
              { doctor_id: 'doc-1003', practice_site_id: 'site-1003-jj', direction_id: 'frozen_shoulder', review_status: 'approved', sort_order: 3 },
              { doctor_id: 'doc-1003', practice_site_id: 'site-1003-jj', direction_id: 'lumbar_muscle_strain', review_status: 'approved', sort_order: 4 },
              { doctor_id: 'doc-1003', practice_site_id: 'site-1003-jj', direction_id: 'stiff_neck_soft_tissue', review_status: 'approved', sort_order: 5 }
            ],
            slots: [
              { slotId: 'm-1003-jj-1', dateKey: 'today', dateLabel: '今日', timeLabel: '14:30', period: '下午', remainingCount: 1, sortMinutes: 870, isToday: true, isWeekend: false }
            ]
          }
        ]
      },
      {
        doctorId: 'doc-1004',
        name: '林素清',
        title: '副主任中医师',
        avatarUrl: '',
        // 虚构测试人物：验证「未核验医龄 + 未核验诊查费」一律不展示、不留空白
        experienceYears: 16,
        experienceVerified: false,
        bio: '从事中医妇科经带调理及睡眠相关辨证接诊。',
        isMockData: true,
        practiceSites: [
          {
            siteId: 'site-1004-qy',
            institutionId: 'inst-renhe-qy',
            institutionName: '青羊仁和中医门诊部',
            storeId: 'store-renhe-qy',
            city: '成都',
            district: '青羊区',
            address: '青羊区青羊上街 68 号',
            lat: 30.6621,
            lng: 104.0428,
            onlinePaymentEnabled: true,
            consultationFeeYuan: 50,
            feeVerified: false,
            directions: [
              { doctor_id: 'doc-1004', practice_site_id: 'site-1004-qy', direction_id: 'dysmenorrhea', review_status: 'approved', sort_order: 1 },
              { doctor_id: 'doc-1004', practice_site_id: 'site-1004-qy', direction_id: 'menstrual_irregularity', review_status: 'approved', sort_order: 2 },
              { doctor_id: 'doc-1004', practice_site_id: 'site-1004-qy', direction_id: 'perimenopausal_syndrome', review_status: 'approved', sort_order: 3 },
              { doctor_id: 'doc-1004', practice_site_id: 'site-1004-qy', direction_id: 'insomnia', review_status: 'approved', sort_order: 4 }
            ],
            slots: [
              { slotId: 'm-1004-qy-1', dateKey: 'today', dateLabel: '今日', timeLabel: '16:00', period: '下午', remainingCount: 2, sortMinutes: 960, isToday: true, isWeekend: false },
              { slotId: 'm-1004-qy-2', dateKey: 'tomorrow', dateLabel: '明日', timeLabel: '09:00', period: '上午', remainingCount: 4, sortMinutes: 1980, isToday: false, isWeekend: false }
            ]
          }
        ]
      },
      {
        doctorId: 'doc-1005',
        name: '沈知行',
        title: '主任中医师',
        avatarUrl: '',
        // 虚构测试人物：验证「有核验医龄 + 未开通线上支付（按钮仅显示预约）」
        experienceYears: 25,
        experienceVerified: true,
        bio: '长期接诊咳嗽、鼻咽不适及呼吸系统相关中医辨证诊疗。',
        isMockData: true,
        practiceSites: [
          {
            siteId: 'site-1005-wh',
            institutionId: 'inst-herun-wh',
            institutionName: '武侯和润中医门诊部',
            storeId: 'store-herun-wh',
            city: '成都',
            district: '武侯区',
            address: '武侯区武侯祠大街 19 号',
            lat: 30.6462,
            lng: 104.0510,
            onlinePaymentEnabled: false,
            consultationFeeYuan: null,
            feeVerified: false,
            directions: [
              { doctor_id: 'doc-1005', practice_site_id: 'site-1005-wh', direction_id: 'chronic_bronchitis', review_status: 'approved', sort_order: 1 },
              { doctor_id: 'doc-1005', practice_site_id: 'site-1005-wh', direction_id: 'bronchial_asthma', review_status: 'approved', sort_order: 2 },
              { doctor_id: 'doc-1005', practice_site_id: 'site-1005-wh', direction_id: 'allergic_rhinitis', review_status: 'approved', sort_order: 3 },
              { doctor_id: 'doc-1005', practice_site_id: 'site-1005-wh', direction_id: 'chronic_pharyngitis', review_status: 'approved', sort_order: 4 }
            ],
            slots: [
              { slotId: 'm-1005-wh-1', dateKey: 'tomorrow', dateLabel: '明日', timeLabel: '09:00', period: '上午', remainingCount: 4, sortMinutes: 1980, isToday: false, isWeekend: false },
              { slotId: 'm-1005-wh-2', dateKey: 'weekend', dateLabel: '周六', timeLabel: '10:00', period: '上午', remainingCount: 1, sortMinutes: 4920, isToday: false, isWeekend: true }
            ]
          }
        ]
      },
      {
        doctorId: 'doc-1006',
        name: '顾衡',
        title: '副主任中医师',
        avatarUrl: '',
        // 虚构测试人物：验证「有核验医龄 + 不同排班差异化诊查费」
        experienceYears: 19,
        experienceVerified: true,
        bio: '经机构核验主要接诊糖脂代谢、高尿酸与痛风相关中医辨证诊疗与长期随访。',
        isMockData: true,
        practiceSites: [
          {
            siteId: 'site-1006-gx',
            institutionId: 'inst-jinyitang-gx',
            institutionName: '高新锦医堂中医诊所',
            storeId: 'store-jinyitang-gx',
            city: '成都',
            district: '高新区',
            address: '高新区天府二街 138 号',
            lat: 30.5535,
            lng: 104.0630,
            onlinePaymentEnabled: true,
            consultationFeeYuan: 30,
            feeVerified: true,
            directions: [
              { doctor_id: 'doc-1006', practice_site_id: 'site-1006-gx', direction_id: 'type2_diabetes', review_status: 'approved', sort_order: 1 },
              { doctor_id: 'doc-1006', practice_site_id: 'site-1006-gx', direction_id: 'hyperuricemia_gout', review_status: 'approved', sort_order: 2 },
              { doctor_id: 'doc-1006', practice_site_id: 'site-1006-gx', direction_id: 'hyperlipidemia', review_status: 'approved', sort_order: 3 },
              { doctor_id: 'doc-1006', practice_site_id: 'site-1006-gx', direction_id: 'thyroid_conditioning', review_status: 'pending_review', sort_order: 4 }
            ],
            slots: [
              { slotId: 'm-1006-gx-1', dateKey: 'today', dateLabel: '今日', timeLabel: '16:30', period: '下午', remainingCount: 3, sortMinutes: 990, isToday: true, isWeekend: false, consultationFeeYuan: 30 },
              { slotId: 'm-1006-gx-2', dateKey: 'weekend', dateLabel: '周六', timeLabel: '14:00', period: '下午', remainingCount: 4, sortMinutes: 5160, isToday: false, isWeekend: true, consultationFeeYuan: 50 }
            ]
          }
        ]
      }
    ];
  }

  function buildMockWellnessProjects() {
    return [
      {
        projectId: 'wp-2001',
        projectName: '传统经络肩颈舒缓推拿',
        primaryCategoryId: 'wellness_tuina',
        categoryIds: ['wellness_tuina'],
        searchAliases: ['肩颈放松', '肩颈按摩', '肩部放松', '肩颈推拿'],
        reviewStatus: 'approved',
        compliance: {
          nonMedicalStandardVerified: true,
          businessScopeMatched: true,
          businessScopeTags: ['中医养生保健服务（非医疗）', '保健推拿']
        },
        institutionId: 'wi-qinghe',
        institutionName: '青禾养生馆',
        storeId: 'ws-qinghe-wh',
        storeName: '武侯桐梓林店',
        city: '成都',
        district: '武侯区',
        address: '武侯区桐梓林北路 26 号',
        lat: 30.6255,
        lng: 104.0672,
        coverImageUrl: '../../assets/images/wellness/tuina-relax.webp',
        durationMinutes: 60,
        priceType: 'reference',
        priceYuan: 168,
        serviceContent: '肩颈及上背部传统手法放松、温热巾敷理，舒缓日常伏案紧绷感',
        serviceSteps: ['温热毛巾肩颈放松（10分钟）', '肩颈与上背部保健推拿（40分钟）', '肩部轻柔拉伸收尾（10分钟）'],
        isMockData: true,
        slots: [
          { slotId: 'w-2001-1', dateKey: 'today', dateLabel: '今日', timeLabel: '14:30', remainingCount: 3, sortMinutes: 870, isToday: true, isWeekend: false },
          { slotId: 'w-2001-2', dateKey: 'today', dateLabel: '今日', timeLabel: '17:00', remainingCount: 2, sortMinutes: 1020, isToday: true, isWeekend: false },
          { slotId: 'w-2001-3', dateKey: 'tomorrow', dateLabel: '明日', timeLabel: '10:30', remainingCount: 5, sortMinutes: 2070, isToday: false, isWeekend: false }
        ]
      },
      {
        projectId: 'wp-2002',
        projectName: '古法温和艾灸腹背温养',
        // 严格依据实际服务内容（仅温和艾灸+温热敷理，无推拿手法）：不再归入 wellness_tuina
        primaryCategoryId: 'wellness_moxibustion',
        categoryIds: ['wellness_moxibustion'],
        searchAliases: ['温和灸', '腹背温灸', '背部艾灸', '日常艾灸'],
        reviewStatus: 'approved',
        compliance: {
          nonMedicalStandardVerified: true,
          businessScopeMatched: true,
          businessScopeTags: ['中医养生保健服务（非医疗）', '艾灸温养']
        },
        institutionId: 'wi-songfeng',
        institutionName: '松风雅舍养生馆',
        storeId: 'ws-songfeng-qy',
        storeName: '青羊浣花溪店',
        city: '成都',
        district: '青羊区',
        address: '青羊区浣花北路 14 号',
        lat: 30.6608,
        lng: 104.0320,
        coverImageUrl: '../../assets/images/wellness/moxa-warmth.webp',
        durationMinutes: 45,
        priceType: 'reference',
        priceYuan: 138,
        serviceContent: '温和艾灸配合背部保暖敷理，体验舒缓放松的日常温养服务',
        serviceSteps: ['背部温热敷理准备（5分钟）', '腹背温和灸放松体验（35分钟）', '温饮歇息放松（5分钟）'],
        isMockData: true,
        slots: [
          { slotId: 'w-2002-1', dateKey: 'today', dateLabel: '今日', timeLabel: '15:00', remainingCount: 1, sortMinutes: 900, isToday: true, isWeekend: false },
          { slotId: 'w-2002-2', dateKey: 'tomorrow', dateLabel: '明日', timeLabel: '14:00', remainingCount: 4, sortMinutes: 2280, isToday: false, isWeekend: false }
        ]
      },
      {
        projectId: 'wp-2003',
        projectName: '草本温润足浴与足底放松',
        primaryCategoryId: 'wellness_foot',
        categoryIds: ['wellness_foot'],
        searchAliases: ['足浴', '泡脚', '草本泡脚', '足底按摩'],
        reviewStatus: 'approved',
        compliance: {
          nonMedicalStandardVerified: true,
          businessScopeMatched: true,
          businessScopeTags: ['足浴保健服务']
        },
        institutionId: 'wi-yuanqi',
        institutionName: '澄心堂养生会馆',
        storeId: 'ws-yuanqi-jj',
        storeName: '锦江太古里东店',
        city: '成都',
        district: '锦江区',
        address: '锦江区东大街下东大街段 99 号',
        lat: 30.6515,
        lng: 104.0846,
        coverImageUrl: '../../assets/images/wellness/foot-soak.webp',
        durationMinutes: 60,
        priceType: 'reference',
        priceYuan: 128,
        serviceContent: '温水草本浴足配合足底与小腿舒缓按压，帮助缓解日常步行疲惫',
        serviceSteps: ['温水草本足浴（15分钟）', '足底与脚踝放松按摩（30分钟）', '小腿轻揉与温热擦拭（15分钟）'],
        isMockData: true,
        slots: [
          { slotId: 'w-2003-1', dateKey: 'today', dateLabel: '今日', timeLabel: '16:00', remainingCount: 4, sortMinutes: 960, isToday: true, isWeekend: false },
          { slotId: 'w-2003-2', dateKey: 'weekend', dateLabel: '周六', timeLabel: '13:30', remainingCount: 1, sortMinutes: 5130, isToday: false, isWeekend: true }
        ]
      },
      {
        projectId: 'wp-2004',
        projectName: '全身舒筋放松保健推拿',
        primaryCategoryId: 'wellness_tuina',
        categoryIds: ['wellness_tuina'],
        searchAliases: ['全身推拿', '腰背放松', '腰部放松', '背部放松', '四肢放松'],
        reviewStatus: 'approved',
        compliance: {
          nonMedicalStandardVerified: true,
          businessScopeMatched: true,
          businessScopeTags: ['中医养生保健服务（非医疗）', '保健推拿']
        },
        institutionId: 'wi-hefeng',
        institutionName: '和风居保健推拿馆',
        storeId: 'ws-hefeng-jn',
        storeName: '金牛一品天下店',
        city: '成都',
        district: '金牛区',
        address: '金牛区一品天下大街 88 号',
        lat: 30.6920,
        lng: 104.0185,
        coverImageUrl: '../../assets/images/wellness/tuina-relax.webp',
        durationMinutes: 75,
        priceType: 'reference',
        priceYuan: 198,
        serviceContent: '中背、腰臀与四肢柔和推拿放松，注重节奏舒缓与体感舒适',
        serviceSteps: ['全身柔缓热身放松（10分钟）', '腰背与臀部保健推拿（40分钟）', '四肢舒展与放松收尾（25分钟）'],
        isMockData: true,
        slots: [
          { slotId: 'w-2004-1', dateKey: 'tomorrow', dateLabel: '明日', timeLabel: '10:00', remainingCount: 3, sortMinutes: 2040, isToday: false, isWeekend: false },
          { slotId: 'w-2004-2', dateKey: 'weekend', dateLabel: '周六', timeLabel: '15:00', remainingCount: 4, sortMinutes: 5220, isToday: false, isWeekend: true }
        ]
      },
      {
        projectId: 'wp-2005',
        projectName: '背部经络温敷与循经舒缓',
        // 真实组合项目：草本包温敷 + 背部循经轻柔推抚
        primaryCategoryId: 'wellness_herbal_care',
        categoryIds: ['wellness_herbal_care', 'wellness_tuina'],
        searchAliases: ['开背', '背部经络', '循经舒缓', '草本温敷', '腰背放松'],
        reviewStatus: 'approved',
        compliance: {
          nonMedicalStandardVerified: true,
          businessScopeMatched: true,
          businessScopeTags: ['中医养生保健服务（非医疗）']
        },
        institutionId: 'wi-qinghe',
        institutionName: '青禾养生馆',
        storeId: 'ws-qinghe-gx',
        storeName: '高新大源店',
        city: '成都',
        district: '高新区',
        address: '高新区天府三街 69 号',
        lat: 30.5468,
        lng: 104.0588,
        coverImageUrl: '../../assets/images/wellness/moxa-warmth.webp',
        durationMinutes: 50,
        priceType: 'reference',
        priceYuan: 158,
        serviceContent: '草本热敷包温润背部并配合轻柔循经推抚，舒缓背部紧绷感',
        serviceSteps: ['背部草本包温敷（15分钟）', '背部循经轻柔推抚（25分钟）', '背部轻抚放松收尾（10分钟）'],
        isMockData: true,
        slots: [
          { slotId: 'w-2005-1', dateKey: 'today', dateLabel: '今日', timeLabel: '18:30', remainingCount: 2, sortMinutes: 1110, isToday: true, isWeekend: false }
        ]
      },
      {
        projectId: 'wp-2006',
        projectName: '传统八段锦晨间养生带练',
        primaryCategoryId: 'wellness_traditional',
        categoryIds: ['wellness_traditional'],
        searchAliases: ['八段锦', '八段锦带练', '传统功法'],
        reviewStatus: 'approved',
        compliance: {
          nonMedicalStandardVerified: true,
          businessScopeMatched: true,
          businessScopeTags: ['传统养生文化体验']
        },
        institutionId: 'wi-yuanqi',
        institutionName: '澄心堂养生会馆',
        storeId: 'ws-yuanqi-jj',
        storeName: '锦江太古里东店',
        city: '成都',
        district: '锦江区',
        address: '锦江区东大街下东大街段 99 号',
        lat: 30.6515,
        lng: 104.0846,
        coverImageUrl: '../../assets/images/wellness/tuina-relax.webp',
        durationMinutes: 45,
        priceType: 'actual',
        priceYuan: 68,
        serviceContent: '小班带练传统八段锦基础动作与呼吸节奏，适合日常拉伸舒展',
        serviceSteps: ['热身舒展准备（10分钟）', '八段锦动作分解带练（25分钟）', '放松调息收势（10分钟）'],
        isMockData: true,
        slots: [
          { slotId: 'w-2006-1', dateKey: 'tomorrow', dateLabel: '明日', timeLabel: '08:30', remainingCount: 8, sortMinutes: 1950, isToday: false, isWeekend: false },
          { slotId: 'w-2006-2', dateKey: 'weekend', dateLabel: '周六', timeLabel: '09:00', remainingCount: 10, sortMinutes: 4860, isToday: false, isWeekend: true }
        ]
      },
      {
        projectId: 'wp-2007',
        projectName: '舒缓足底与小腿保健按摩',
        // 仅足底与小腿按摩，不含浴足泡脚，用于验证搜索「泡脚」不会错误命中本项目
        primaryCategoryId: 'wellness_foot',
        categoryIds: ['wellness_foot'],
        searchAliases: ['足底按摩', '足部按摩', '小腿放松'],
        reviewStatus: 'approved',
        compliance: {
          nonMedicalStandardVerified: true,
          businessScopeMatched: true,
          businessScopeTags: ['足部保健按摩']
        },
        institutionId: 'wi-hefeng',
        institutionName: '和风居保健推拿馆',
        storeId: 'ws-hefeng-jn',
        storeName: '金牛一品天下店',
        city: '成都',
        district: '金牛区',
        address: '金牛区一品天下大街 88 号',
        lat: 30.6920,
        lng: 104.0185,
        coverImageUrl: '../../assets/images/wellness/foot-soak.webp',
        durationMinutes: 50,
        priceType: 'reference',
        priceYuan: 108,
        serviceContent: '温和足底指压与小腿肌肉轻柔推抚，不含温水浴足环节',
        serviceSteps: ['足部热巾擦拭放松（5分钟）', '足底穴区轻柔按压（30分钟）', '小腿肌肉舒缓按摩（15分钟）'],
        isMockData: true,
        slots: [
          { slotId: 'w-2007-1', dateKey: 'today', dateLabel: '今日', timeLabel: '16:30', remainingCount: 3, sortMinutes: 990, isToday: true, isWeekend: false }
        ]
      },
      {
        projectId: 'wp-2008',
        projectName: '背部轻柔保健拔罐放松',
        // 仅提供拔罐/走罐，不含刮痧，用于验证搜索「刮痧」不会错误命中本项目
        primaryCategoryId: 'wellness_guasha_cupping',
        categoryIds: ['wellness_guasha_cupping'],
        searchAliases: ['背部拔罐', '拔罐', '走罐放松'],
        reviewStatus: 'approved',
        compliance: {
          nonMedicalStandardVerified: true,
          businessScopeMatched: true,
          businessScopeTags: ['中医养生保健服务（非医疗）', '保健拔罐']
        },
        institutionId: 'wi-songfeng',
        institutionName: '松风雅舍养生馆',
        storeId: 'ws-songfeng-qy',
        storeName: '青羊浣花溪店',
        city: '成都',
        district: '青羊区',
        address: '青羊区浣花北路 14 号',
        lat: 30.6608,
        lng: 104.0320,
        coverImageUrl: '../../assets/images/wellness/moxa-warmth.webp',
        durationMinutes: 35,
        priceType: 'reference',
        priceYuan: 98,
        serviceContent: '背部温和留罐与轻柔走罐舒缓，注重体感舒适与皮肤保护',
        serviceSteps: ['背部热敷放松（5分钟）', '背部轻柔走罐与留罐（25分钟）', '温巾擦拭歇息（5分钟）'],
        isMockData: true,
        slots: [
          { slotId: 'w-2008-1', dateKey: 'tomorrow', dateLabel: '明日', timeLabel: '15:00', remainingCount: 4, sortMinutes: 2340, isToday: false, isWeekend: false }
        ]
      },
      {
        // 合规拦截演示样本 1：含危险性技术词（牵引/扳法）与疗效宣传且未过审
        projectId: 'wp-blocked-9001',
        projectName: '颈椎牵引扳法强效理疗（拦截测试样本）',
        primaryCategoryId: 'wellness_tuina',
        categoryIds: ['wellness_tuina'],
        searchAliases: ['肩颈放松'],
        reviewStatus: 'pending_review',
        compliance: {
          nonMedicalStandardVerified: false,
          businessScopeMatched: false,
          businessScopeTags: []
        },
        institutionId: 'wi-blocked',
        institutionName: '测试待审门店',
        storeId: 'ws-blocked',
        storeName: '未审核门店',
        city: '成都',
        district: '武侯区',
        address: '武侯区测试地址',
        lat: 30.63,
        lng: 104.06,
        coverImageUrl: '../../assets/images/wellness/tuina-relax.webp',
        durationMinutes: 60,
        priceType: 'reference',
        priceYuan: 199,
        serviceContent: '采用牵引与扳法治疗颈椎病',
        serviceSteps: ['牵引', '扳法'],
        isMockData: true,
        slots: [
          { slotId: 'w-9001-1', dateKey: 'today', dateLabel: '今日', timeLabel: '14:00', remainingCount: 5, sortMinutes: 840, isToday: true, isWeekend: false }
        ]
      },
      {
        // 合规拦截演示样本 2：试图改标「其他项目」绕过艾灸非医疗规范审核（必须被内容审核拦截）
        projectId: 'wp-blocked-9002',
        projectName: '日常暖背艾灸体验（绕过分类拦截样本）',
        primaryCategoryId: 'wellness_other',
        categoryIds: ['wellness_other'],
        searchAliases: ['温和灸'],
        reviewStatus: 'approved',
        compliance: {
          nonMedicalStandardVerified: false,
          businessScopeMatched: true,
          businessScopeTags: ['一般养生咨询']
        },
        institutionId: 'wi-blocked-2',
        institutionName: '测试绕过门店',
        storeId: 'ws-blocked-2',
        storeName: '测试门店',
        city: '成都',
        district: '锦江区',
        address: '锦江区测试地址',
        lat: 30.65,
        lng: 104.08,
        coverImageUrl: '../../assets/images/wellness/moxa-warmth.webp',
        durationMinutes: 40,
        priceType: 'reference',
        priceYuan: 118,
        serviceContent: '以温和艾灸方式放松背部，归类到其他项目尝试绕过技术审核',
        serviceSteps: ['背部艾灸（40分钟）'],
        isMockData: true,
        slots: [
          { slotId: 'w-9002-1', dateKey: 'today', dateLabel: '今日', timeLabel: '15:00', remainingCount: 5, sortMinutes: 900, isToday: true, isWeekend: false }
        ]
      }
    ];
  }

  /* ================================================================
   * 七、正式接口钩子、防御性后置校验与统一查询实现
   * ================================================================ */
  var apiHooks = {
    fetchMedicalCatalog: null,
    fetchMedicalDoctors: null,
    fetchWellnessCatalog: null,
    fetchWellnessProjects: null,
    bookMedicalSlot: null,
    bookWellnessSlot: null
  };

  function configureApi(hooks) {
    if (!hooks || typeof hooks !== 'object') return;
    Object.keys(apiHooks).forEach(function (k) {
      if (typeof hooks[k] === 'function') apiHooks[k] = hooks[k];
      else if (hooks[k] === null) apiHooks[k] = null;
    });
  }

  function isThenable(val) {
    return Boolean(val && typeof val.then === 'function');
  }

  function getMedicalCatalog() {
    if (typeof apiHooks.fetchMedicalCatalog === 'function') return apiHooks.fetchMedicalCatalog();
    return getCatalogTree('medical');
  }

  function getWellnessCatalog() {
    if (typeof apiHooks.fetchWellnessCatalog === 'function') return apiHooks.fetchWellnessCatalog();
    return getCatalogTree('wellness');
  }

  /**
   * 规范化统一检索参数：
   * - 医疗域：支持 13 个活跃一级 + 60 个活跃二级（均使用稳定 ID）
   * - 养生域：仅使用 8 个单层活跃一级（directionId 始终为空）；兼容旧二级链接并可保留检索意图词
   * - 明确的新 categoryId 优先于冲突的旧参数；跨域/无效 ID 自动清除
   */
  function normalizeQueryParams(domain, raw) {
    var d = domain === 'wellness' ? 'wellness' : 'medical';
    var p = raw && typeof raw === 'object' ? raw : {};

    var city = p.city && CITIES.indexOf(p.city) !== -1 ? p.city : getSelectedCity();
    var district = p.district || '全部区域';
    var dateRange = normalizeDateRange(p.dateRange, Boolean(p.todayOnly));
    var allowedSorts = d === 'wellness' ? ['soonest', 'distance', 'price_asc'] : ['soonest', 'distance'];
    var sortBy = allowedSorts.indexOf(p.sortBy) !== -1 ? p.sortBy : 'soonest';
    var keyword = String(p.keyword || '').trim();

    if (d === 'wellness') {
      var rawCat = p.categoryId || (p.level1 && p.level1 !== '全部' ? p.level1 : '');
      var rawLegacyDir = p.directionId || (p.level2 && p.level2 !== '全部' ? p.level2 : '');

      var finalCatId = 'all';
      var inheritedIntent = '';
      var hasExplicitNewCat = false;

      if (rawCat && rawCat !== 'all') {
        var directActive = getCatalogItemById(rawCat, 'wellness');
        if (directActive && directActive.status === 'active' && directActive.parent_id === null) {
          finalCatId = directActive.id;
          hasExplicitNewCat = true;
        } else {
          var catRes = resolveLegacyId(rawCat, 'wellness');
          if ((catRes.status === 'active' || catRes.status === 'migrated') && catRes.targetId) {
            var cItem = getCatalogItemById(catRes.targetId, 'wellness');
            if (cItem && cItem.status === 'active' && cItem.parent_id === null) {
              finalCatId = cItem.id;
              if (catRes.searchIntent) inheritedIntent = catRes.searchIntent;
            }
          }
        }
      }

      // 仅在未传入冲突的新活跃 categoryId 时，兼容解析旧二级 directionId
      if (rawLegacyDir && rawLegacyDir !== 'all') {
        var dirRes = resolveLegacyId(rawLegacyDir, 'wellness');
        if ((dirRes.status === 'active' || dirRes.status === 'migrated') && dirRes.targetId) {
          var dTarget = getCatalogItemById(dirRes.targetId, 'wellness');
          if (dTarget && dTarget.status === 'active' && dTarget.parent_id === null) {
            if (!hasExplicitNewCat) {
              if (finalCatId === 'all') finalCatId = dTarget.id;
              if (finalCatId === dTarget.id && dirRes.searchIntent) {
                inheritedIntent = dirRes.searchIntent;
              }
            } else if (finalCatId === dTarget.id && dirRes.searchIntent) {
              inheritedIntent = dirRes.searchIntent;
            }
          }
        }
      }

      // 旧二级链接在没有新关键词时，保留精准项目检索词避免过度放宽结果
      if (!keyword && inheritedIntent) {
        keyword = inheritedIntent;
      }

      return {
        domain: 'wellness',
        city: city,
        categoryId: finalCatId,
        directionId: '',
        keyword: keyword,
        district: district,
        dateRange: dateRange,
        sortBy: sortBy
      };
    }

    // 医疗域参数规范化
    var catId = p.categoryId || '';
    var dirId = p.directionId || '';

    if (!catId && p.level1 && p.level1 !== '全部') {
      var m1 = resolveLegacyId(p.level1, 'medical');
      if (m1 && m1.targetId) catId = m1.targetId;
    }
    if (!dirId && p.level2 && p.level2 !== '全部') {
      var m2 = resolveLegacyId(p.level2, 'medical');
      if (m2 && m2.targetId) dirId = m2.targetId;
    }

    if (catId && catId !== 'all') {
      var mCatRes = resolveLegacyId(catId, 'medical');
      if (mCatRes.status === 'active' || mCatRes.status === 'migrated') {
        var resolvedObj = getCatalogItemById(mCatRes.targetId, 'medical');
        if (resolvedObj && resolvedObj.parent_id !== null) {
          if (!dirId) dirId = resolvedObj.id;
          catId = resolvedObj.parent_id;
        } else if (resolvedObj && resolvedObj.parent_id === null) {
          catId = resolvedObj.id;
        } else {
          catId = 'all';
        }
      } else {
        catId = 'all';
      }
    } else {
      catId = 'all';
    }

    if (dirId && dirId !== 'all') {
      var mDirRes = resolveLegacyId(dirId, 'medical');
      var dirObj = (mDirRes.status === 'active' || mDirRes.status === 'migrated')
        ? getCatalogItemById(mDirRes.targetId, 'medical')
        : null;
      if (dirObj && dirObj.status === 'active' && dirObj.parent_id !== null) {
        dirId = dirObj.id;
        if (catId === 'all') {
          catId = dirObj.parent_id;
        } else if (!directionBelongsToCategory(dirId, catId, 'medical')) {
          dirId = '';
        }
      } else {
        dirId = '';
      }
    } else {
      dirId = '';
    }

    return {
      domain: 'medical',
      city: city,
      categoryId: catId,
      directionId: dirId,
      keyword: keyword,
      district: district,
      dateRange: dateRange,
      sortBy: sortBy
    };
  }

  /**
   * 抽取单个执业点已审核且处于 active 的公开接诊方向（最多 6 项，不改原始排序）
   */
  function resolveApprovedSiteDirections(doctorId, site) {
    var rawList = Array.isArray(site.directions) ? site.directions : [];
    var seen = Object.create(null);
    var approved = [];

    rawList
      .filter(function (rel) {
        if (!rel) return false;
        if (rel.review_status !== 'approved') return false;
        if (rel.doctor_id && rel.doctor_id !== doctorId) return false;
        if (rel.practice_site_id && rel.practice_site_id !== site.siteId) return false;
        var item = getCatalogItemById(rel.direction_id, 'medical');
        return Boolean(item && item.status === 'active' && item.parent_id !== null);
      })
      .sort(function (a, b) {
        return (a.sort_order || 999) - (b.sort_order || 999);
      })
      .forEach(function (rel) {
        if (seen[rel.direction_id]) return;
        seen[rel.direction_id] = true;
        var item = getCatalogItemById(rel.direction_id, 'medical');
        approved.push({
          id: item.id,
          name: item.name,
          parent_id: item.parent_id,
          nav_category_ids: getDirectionNavCategoryIds(item),
          kind: item.kind,
          synonyms: getDirectionSynonyms(item.id, 'medical')
        });
      });

    return approved.slice(0, MAX_PUBLIC_DIRECTIONS_PER_SITE);
  }

  function tokenMatchesKeyword(keywordLower, token) {
    var t = String(token || '').toLowerCase();
    if (!keywordLower || !t) return false;
    if (t.indexOf(keywordLower) !== -1) return true;
    if (t.length >= 2 && keywordLower.indexOf(t) !== -1) return true;
    return false;
  }

  function matchKeywordInTokens(keywordLower, tokens) {
    if (!keywordLower) return true;
    for (var i = 0; i < tokens.length; i++) {
      if (tokenMatchesKeyword(keywordLower, tokens[i])) return true;
    }
    return false;
  }

  /**
   * 医疗卡片接诊方向展示排序（仅影响卡片展示顺序，不改原始顺序，不新增未审核方向）：
   * 1. 当前明确选择的二级方向
   * 2. 当前搜索关键词精确/直接命中的已审核方向名称
   * 3. 当前搜索关键词安全同义词命中的已审核方向
   * 4. 当前一级分类下的已审核方向
   * 5. 其他方向维持原排序
   * 若关键词仅命中医生姓名或机构名称，则不触发 2/3，维持原顺序
   */
  function sortDisplayDirections(publicDirs, params) {
    var kw = String((params && params.keyword) || '').trim().toLowerCase();
    var selectedDirId = (params && params.directionId) || '';
    var selectedCatId = (params && params.categoryId) || 'all';

    var scored = publicDirs.map(function (d, idx) {
      var rank = 6;
      if (selectedDirId && d.id === selectedDirId) {
        rank = 1;
      } else if (kw && tokenMatchesKeyword(kw, d.name)) {
        rank = 2;
      } else if (kw && d.synonyms.some(function (syn) { return String(syn || '').toLowerCase() === kw; })) {
        rank = 3;
      } else if (kw && d.synonyms.some(function (syn) { return tokenMatchesKeyword(kw, syn); })) {
        rank = 4;
      } else if (selectedCatId && selectedCatId !== 'all' && directionBelongsToCategory(d.id, selectedCatId, 'medical')) {
        rank = 5;
      }
      return { dir: d, rank: rank, idx: idx };
    });

    scored.sort(function (a, b) {
      if (a.rank !== b.rank) return a.rank - b.rank;
      return a.idx - b.idx;
    });

    return scored.map(function (s) { return s.dir.name; });
  }

  function sanitizeApiMedicalSite(site) {
    if (!site || typeof site !== 'object') return site;
    var feeInfo = resolveSiteFeeInfo(site);
    var slots = Array.isArray(site.slots)
      ? site.slots.map(function (sl) {
          var slFee = null;
          if (feeInfo.onlinePaymentEnabled && feeInfo.feeVerified) {
            if (sl && isValidNonNegativeFee(sl.consultationFeeYuan)) {
              slFee = Math.round(sl.consultationFeeYuan * 100) / 100;
            } else if (!feeInfo.isVariable && feeInfo.consultationFeeYuan !== null) {
              slFee = feeInfo.consultationFeeYuan;
            }
          }
          return Object.assign({}, sl, {
            resolvedFeeYuan: slFee,
            resolvedFeeText: slFee !== null
              ? (slFee === 0 ? '诊查费 ¥0（免诊查费）' : ('诊查费 ' + formatFeeAmount(slFee)))
              : ''
          });
        })
      : site.slots;
    return Object.assign({}, site, {
      onlinePaymentEnabled: feeInfo.onlinePaymentEnabled,
      feeVerified: feeInfo.feeVerified,
      consultationFeeYuan: feeInfo.consultationFeeYuan,
      showConsultationFee: Boolean(feeInfo.showFee),
      feeInfo: feeInfo,
      slots: slots
    });
  }

  /**
   * 防御性校验正式后端 API 返回结果（确保正式接口返回不会绕过域隔离、目录有效性、合规审核与医龄/诊查费核验规则）
   */
  function sanitizeFormalApiResponse(domain, rawRes, params) {
    if (!rawRes || typeof rawRes !== 'object') {
      return {
        ok: false,
        error: 'INVALID_API_RESPONSE',
        message: '服务数据返回格式异常，请稍后重试。',
        domain: domain,
        city: params.city,
        catalog: getCatalogTree(domain),
        items: [],
        doctors: [],
        projects: [],
        appliedParams: params,
        meta: { dataSource: 'api', isMockData: false }
      };
    }
    if (rawRes.ok === false) {
      return Object.assign({
        ok: false,
        domain: domain,
        city: params.city,
        catalog: getCatalogTree(domain),
        items: [],
        doctors: [],
        projects: [],
        appliedParams: params
      }, rawRes);
    }

    var sourceList = domain === 'wellness'
      ? (Array.isArray(rawRes.projects) ? rawRes.projects : (Array.isArray(rawRes.items) ? rawRes.items : []))
      : (Array.isArray(rawRes.doctors) ? rawRes.doctors : (Array.isArray(rawRes.items) ? rawRes.items : []));

    var filtered = [];
    if (domain === 'wellness') {
      filtered = sourceList.filter(function (proj) {
        if (!proj || typeof proj !== 'object') return false;
        if (proj.domain && proj.domain !== 'wellness') return false;
        if (proj.doctorId && !proj.projectId) return false;
        return validateWellnessCompliance(proj).pass;
      });
      return {
        ok: true,
        domain: 'wellness',
        city: rawRes.city || params.city,
        catalog: Array.isArray(rawRes.catalog) && rawRes.catalog.length ? rawRes.catalog : getCatalogTree('wellness'),
        items: filtered,
        projects: filtered,
        appliedParams: params,
        meta: Object.assign({ dataSource: 'api', isMockData: false }, rawRes.meta || {})
      };
    }

    filtered = sourceList.filter(function (doc) {
      if (!doc || typeof doc !== 'object') return false;
      if (doc.domain && doc.domain !== 'medical') return false;
      if (doc.projectId && !doc.doctorId) return false;
      if (doc.primarySite && Array.isArray(doc.primarySite.directions)) {
        var validDirs = resolveApprovedSiteDirections(doc.doctorId, doc.primarySite);
        if (!validDirs.length) return false;
        doc.publicDirections = validDirs;
        doc.publicDirectionNames = validDirs.map(function (d) { return d.name; });
        doc.displayDirectionNames = sortDisplayDirections(validDirs, params);
      } else if (!Array.isArray(doc.publicDirectionNames) || !doc.publicDirectionNames.length) {
        return false;
      } else if (!Array.isArray(doc.displayDirectionNames)) {
        doc.displayDirectionNames = doc.publicDirectionNames.slice(0, MAX_PUBLIC_DIRECTIONS_PER_SITE);
      }

      // 防御性清洗可选医龄与执业点诊查费（绝不信任未核验或营销性字段）
      var expInfo = resolveExperienceInfo(doc);
      if ('experienceLabel' in doc) delete doc.experienceLabel;
      doc.experienceYears = expInfo.experienceYears;
      doc.experienceVerified = expInfo.experienceVerified;
      doc.experienceText = expInfo.experienceText;

      if (doc.primarySite) {
        doc.primarySite = sanitizeApiMedicalSite(doc.primarySite);
        doc.feeInfo = doc.primarySite.feeInfo;
      }
      if (Array.isArray(doc.matchedSites)) {
        doc.matchedSites = doc.matchedSites.map(sanitizeApiMedicalSite);
      }
      if (Array.isArray(doc.allSites)) {
        doc.allSites = doc.allSites.map(sanitizeApiMedicalSite);
      }
      return true;
    });

    return {
      ok: true,
      domain: 'medical',
      city: rawRes.city || params.city,
      catalog: Array.isArray(rawRes.catalog) && rawRes.catalog.length ? rawRes.catalog : getCatalogTree('medical'),
      items: filtered,
      doctors: filtered,
      appliedParams: params,
      meta: Object.assign({ dataSource: 'api', isMockData: false }, rawRes.meta || {})
    };
  }

  function hydrateMedicalSite(doc, rawSite, loc, dateRange, params) {
    var isLocGranted = loc.status === 'granted' && loc.coords;
    var publicDirs = resolveApprovedSiteDirections(doc.doctorId, rawSite);
    var baseSlots = hydrateSlots(rawSite.slots);
    var feeInfo = resolveSiteFeeInfo(Object.assign({}, rawSite, { slots: baseSlots }));
    var slots = baseSlots.map(function (sl) {
      var slFee = null;
      if (feeInfo.onlinePaymentEnabled && feeInfo.feeVerified) {
        if (isValidNonNegativeFee(sl.consultationFeeYuan)) {
          slFee = Math.round(sl.consultationFeeYuan * 100) / 100;
        } else if (!feeInfo.isVariable && feeInfo.consultationFeeYuan !== null) {
          slFee = feeInfo.consultationFeeYuan;
        }
      }
      return Object.assign({}, sl, {
        resolvedFeeYuan: slFee,
        resolvedFeeText: slFee !== null
          ? (slFee === 0 ? '诊查费 ¥0（免诊查费）' : ('诊查费 ' + formatFeeAmount(slFee)))
          : ''
      });
    });
    var distKm = isLocGranted ? calcDistanceKm(loc.coords.lat, loc.coords.lng, rawSite.lat, rawSite.lng) : null;
    var nearest = getNearestSlot(slots, dateRange);
    var displayNames = sortDisplayDirections(publicDirs, params);

    return Object.assign({}, rawSite, {
      approvedDirections: publicDirs,
      approvedDirectionIds: publicDirs.map(function (d) { return d.id; }),
      publicDirectionNames: publicDirs.map(function (d) { return d.name; }),
      displayDirectionNames: displayNames,
      onlinePaymentEnabled: feeInfo.onlinePaymentEnabled,
      feeVerified: feeInfo.feeVerified,
      consultationFeeYuan: feeInfo.consultationFeeYuan,
      showConsultationFee: Boolean(feeInfo.showFee),
      feeInfo: feeInfo,
      slots: slots,
      distanceKm: distKm,
      distanceText: distKm !== null ? formatDistance(distKm) : '',
      nearestSlot: nearest,
      nearestSlotText: formatNearestSlot(nearest, '近期暂无可约号源'),
      hasBookableSlots: Boolean(nearest),
      isFilteredRangeFull: false
    });
  }

  function siteMatchesMedicalParams(doc, site, params) {
    if (!site || !site.approvedDirections || !site.approvedDirections.length) return false;

    if (params.directionId) {
      if (site.approvedDirectionIds.indexOf(params.directionId) === -1) return false;
      if (params.categoryId !== 'all' && !directionBelongsToCategory(params.directionId, params.categoryId, 'medical')) {
        return false;
      }
    } else if (params.categoryId !== 'all') {
      var hasCatMatch = site.approvedDirections.some(function (d) {
        return directionBelongsToCategory(d.id, params.categoryId, 'medical');
      });
      if (!hasCatMatch) return false;
    }

    if (params.district !== '全部区域' && site.district !== params.district) return false;
    if (params.dateRange !== 'all' && !site.nearestSlot) return false;

    var keywordLower = String(params.keyword || '').trim().toLowerCase();
    if (keywordLower) {
      var tokens = [doc.name, doc.title, site.institutionName, site.district];
      site.approvedDirections.forEach(function (d) {
        tokens.push(d.name);
        var parentCat = getCatalogItemById(d.parent_id, 'medical');
        if (parentCat) tokens.push(parentCat.name);
        d.synonyms.forEach(function (syn) { tokens.push(syn); });
      });
      if (!matchKeywordInTokens(keywordLower, tokens)) return false;
    }

    return true;
  }

  function sortMedicalSites(sites, sortBy, isLocGranted) {
    return sites.slice().sort(function (a, b) {
      if (sortBy === 'distance' && isLocGranted) {
        var da = a.distanceKm !== null ? a.distanceKm : 99999;
        var db = b.distanceKm !== null ? b.distanceKm : 99999;
        if (da !== db) return da - db;
      }
      var ma = a.nearestSlot ? a.nearestSlot.sortMinutes : 9999999;
      var mb = b.nearestSlot ? b.nearestSlot.sortMinutes : 9999999;
      return ma - mb;
    });
  }

  /**
   * 查询中医·治未病医生列表
   */
  function queryMedical(rawParams) {
    var catHealth = getCatalogStatus('medical');
    var params = normalizeQueryParams('medical', rawParams);

    if (!catHealth.ok) {
      return {
        ok: false,
        error: catHealth.error,
        message: catHealth.message,
        domain: 'medical',
        city: params.city,
        catalog: [],
        items: [],
        doctors: [],
        appliedParams: params,
        meta: { dataSource: 'error', isMockData: false }
      };
    }

    if (typeof apiHooks.fetchMedicalDoctors === 'function') {
      try {
        var hookOut = apiHooks.fetchMedicalDoctors(params);
        if (isThenable(hookOut)) {
          return hookOut.then(function (resolved) {
            return sanitizeFormalApiResponse('medical', resolved, params);
          }).catch(function (err) {
            return {
              ok: false,
              error: 'API_REQUEST_FAILED',
              message: (err && err.message) ? err.message : '服务数据加载失败，请稍后重试。',
              domain: 'medical',
              city: params.city,
              catalog: getCatalogTree('medical'),
              items: [],
              doctors: [],
              appliedParams: params,
              meta: { dataSource: 'api', isMockData: false }
            };
          });
        }
        return sanitizeFormalApiResponse('medical', hookOut, params);
      } catch (err) {
        return {
          ok: false,
          error: 'API_REQUEST_FAILED',
          message: (err && err.message) ? err.message : '服务数据加载失败，请稍后重试。',
          domain: 'medical',
          city: params.city,
          catalog: getCatalogTree('medical'),
          items: [],
          doctors: [],
          appliedParams: params,
          meta: { dataSource: 'api', isMockData: false }
        };
      }
    }

    var loc = getLocationState();
    var isLocGranted = loc.status === 'granted' && loc.coords;
    var supportsMultiSite = rawParams && rawParams.supportsMultiSiteAggregation === false ? false : true;

    var catalog = getMedicalCatalog();
    var rawDocs = buildMockDoctors();
    var results = [];

    rawDocs.forEach(function (doc) {
      var citySites = (doc.practiceSites || [])
        .filter(function (s) { return s.city === params.city; })
        .map(function (s) { return hydrateMedicalSite(doc, s, loc, params.dateRange, params); });

      var matchedSites = citySites.filter(function (site) {
        return siteMatchesMedicalParams(doc, site, params);
      });

      if (!matchedSites.length) return;

      if (!doc.doctorId || !supportsMultiSite) {
        var expInfoSingle = resolveExperienceInfo(doc);
        matchedSites.forEach(function (site) {
          results.push({
            recordKey: (doc.doctorId || 'anon') + '::' + site.siteId,
            doctorId: doc.doctorId || null,
            domain: 'medical',
            name: doc.name,
            title: doc.title,
            avatarUrl: doc.avatarUrl || '',
            experienceYears: expInfoSingle.experienceYears,
            experienceVerified: expInfoSingle.experienceVerified,
            experienceText: expInfoSingle.experienceText,
            bio: doc.bio || '',
            primarySite: site,
            matchedSites: [site],
            allSites: [site],
            otherSitesCount: 0,
            feeInfo: site.feeInfo,
            publicDirections: site.approvedDirections,
            publicDirectionNames: site.publicDirectionNames,
            displayDirectionNames: site.displayDirectionNames,
            nearestSlot: site.nearestSlot,
            nearestSlotText: site.nearestSlotText,
            hasBookableSlots: site.hasBookableSlots,
            isFilteredRangeFull: false,
            sortDistanceKm: site.distanceKm,
            sortMinutes: site.nearestSlot ? site.nearestSlot.sortMinutes : 9999999,
            isMockData: Boolean(doc.isMockData)
          });
        });
        return;
      }

      matchedSites = sortMedicalSites(matchedSites, params.sortBy, isLocGranted);

      var expInfo = resolveExperienceInfo(doc);
      var primarySite = matchedSites[0];
      results.push({
        recordKey: doc.doctorId,
        doctorId: doc.doctorId,
        domain: 'medical',
        name: doc.name,
        title: doc.title,
        avatarUrl: doc.avatarUrl || '',
        experienceYears: expInfo.experienceYears,
        experienceVerified: expInfo.experienceVerified,
        experienceText: expInfo.experienceText,
        bio: doc.bio || '',
        primarySite: primarySite,
        matchedSites: matchedSites,
        allSites: citySites,
        otherSitesCount: Math.max(0, citySites.length - 1),
        feeInfo: primarySite.feeInfo,
        publicDirections: primarySite.approvedDirections,
        publicDirectionNames: primarySite.publicDirectionNames,
        displayDirectionNames: primarySite.displayDirectionNames,
        nearestSlot: primarySite.nearestSlot,
        nearestSlotText: primarySite.nearestSlotText,
        hasBookableSlots: primarySite.hasBookableSlots,
        isFilteredRangeFull: false,
        sortDistanceKm: primarySite.distanceKm,
        sortMinutes: primarySite.nearestSlot ? primarySite.nearestSlot.sortMinutes : 9999999,
        isMockData: Boolean(doc.isMockData)
      });
    });

    results.sort(function (a, b) {
      if (params.sortBy === 'distance' && isLocGranted) {
        var da = a.sortDistanceKm !== null ? a.sortDistanceKm : 99999;
        var db = b.sortDistanceKm !== null ? b.sortDistanceKm : 99999;
        if (da !== db) return da - db;
      }
      if (a.hasBookableSlots !== b.hasBookableSlots) return a.hasBookableSlots ? -1 : 1;
      return a.sortMinutes - b.sortMinutes;
    });

    return {
      ok: true,
      domain: 'medical',
      city: params.city,
      catalog: catalog,
      items: results,
      doctors: results,
      appliedParams: params,
      meta: {
        catalogVersion: bundle.catalog ? bundle.catalog.version : '2.3.0',
        dataSource: 'mock',
        isMockData: true,
        locationStatus: loc.status,
        nonDiagnosticNotice: '口语搜索词仅用于匹配医生接诊方向，不作为疾病诊断依据。'
      }
    };
  }

  /**
   * 医生详情页读取全量执业点最新号源（不影响列表局部刷新规则）
   */
  function getSingleMedicalDoctor(recordKey, params) {
    var norm = normalizeQueryParams('medical', Object.assign({}, params || {}, { dateRange: 'all' }));
    var loc = getLocationState();
    var rawDocs = buildMockDoctors();
    var doc = rawDocs.find(function (d) { return d.doctorId === recordKey; });
    if (!doc) return null;

    var citySites = (doc.practiceSites || [])
      .filter(function (s) { return s.city === norm.city; })
      .map(function (s) { return hydrateMedicalSite(doc, s, loc, 'all', norm); });
    if (!citySites.length) return null;

    var expInfo = resolveExperienceInfo(doc);
    var primary = citySites[0];
    return {
      recordKey: doc.doctorId,
      doctorId: doc.doctorId,
      domain: 'medical',
      name: doc.name,
      title: doc.title,
      avatarUrl: doc.avatarUrl || '',
      experienceYears: expInfo.experienceYears,
      experienceVerified: expInfo.experienceVerified,
      experienceText: expInfo.experienceText,
      bio: doc.bio || '',
      primarySite: primary,
      matchedSites: citySites,
      allSites: citySites,
      otherSitesCount: Math.max(0, citySites.length - 1),
      feeInfo: primary.feeInfo,
      publicDirections: primary.approvedDirections,
      publicDirectionNames: primary.publicDirectionNames,
      displayDirectionNames: primary.displayDirectionNames,
      nearestSlot: primary.nearestSlot,
      nearestSlotText: primary.nearestSlotText,
      hasBookableSlots: primary.hasBookableSlots,
      isFilteredRangeFull: false
    };
  }

  /**
   * 预约返回单卡局部刷新（V2.1 P0）：
   * - 严禁放宽 dateRange 用其他日期号源冒充当前时间筛选有号
   * - 严禁把另一执业点号源错误归属至原执业点
   * - 若原医生/执业点下线或无有效审核方向，返回 status: 'removed' 立即移除卡片
   */
  function refreshMedicalDoctorForCard(recordKey, originalSiteId, rawParams) {
    var params = normalizeQueryParams('medical', rawParams);
    var loc = getLocationState();
    var rawDocs = buildMockDoctors();
    var doc = rawDocs.find(function (d) { return d.doctorId === recordKey; });
    if (!doc) return { status: 'removed', item: null };

    var citySites = (doc.practiceSites || [])
      .filter(function (s) { return s.city === params.city; })
      .map(function (s) { return hydrateMedicalSite(doc, s, loc, params.dateRange, params); });

    var targetSite = citySites.find(function (s) { return s.siteId === originalSiteId; });
    if (!targetSite || !targetSite.approvedDirections.length) {
      return { status: 'removed', item: null };
    }

    var strictDate = params.dateRange !== 'all';
    var isLocGranted = loc.status === 'granted' && loc.coords;
    var isFilteredFull = strictDate && !targetSite.nearestSlot;
    if (isFilteredFull) {
      targetSite = Object.assign({}, targetSite, {
        hasBookableSlots: false,
        isFilteredRangeFull: true,
        nearestSlot: null,
        nearestSlotText: '当前筛选时段已约满'
      });
    }

    // 保留同医生下其他仍符合当前筛选条件的有效执业点，绝不混入不符合筛选条件的执业点
    var otherMatched = citySites.filter(function (s) {
      if (s.siteId === targetSite.siteId) return false;
      return siteMatchesMedicalParams(doc, s, params);
    });
    var refreshedMatchedSites = sortMedicalSites([targetSite].concat(otherMatched), params.sortBy, isLocGranted);

    var expInfo = resolveExperienceInfo(doc);
    var item = {
      recordKey: doc.doctorId,
      doctorId: doc.doctorId,
      domain: 'medical',
      name: doc.name,
      title: doc.title,
      avatarUrl: doc.avatarUrl || '',
      experienceYears: expInfo.experienceYears,
      experienceVerified: expInfo.experienceVerified,
      experienceText: expInfo.experienceText,
      bio: doc.bio || '',
      primarySite: targetSite,
      matchedSites: refreshedMatchedSites,
      allSites: citySites,
      otherSitesCount: Math.max(0, citySites.length - 1),
      feeInfo: targetSite.feeInfo,
      publicDirections: targetSite.approvedDirections,
      publicDirectionNames: targetSite.publicDirectionNames,
      displayDirectionNames: targetSite.displayDirectionNames,
      nearestSlot: targetSite.nearestSlot,
      nearestSlotText: targetSite.nearestSlotText,
      hasBookableSlots: targetSite.hasBookableSlots,
      isFilteredRangeFull: isFilteredFull,
      sortDistanceKm: targetSite.distanceKm,
      sortMinutes: targetSite.nearestSlot ? targetSite.nearestSlot.sortMinutes : 9999999,
      isMockData: Boolean(doc.isMockData)
    };

    return { status: isFilteredFull ? 'filtered_full' : 'ok', item: item };
  }

  function hydrateWellnessProject(proj, loc, dateRange) {
    var isLocGranted = loc.status === 'granted' && loc.coords;
    var slots = hydrateSlots(proj.slots);
    var nearest = getNearestSlot(slots, dateRange);
    var distKm = isLocGranted ? calcDistanceKm(loc.coords.lat, loc.coords.lng, proj.lat, proj.lng) : null;
    var catIds = Array.isArray(proj.categoryIds) && proj.categoryIds.length
      ? proj.categoryIds.slice()
      : (proj.primaryCategoryId ? [proj.primaryCategoryId] : []);

    return Object.assign({}, proj, {
      domain: 'wellness',
      categoryIds: catIds,
      categoryNames: catIds.map(function (id) { return getCatalogDisplayName(id, 'wellness'); }),
      slots: slots,
      distanceKm: distKm,
      distanceText: distKm !== null ? formatDistance(distKm) : '',
      nearestSlot: nearest,
      nearestSlotText: formatNearestSlot(nearest, '近期暂无可约时段'),
      hasBookableSlots: Boolean(nearest),
      isFilteredRangeFull: false,
      sortMinutes: nearest ? nearest.sortMinutes : 9999999
    });
  }

  /**
   * 养生项目级精准关键词匹配（V2.1 P0）：
   * - 细粒度服务词（如肩颈、腰背、泡脚、足浴、刮痧、拔罐、开背、温和灸、八段锦）仅匹配项目实际名称、描述、门店、行政区或项目级 searchAliases
   * - 一级分类名与通用大类词仅按精确相等匹配，杜绝搜索「刮痧」命中仅做拔罐的项目、搜索「泡脚」命中仅做足部按摩的项目
   */
  function wellnessProjectMatchesKeyword(proj, keywordLower) {
    if (!keywordLower) return true;

    var projectTokens = [
      proj.projectName,
      proj.institutionName,
      proj.storeName,
      proj.district,
      proj.serviceContent
    ].concat(Array.isArray(proj.searchAliases) ? proj.searchAliases : []);

    if (matchKeywordInTokens(keywordLower, projectTokens)) {
      return true;
    }

    // 仅当用户输入与所属活跃一级分类名或大类通用同义词完全相等时，匹配该大类下全部项目
    var catIds = Array.isArray(proj.categoryIds) ? proj.categoryIds : [];
    for (var i = 0; i < catIds.length; i++) {
      var cat = getCatalogItemById(catIds[i], 'wellness');
      if (!cat || cat.status !== 'active') continue;
      if (String(cat.name || '').toLowerCase() === keywordLower) return true;
      var broadSyns = (cat.synonyms || []).map(function (s) { return String(s || '').toLowerCase(); });
      if (broadSyns.indexOf(keywordLower) !== -1) return true;
    }

    return false;
  }

  /**
   * 查询养生保健项目列表（单层 8 活跃分类 + 项目级精准搜索 + 强非医疗合规过滤）
   */
  function queryWellness(rawParams) {
    var catHealth = getCatalogStatus('wellness');
    var params = normalizeQueryParams('wellness', rawParams);

    if (!catHealth.ok) {
      return {
        ok: false,
        error: catHealth.error,
        message: catHealth.message,
        domain: 'wellness',
        city: params.city,
        catalog: [],
        items: [],
        projects: [],
        appliedParams: params,
        meta: { dataSource: 'error', isMockData: false }
      };
    }

    if (typeof apiHooks.fetchWellnessProjects === 'function') {
      try {
        var hookOut = apiHooks.fetchWellnessProjects(params);
        if (isThenable(hookOut)) {
          return hookOut.then(function (resolved) {
            return sanitizeFormalApiResponse('wellness', resolved, params);
          }).catch(function (err) {
            return {
              ok: false,
              error: 'API_REQUEST_FAILED',
              message: (err && err.message) ? err.message : '服务数据加载失败，请稍后重试。',
              domain: 'wellness',
              city: params.city,
              catalog: getCatalogTree('wellness'),
              items: [],
              projects: [],
              appliedParams: params,
              meta: { dataSource: 'api', isMockData: false }
            };
          });
        }
        return sanitizeFormalApiResponse('wellness', hookOut, params);
      } catch (err) {
        return {
          ok: false,
          error: 'API_REQUEST_FAILED',
          message: (err && err.message) ? err.message : '服务数据加载失败，请稍后重试。',
          domain: 'wellness',
          city: params.city,
          catalog: getCatalogTree('wellness'),
          items: [],
          projects: [],
          appliedParams: params,
          meta: { dataSource: 'api', isMockData: false }
        };
      }
    }

    var loc = getLocationState();
    var isLocGranted = loc.status === 'granted' && loc.coords;
    var keywordLower = params.keyword.toLowerCase();
    var strictDate = params.dateRange !== 'all';

    var catalog = getWellnessCatalog();
    var rawProjects = buildMockWellnessProjects();

    // 按 projectId 唯一去重，不同门店的独立可预约项目（不同 projectId / storeId）互不误合并
    var seenIds = Object.create(null);
    var results = [];

    rawProjects.forEach(function (proj) {
      if (proj.city !== params.city) return;
      var uniqueKey = proj.projectId + '::' + (proj.storeId || '');
      if (seenIds[uniqueKey]) return;

      var complianceCheck = validateWellnessCompliance(proj);
      if (!complianceCheck.pass) return;

      var catIds = Array.isArray(proj.categoryIds) && proj.categoryIds.length
        ? proj.categoryIds
        : [proj.primaryCategoryId];

      if (params.categoryId !== 'all' && catIds.indexOf(params.categoryId) === -1) return;
      if (params.district !== '全部区域' && proj.district !== params.district) return;
      if (!wellnessProjectMatchesKeyword(proj, keywordLower)) return;

      var hydrated = hydrateWellnessProject(proj, loc, params.dateRange);
      if (strictDate && !hydrated.nearestSlot) return;

      seenIds[uniqueKey] = true;
      results.push(hydrated);
    });

    results.sort(function (a, b) {
      if (params.sortBy === 'distance' && isLocGranted) {
        var da = a.distanceKm !== null ? a.distanceKm : 99999;
        var db = b.distanceKm !== null ? b.distanceKm : 99999;
        if (da !== db) return da - db;
      }
      if (params.sortBy === 'price_asc') {
        var pa = (typeof a.priceYuan === 'number' && a.priceYuan > 0) ? a.priceYuan : 999999;
        var pb = (typeof b.priceYuan === 'number' && b.priceYuan > 0) ? b.priceYuan : 999999;
        if (pa !== pb) return pa - pb;
      }
      if (a.hasBookableSlots !== b.hasBookableSlots) return a.hasBookableSlots ? -1 : 1;
      return a.sortMinutes - b.sortMinutes;
    });

    return {
      ok: true,
      domain: 'wellness',
      city: params.city,
      catalog: catalog,
      items: results,
      projects: results,
      appliedParams: params,
      meta: {
        catalogVersion: bundle.catalog ? bundle.catalog.version : '2.3.0',
        dataSource: 'mock',
        isMockData: true,
        locationStatus: loc.status
      }
    };
  }

  function getSingleWellnessProject(projectId, params) {
    var norm = normalizeQueryParams('wellness', Object.assign({}, params || {}, { dateRange: 'all' }));
    var loc = getLocationState();
    var raw = buildMockWellnessProjects().find(function (p) {
      return p.projectId === projectId && p.city === norm.city;
    });
    if (!raw || !validateWellnessCompliance(raw).pass) return null;
    return hydrateWellnessProject(raw, loc, 'all');
  }

  /**
   * 养生预约返回单卡局部刷新（V2.1 P0）：
   * - 严禁放宽 dateRange 冒充有号；最后时段约满显示「当前筛选时段已约满」
   * - 若项目下线或审核撤销，返回 status: 'removed' 立即移除卡片
   */
  function refreshWellnessProjectForCard(projectId, rawParams) {
    var params = normalizeQueryParams('wellness', rawParams);
    var loc = getLocationState();
    var raw = buildMockWellnessProjects().find(function (p) {
      return p.projectId === projectId && p.city === params.city;
    });
    if (!raw || !validateWellnessCompliance(raw).pass) {
      return { status: 'removed', item: null };
    }

    var hydrated = hydrateWellnessProject(raw, loc, params.dateRange);
    var strictDate = params.dateRange !== 'all';
    var isFilteredFull = strictDate && !hydrated.nearestSlot;
    if (isFilteredFull) {
      hydrated = Object.assign({}, hydrated, {
        hasBookableSlots: false,
        isFilteredRangeFull: true,
        nearestSlot: null,
        nearestSlotText: '当前筛选时段已约满'
      });
    }

    return { status: isFilteredFull ? 'filtered_full' : 'ok', item: hydrated };
  }

  function queryServices(params) {
    var domain = params && params.domain === 'wellness' ? 'wellness' : 'medical';
    return domain === 'wellness' ? queryWellness(params) : queryMedical(params);
  }

  /**
   * 预约时段（正式接口失败时绝不虚假扣减号源）
   */
  function bookSlot(domain, slotId, currentRemaining) {
    var hook = domain === 'wellness' ? apiHooks.bookWellnessSlot : apiHooks.bookMedicalSlot;
    if (typeof hook === 'function') {
      try {
        var res = hook(slotId);
        if (isThenable(res)) {
          return res.catch(function (err) {
            return { ok: false, error: 'BOOKING_FAILED', message: (err && err.message) || '预约失败，请稍后重试' };
          });
        }
        return res && typeof res === 'object' ? res : { ok: false, error: 'INVALID_BOOKING_RESPONSE' };
      } catch (err) {
        return { ok: false, error: 'BOOKING_FAILED', message: (err && err.message) || '预约失败，请稍后重试' };
      }
    }
    var remaining = consumeSlot(slotId, currentRemaining);
    return { ok: true, isMockData: true, domain: domain, slotId: slotId, remainingCount: remaining };
  }

  var api = {
    VERSION: '2.3.0',
    CITIES: CITIES,
    MAX_PUBLIC_DIRECTIONS_PER_SITE: MAX_PUBLIC_DIRECTIONS_PER_SITE,
    UNIFIED_CATALOG_ITEMS: UNIFIED_CATALOG_ITEMS,
    LEGACY_MIGRATION: LEGACY_MIGRATION,
    SEARCH_SYNONYMS: SEARCH_SYNONYMS,
    configureApi: configureApi,
    getCatalogStatus: getCatalogStatus,
    validateMigrationChains: validateMigrationChains,
    resolveExperienceInfo: resolveExperienceInfo,
    resolveSiteFeeInfo: resolveSiteFeeInfo,
    getSelectedCity: getSelectedCity,
    setSelectedCity: setSelectedCity,
    getCityDistricts: getCityDistricts,
    getLocationState: getLocationState,
    grantMockLocation: grantMockLocation,
    denyLocation: denyLocation,
    resetLocationState: resetLocationState,
    getCatalogTree: getCatalogTree,
    getMedicalCatalog: getMedicalCatalog,
    getWellnessCatalog: getWellnessCatalog,
    getCatalogItemById: getCatalogItemById,
    getCatalogDisplayName: getCatalogDisplayName,
    getDirectionSynonyms: getDirectionSynonyms,
    directionBelongsToCategory: directionBelongsToCategory,
    resolveLegacyId: resolveLegacyId,
    resolveHistoricalAppointment: resolveHistoricalAppointment,
    submitCandidateDirection: submitCandidateDirection,
    getCandidateDirections: getCandidateDirections,
    validateWellnessCompliance: validateWellnessCompliance,
    normalizeQueryParams: normalizeQueryParams,
    queryServices: queryServices,
    queryMedical: queryMedical,
    getSingleMedicalDoctor: getSingleMedicalDoctor,
    refreshMedicalDoctorForCard: refreshMedicalDoctorForCard,
    queryWellness: queryWellness,
    getSingleWellnessProject: getSingleWellnessProject,
    refreshWellnessProjectForCard: refreshWellnessProjectForCard,
    bookSlot: bookSlot,
    clearSlotOverrides: clearSlotOverrides
  };

  global.BYKYDataAdapter = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);

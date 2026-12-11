/* 百医可依 · 民族医统一配置数据源（V2.0）
 * 首页 8 项与民族医专题页 11 项、机构筛选页、机构入驻页共用本唯一数据源。
 * 注：当前为独立 HTML 演示原型数据层；正式上线须接入真实后端民族医分类库、医疗机构资质核验库与自助入驻审核接口。
 */
(function (global) {
  'use strict';

  var CATEGORIES = [
    {
      id: 'tibetan',
      categoryName: '藏医',
      displayName: '藏医',
      wordmarkFile: 'tibetan-wordmark.webp',
      wordmarkWidth: 244,
      wordmarkHeight: 121,
      opticalWidthHome: 50,
      opticalWidthTopic: 62,
      showOnHome: true,
      order: 1,
      backendStatus: 'prototype_mapped',
      filterMapping: { domain: 'ethnic_medicine', queryKey: 'tibetan', formalCategory: '藏医', prototypeOnly: true }
    },
    {
      id: 'mongolian',
      categoryName: '蒙医',
      displayName: '蒙医',
      wordmarkFile: 'mongolian-wordmark.webp',
      wordmarkWidth: 244,
      wordmarkHeight: 129,
      opticalWidthHome: 48,
      opticalWidthTopic: 59.5,
      showOnHome: true,
      order: 2,
      backendStatus: 'prototype_mapped',
      filterMapping: { domain: 'ethnic_medicine', queryKey: 'mongolian', formalCategory: '蒙医', prototypeOnly: true }
    },
    {
      id: 'miao',
      categoryName: '苗医',
      displayName: '苗医',
      wordmarkFile: 'miao-wordmark.webp',
      wordmarkWidth: 244,
      wordmarkHeight: 120,
      opticalWidthHome: 47.5,
      opticalWidthTopic: 59,
      showOnHome: true,
      order: 3,
      backendStatus: 'prototype_mapped',
      filterMapping: { domain: 'ethnic_medicine', queryKey: 'miao', formalCategory: '苗医', prototypeOnly: true }
    },
    {
      id: 'zhuang',
      categoryName: '壮医',
      displayName: '壮医',
      wordmarkFile: 'zhuang-wordmark.webp',
      wordmarkWidth: 244,
      wordmarkHeight: 112,
      opticalWidthHome: 49.5,
      opticalWidthTopic: 61.5,
      showOnHome: true,
      order: 4,
      backendStatus: 'prototype_mapped',
      filterMapping: { domain: 'ethnic_medicine', queryKey: 'zhuang', formalCategory: '壮医', prototypeOnly: true }
    },
    {
      id: 'uyghur',
      categoryName: '维吾尔医',
      displayName: '维医',
      wordmarkFile: 'uyghur-wordmark.webp',
      wordmarkWidth: 244,
      wordmarkHeight: 109,
      opticalWidthHome: 51.5,
      opticalWidthTopic: 63.5,
      showOnHome: true,
      order: 5,
      backendStatus: 'prototype_mapped',
      filterMapping: { domain: 'ethnic_medicine', queryKey: 'uyghur', formalCategory: '维吾尔医', prototypeOnly: true }
    },
    {
      id: 'dai',
      categoryName: '傣医',
      displayName: '傣医',
      wordmarkFile: 'dai-wordmark.webp',
      wordmarkWidth: 244,
      wordmarkHeight: 112,
      opticalWidthHome: 52,
      opticalWidthTopic: 64.5,
      showOnHome: true,
      order: 6,
      backendStatus: 'prototype_mapped',
      filterMapping: { domain: 'ethnic_medicine', queryKey: 'dai', formalCategory: '傣医', prototypeOnly: true }
    },
    {
      id: 'yao',
      categoryName: '瑶医',
      displayName: '瑶医',
      wordmarkFile: 'yao-wordmark.webp',
      wordmarkWidth: 244,
      wordmarkHeight: 115,
      opticalWidthHome: 49.5,
      opticalWidthTopic: 61,
      showOnHome: true,
      order: 7,
      backendStatus: 'prototype_mapped',
      filterMapping: { domain: 'ethnic_medicine', queryKey: 'yao', formalCategory: '瑶医', prototypeOnly: true }
    },
    {
      id: 'hui',
      categoryName: '回医',
      displayName: '回医',
      wordmarkFile: 'hui-wordmark.webp',
      wordmarkWidth: 244,
      wordmarkHeight: 116,
      opticalWidthHome: 47.5,
      opticalWidthTopic: 59,
      showOnHome: true,
      order: 8,
      backendStatus: 'prototype_mapped',
      filterMapping: { domain: 'ethnic_medicine', queryKey: 'hui', formalCategory: '回医', prototypeOnly: true }
    },
    {
      id: 'korean',
      categoryName: '朝医',
      displayName: '朝医',
      wordmarkFile: 'korean-wordmark.webp',
      wordmarkWidth: 244,
      wordmarkHeight: 123,
      opticalWidthHome: 48.5,
      opticalWidthTopic: 60,
      showOnHome: false,
      order: 9,
      backendStatus: 'backend_unsupported',
      filterMapping: { domain: 'ethnic_medicine', queryKey: 'korean', formalCategory: '朝医', prototypeOnly: true }
    },
    {
      id: 'qiang',
      categoryName: '羌医',
      displayName: '羌医',
      wordmarkFile: 'qiang-wordmark.webp',
      wordmarkWidth: 244,
      wordmarkHeight: 116,
      opticalWidthHome: 51,
      opticalWidthTopic: 63.5,
      showOnHome: false,
      order: 10,
      backendStatus: 'backend_unsupported',
      filterMapping: { domain: 'ethnic_medicine', queryKey: 'qiang', formalCategory: '羌医', prototypeOnly: true }
    },
    {
      id: 'yi',
      categoryName: '彝医',
      displayName: '彝医',
      wordmarkFile: 'yi-wordmark.webp',
      wordmarkWidth: 244,
      wordmarkHeight: 116,
      opticalWidthHome: 52.5,
      opticalWidthTopic: 65,
      showOnHome: false,
      order: 11,
      backendStatus: 'backend_unsupported',
      filterMapping: { domain: 'ethnic_medicine', queryKey: 'yi', formalCategory: '彝医', prototypeOnly: true }
    }
  ];

  var CITIES = ['成都', '拉萨', '呼和浩特', '贵阳', '南宁', '乌鲁木齐', '西双版纳', '银川', '北京', '上海'];

  /* 原型演示机构样本：仅用于界面与筛选闭环演示，严禁视为正式生产机构数据或资质背书 */
  var PROTOTYPE_INSTITUTIONS = [
    {
      id: 'proto-ethnic-cd-tibetan-01',
      name: '成都雪域藏医诊所（演示样本）',
      city: '成都',
      district: '武侯区',
      address: '武侯区洗面桥横街 18 号（原型示意地址）',
      ethnicIds: ['tibetan'],
      formalCategories: ['藏医'],
      institutionType: '民族医诊所',
      verified: true,
      isPrototype: true,
      coverPhotoFile: 'clinic-02.webp',
      serviceScope: '藏医内科 · 藏医外治',
      doctorSummary: '今日 2 位藏医师出诊',
      nextSlotText: '今日 14:30 起可约'
    },
    {
      id: 'proto-ethnic-ls-tibetan-01',
      name: '拉萨林廓藏医门诊部（演示样本）',
      city: '拉萨',
      district: '城关区',
      address: '城关区宇拓路 26 号（原型示意地址）',
      ethnicIds: ['tibetan'],
      formalCategories: ['藏医'],
      institutionType: '民族医门诊部',
      verified: true,
      isPrototype: true,
      coverPhotoFile: 'clinic-01.webp',
      serviceScope: '藏医内科 · 药浴调理',
      doctorSummary: '今日 3 位藏医师出诊',
      nextSlotText: '今日 15:00 起可约'
    },
    {
      id: 'proto-ethnic-hhht-mongolian-01',
      name: '呼和浩特青城蒙医门诊部（演示样本）',
      city: '呼和浩特',
      district: '赛罕区',
      address: '赛罕区昭乌达路 52 号（原型示意地址）',
      ethnicIds: ['mongolian'],
      formalCategories: ['蒙医'],
      institutionType: '民族医门诊部',
      verified: true,
      isPrototype: true,
      coverPhotoFile: 'clinic-03.webp',
      serviceScope: '蒙医内科 · 蒙医正骨',
      doctorSummary: '今日 2 位蒙医师出诊',
      nextSlotText: '明日 09:00 起可约'
    }
  ];

  function resolveAssetUrl(basePrefix, file) {
    var prefix = (basePrefix || './').replace(/\/?$/, '/');
    return prefix + 'assets/images/home/ethnic-medicine/' + file;
  }

  function resolveInstitutionCover(basePrefix, file) {
    var prefix = (basePrefix || './').replace(/\/?$/, '/');
    return prefix + 'assets/images/institutions/' + file;
  }

  function getAllCategories() {
    return CATEGORIES.slice().sort(function (a, b) { return a.order - b.order; });
  }

  function getHomeCategories() {
    return getAllCategories().filter(function (c) { return c.showOnHome; });
  }

  function findCategory(keyOrName) {
    if (!keyOrName) return null;
    var q = String(keyOrName).trim();
    for (var i = 0; i < CATEGORIES.length; i++) {
      var c = CATEGORIES[i];
      if (c.id === q || c.categoryName === q || c.displayName === q) return c;
    }
    return null;
  }

  /* 严格区分四类返回状态：ok_data / ok_empty / backend_unsupported / network_error */
  function queryPrototypeInstitutions(params) {
    var opts = params || {};
    if (opts.simState === 'error') {
      return Promise.resolve({
        status: 'network_error',
        category: findCategory(opts.ethnic),
        city: opts.city || '成都',
        items: [],
        message: '网络异常或服务暂不可用，机构列表未能加载。'
      });
    }

    var cat = findCategory(opts.ethnic);
    var city = opts.city || '成都';

    if (opts.simState === 'unsupported' || (cat && cat.backendStatus === 'backend_unsupported')) {
      return Promise.resolve({
        status: 'backend_unsupported',
        category: cat,
        city: city,
        items: [],
        message: (cat ? cat.categoryName : '该') + '分类当前为前端原型映射，正式机构检索接口尚未接通。'
      });
    }

    var list = PROTOTYPE_INSTITUTIONS.filter(function (inst) {
      var matchCity = !city || city === '全部城市' || inst.city === city;
      var matchCat = !cat || inst.ethnicIds.indexOf(cat.id) !== -1;
      return matchCity && matchCat;
    });

    return Promise.resolve({
      status: list.length > 0 ? 'ok_data' : 'ok_empty',
      category: cat,
      city: city,
      items: list,
      isPrototypeData: true
    });
  }

  global.BYKY_ETHNIC_MEDICINE = {
    version: '2.0.0',
    categories: CATEGORIES,
    cities: CITIES,
    getAllCategories: getAllCategories,
    getHomeCategories: getHomeCategories,
    findCategory: findCategory,
    resolveAssetUrl: resolveAssetUrl,
    resolveInstitutionCover: resolveInstitutionCover,
    queryPrototypeInstitutions: queryPrototypeInstitutions
  };
})(window);


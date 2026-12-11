(() => {
  const labels = { yellow: '黄色版', green: '绿色版' };
  const { parse, reconcile } = window.BYKYLayout;
  const get = id => document.getElementById(id);
  const frame = get('previewFrame');
  const modules = get('modules');
  const controls = ['sortMode', 'reset', 'save', 'copyLayout'].map(get);
  const sessions = new Map();
  const storageKey = version => 'byky:meeting:layout:v1:' + version;
  let version;
  let preview;
  let drag;

  function versionURL() {
    return new URL('../' + version + '/', location.href);
  }

  function current() {
    return sessions.get(version);
  }

  function setAvailable(available) {
    controls.forEach(control => { control.disabled = !available; });
  }

  function renderList() {
    const model = current();
    if (!model) return;
    const sorting = get('sortMode').checked;
    modules.innerHTML = '';
    model.layout.order.forEach((id, index, order) => {
      const row = document.createElement('li');
      row.className = 'module-row';
      row.dataset.module = id;
      const title = document.createElement('span');
      const label = model.labels.get(id);
      title.className = 'module-title';
      title.textContent = label;
      const visibility = document.createElement('label');
      visibility.className = 'visibility';
      const toggle = document.createElement('input');
      toggle.type = 'checkbox';
      toggle.checked = !model.layout.hidden.includes(id);
      toggle.setAttribute('aria-label', '显示' + label);
      toggle.addEventListener('change', () => {
        const hidden = new Set(model.layout.hidden);
        if (toggle.checked) hidden.delete(id);
        else hidden.add(id);
        model.layout.hidden = [...hidden];
        updatePreview();
      });
      visibility.append(toggle, document.createTextNode('显示'));
      row.append(title, visibility);
      if (sorting) {
        const group = document.createElement('div');
        group.className = 'module-actions';
        const grip = document.createElement('button');
        grip.type = 'button';
        grip.className = 'grip';
        grip.textContent = '⠿';
        grip.setAttribute('aria-label', '拖动' + label);
        grip.addEventListener('pointerdown', event => beginDrag(event, id));
        group.append(grip);
        const directions = [{ delta: -1, icon: '↑', label: '上移' }, { delta: 1, icon: '↓', label: '下移' }];
        directions.forEach(({ delta, icon, label: direction }) => {
          const button = document.createElement('button');
          const target = index + delta;
          button.type = 'button';
          button.dataset.delta = String(delta);
          button.textContent = icon;
          button.setAttribute('aria-label', direction + label);
          button.disabled = target < 0 || target >= order.length;
          button.addEventListener('click', () => move(id, target, delta));
          group.append(button);
        });
        row.append(group);
      }
      modules.append(row);
    });
  }

  function updatePreview(message = '布局已调整，可以保存或分享。') {
    preview?.apply(current().layout);
    get('layoutStatus').textContent = message;
  }

  function move(id, destination, focusDelta) {
    const { order } = current().layout;
    if (order[destination] === id) return;
    order.splice(order.indexOf(id), 1);
    order.splice(destination, 0, id);
    renderList();
    updatePreview();
    if (focusDelta) {
      const row = [...modules.children].find(item => item.dataset.module === id);
      const button = row.querySelector('[data-delta="' + focusDelta + '"]:enabled');
      (button || row.querySelector('.grip')).focus();
    }
  }

  function beginDrag(event, id) {
    if (drag || !event.isPrimary || event.button !== 0) return;
    drag = { id, pointer: event.pointerId, target: '' };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  modules.addEventListener('pointermove', event => {
    if (drag?.pointer !== event.pointerId) return;
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-module]');
    drag.target = row && modules.contains(row) ? row.dataset.module : '';
    [...modules.children].forEach(item => item.toggleAttribute('data-target', item.dataset.module === drag.target));
  });

  function endDrag(event) {
    if (drag?.pointer !== event.pointerId) return;
    const { id, target } = drag;
    drag = null;
    modules.querySelector('[data-target]')?.removeAttribute('data-target');
    if (event.type === 'pointerup' && target) move(id, current().layout.order.indexOf(target));
  }
  modules.addEventListener('pointerup', endDrag);
  modules.addEventListener('pointercancel', endDrag);
  modules.addEventListener('lostpointercapture', endDrag);

  function loadFrame() {
    preview = null;
    setAvailable(false);
    get('backHome').disabled = true;
    get('layoutStatus').textContent = '正在载入' + labels[version] + '…';
    const url = versionURL();
    url.searchParams.set('meetingPreview', '1');
    if (matchMedia('(min-width: 761px) and (any-pointer: fine)').matches) {
      url.searchParams.set('demoDevice', 'iphone-island');
    }
    frame.title = labels[version] + '手机首页';
    frame.src = url.href;
  }

  frame.addEventListener('load', () => {
    if (!version) return;
    try {
      preview = frame.contentWindow.BYKYMeetingPreview;
    } catch {
      preview = null;
    }
    if (preview?.version !== version) {
      preview = null;
      setAvailable(false);
      get('backHome').disabled = false;
      get('layoutStatus').textContent = '返回首页预览后即可继续调整布局。';
      return;
    }

    const { defaults, modules: catalog } = preview;
    let saved;
    try { saved = parse(localStorage.getItem(storageKey(version))); } catch { saved = null; }
    const previous = current();
    sessions.set(version, {
      defaults,
      labels: new Map(catalog.map(module => [module.id, module.label])),
      layout: reconcile(defaults, previous?.layout || saved),
    });
    renderList();
    setAvailable(true);
    updatePreview(previous ? '已载入当前演示布局。' : saved ? '已载入保存的布局。' : '当前为默认布局。');
  });

  function selectVersion(next) {
    version = next;
    document.querySelector('input[name="version"][value="' + version + '"]').checked = true;
    get('sortMode').checked = false;
    modules.replaceChildren();
    get('urlValue').value = versionURL().href;
    get('copyStatus').textContent = '';
    const url = new URL(location.href);
    url.searchParams.set('version', version);
    history.replaceState(null, '', url);
    loadFrame();
  }

  document.querySelectorAll('input[name="version"]').forEach(input => {
    input.addEventListener('change', () => selectVersion(input.value));
  });
  get('sortMode').addEventListener('change', renderList);
  get('backHome').addEventListener('click', loadFrame);
  get('reset').addEventListener('click', () => {
    const model = current();
    model.layout = reconcile(model.defaults, null);
    renderList();
    try {
      localStorage.removeItem(storageKey(version));
      updatePreview('已恢复' + labels[version] + '默认布局。');
    } catch {
      updatePreview('已恢复预览布局，浏览器无法清除本地保存。');
    }
  });
  get('save').addEventListener('click', () => {
    try {
      localStorage.setItem(storageKey(version), JSON.stringify(current().layout));
      get('layoutStatus').textContent = '已保存' + labels[version] + '演示布局。';
    } catch {
      get('layoutStatus').textContent = '浏览器无法保存到本地，可以复制布局链接。';
    }
  });

  async function copyURL(withLayout) {
    const url = versionURL();
    if (withLayout) url.searchParams.set('layout', JSON.stringify(current().layout));
    const field = get('urlValue');
    const status = get('copyStatus');
    field.value = url.href;
    try {
      await navigator.clipboard.writeText(field.value);
      status.textContent = '链接已复制。';
    } catch {
      field.focus();
      field.select();
      let copied = false;
      try { copied = document.execCommand('copy'); } catch { copied = false; }
      status.textContent = copied ? '链接已复制。' : '链接已选中，可长按复制。';
    }
  }
  get('copyVersion').addEventListener('click', () => copyURL(false));
  get('copyLayout').addEventListener('click', () => copyURL(true));
  get('urlValue').addEventListener('click', event => event.currentTarget.select());

  selectVersion(new URLSearchParams(location.search).get('version') === 'yellow' ? 'yellow' : 'green');
})();

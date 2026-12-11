(() => {
  const keyPattern = /^[a-z][a-z0-9-]{0,47}$/;

  function parse(value) {
    if (typeof value !== 'string' || value.length > 4096) return null;
    try {
      const layout = JSON.parse(value);
      return Array.isArray(layout?.order) && Array.isArray(layout.hidden) ? layout : null;
    } catch {
      return null;
    }
  }

  function reconcile(defaults, layout) {
    const valid = new Set(defaults.order);
    const filter = ids => [...new Set(ids.filter(id => valid.has(id)))];
    const order = filter(layout?.order || []);
    return {
      order: [...order, ...defaults.order.filter(id => !order.includes(id))],
      hidden: filter(layout?.hidden || defaults.hidden),
    };
  }

  window.BYKYLayout = { parse, reconcile };

  const version = document.currentScript.dataset.version;
  const params = new URLSearchParams(location.search);
  const preview = window.parent !== window && params.get('meetingPreview') === '1';
  const sharedLayout = parse(params.get('layout'));
  if (!version || (!preview && !sharedLayout)) return;

  const main = document.getElementById('sortableMain');
  if (!main) return;
  const blocks = [...main.children].filter(block => keyPattern.test(block.dataset.sortId || ''));
  const modules = blocks.map(block => ({
    id: block.dataset.sortId,
    label: block.dataset.sortLabel || block.getAttribute('aria-label') || block.querySelector('h2')?.textContent || block.dataset.sortId,
  }));
  const byId = new Map(blocks.map(block => [block.dataset.sortId, block]));
  const defaults = {
    order: modules.map(module => module.id),
    hidden: blocks.filter(block => block.hidden).map(block => block.dataset.sortId),
  };

  function apply(layout) {
    const next = reconcile(defaults, layout);
    const hidden = new Set(next.hidden);
    const slots = [...main.children].filter(block => byId.get(block.dataset.sortId) === block).map(block => {
      const slot = document.createComment('module');
      block.replaceWith(slot);
      return slot;
    });
    next.order.forEach((id, index) => {
      const block = byId.get(id);
      block.hidden = hidden.has(id);
      slots[index].replaceWith(block);
    });
    document.documentElement.dataset.meetingLayout = 'true';
  }

  if (sharedLayout) apply(sharedLayout);
  if (preview) window.BYKYMeetingPreview = { version, modules, defaults, apply };
  document.getElementById('demoPanel')?.style.setProperty('display', 'none', 'important');
})();

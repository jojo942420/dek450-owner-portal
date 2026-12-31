const money = value => new Intl.NumberFormat('en-GH', { style: 'currency', currency: 'GHS' }).format(value / 100);
const date = value => new Intl.DateTimeFormat('en-GH', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Accra' }).format(new Date(value));
const statusName = value => ({ received: 'Received', confirmed: 'Confirmed', preparing: 'Preparing', ready: 'Ready', dispatched: 'Dispatched', completed: 'Completed', cancelled: 'Cancelled' })[value] || value;
const awaitingTransfer = order => Boolean(order.transferReference && !order.paidAt && order.phase !== 'cancelled');
const active = order => !['completed', 'cancelled'].includes(order.phase);
const stockFlag = row => row.quantity === null ? 'Unrecorded' : row.quantity === 0 ? 'Out of stock' : row.quantity <= row.threshold ? 'Low stock' : 'In stock';
const filterDate = (days, value) => value && Date.parse(value) >= Date.now() - Number(days) * 86400000;
const phases = ['received', 'confirmed', 'preparing', 'ready', 'dispatched', 'completed', 'cancelled'];
const actions = { overview: 'Overview', pos:'Point of sale', inventory: 'Products & stock', orders: 'Orders', finance: 'Finance', history: 'Activity', accounts: 'Branch accounts', settings: 'Branch settings', tools: 'Assistant learning' };

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function link(text, href) {
  const node = element('a', text);
  node.href = href;
  return node;
}
function button(text, action, className) {
  const node = element('button', text, className);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}
function withIcon(control, icon) {
  const img = element('img', undefined, 'management-icon');
  img.src = new URL('./icons/' + icon + '.svg', import.meta.url);
  img.alt = '';
  control.prepend(img);
  return control;
}
const sectionIcons = { overview: 'grid', pos:'clipboard', inventory: 'package', orders: 'clipboard', finance: 'bar-chart-2',
  history: 'activity', accounts: 'users', settings: 'settings', tools: 'globe' };

function productCell(name, imagePath) {
  const cell = element('div', undefined, 'management-product');
  const thumbnail = withIcon(element('span', undefined, 'management-product-thumb'), 'package');
  thumbnail.setAttribute('aria-hidden', 'true');
  cell.append(thumbnail, element('span', name));

  if (typeof imagePath === 'string' && (/^\/?assets\/(?:[\w-]+\/)*[\w.-]+\.(?:webp|avif|png|jpe?g|gif)$/i.test(imagePath) || imagePath.startsWith('https://'))) {
    const photo = element('img', undefined, 'management-product-photo');
    photo.alt = '';
    photo.width = 44;
    photo.height = 44;
    photo.loading = 'lazy';
    photo.decoding = 'async';
    photo.addEventListener('load', () => thumbnail.classList.add('has-photo'), { once: true });
    photo.addEventListener('error', () => photo.remove(), { once: true });
    photo.src = new URL(imagePath, 'https://dek450pharm.com/').href;
    thumbnail.append(photo);
  }
  return cell;
}

function control(container, label, name, options = {}) {
  const input = element(options.values ? 'select' : options.type === 'textarea' ? 'textarea' : 'input');
  if (options.values) for (const [value, caption] of options.values) input.add(new Option(caption, value));
  else if (options.type !== 'textarea') input.type = options.type || 'text';
  input.name = name;
  input.required = !!options.required;
  if (options.min !== undefined) input.min = options.min;
  if (options.max !== undefined) input.max = options.max;
  if (options.step) input.step = options.step;
  if (options.maxLength) input.maxLength = options.maxLength;
  if (options.minLength) input.minLength = options.minLength;
  if (options.type === 'password') input.autocomplete = 'new-password';
  if (!options.values || options.value !== undefined) input.value = options.value ?? '';
  const wrapper = element('label', label);
  wrapper.append(input);
  container.append(wrapper);
  return input;
}
function table(headers, rows) {
  if (!rows.length) return element('p', 'No records match this view.', 'management-empty');
  const scroll = element('div', undefined, 'management-table');
  const grid = element('table');
  const header = element('tr');
  grid.setAttribute('role', 'table');
  header.setAttribute('role', 'row');
  for (const label of headers) {
    const cell = element('th', label);
    cell.scope = 'col';
    cell.setAttribute('role', 'columnheader');
    header.append(cell);
  }
  const head = element('thead');
  head.setAttribute('role', 'rowgroup');
  head.append(header);
  grid.append(head);
  const body = element('tbody');
  body.setAttribute('role', 'rowgroup');
  for (const values of rows) {
    const row = element('tr');
    row.setAttribute('role', 'row');
    values.forEach((value, index) => {
      const cell = element('td');
      cell.setAttribute('role', 'cell');
      const label = element('span', headers[index], 'management-cell-label');
      label.setAttribute('aria-hidden', 'true');
      const content = element('div', undefined, 'management-cell-value');
      if (value instanceof Node) content.append(value);
      else content.textContent = value;
      cell.append(label, content);
      row.append(cell);
    });
    body.append(row);
  }
  grid.append(body);
  scroll.append(grid);
  scroll.tabIndex = 0;
  scroll.setAttribute('role', 'region');
  scroll.setAttribute('aria-label', headers.join(', '));
  return scroll;
}
const badge = text => {
  const node = element('span', text, 'management-badge');
  node.dataset.tone = /out of stock|cancelled/i.test(text) ? 'red' : /low stock|unrecorded|unpaid|received/i.test(text) ? 'amber' : 'green';
  return node;
};
const metrics = pairs => {
  const group = element('div', undefined, 'management-metrics');
  for (const [caption, value] of pairs) {
    const card = element('div', undefined, 'management-card');
    card.append(element('span', caption), element('strong', String(value)));
    group.append(card);
  }
  return group;
};
const csvCell = value => {
  const text = String(value ?? '');
  return '"' + (/^\s*[=+@-]/.test(text) ? "'" : '') + text.replaceAll('"', '""') + '"';
};
function downloadCsv(name, rows) {
  const url = URL.createObjectURL(new Blob([rows.map(row => row.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const file = link('Download report', url);
  file.download = name;
  file.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function mountManagement({ root, read, save, initial, onSignOut, onExpired, loadTools, switchBranch }) {
  let data = initial;
  let view = 'overview';
  let exitProductDraft;
  let orderViewFilter = 'active';
  let selectedBranch = data.me.role === 'branch' ? data.me.branch : 'all';
  let busy = false;
  let closed = false;
  let productLoad;
  const isCEO = data.me.role === 'ceo';
  const temporary = data.me.temporary;
  const sections = isCEO ? Object.keys(actions) : ['overview', 'pos', 'inventory', 'orders', 'finance', 'history'];
  const frame = element('div', undefined, 'management');
  const nav = element('nav', undefined, 'management-nav');
  nav.setAttribute('aria-label', 'Management sections');
  const identity = element('div', undefined, 'management-brand');
  identity.append(element('strong', 'Dek450 Pharm'), element('small', isCEO ? 'CEO workspace' : 'Branch workspace'));
  const menu = element('div', undefined, 'management-menu');
  menu.id = 'management-sections';
  const menuToggle = button('Menu', () => setMenuOpen(menuToggle.getAttribute('aria-expanded') !== 'true'), 'management-menu-toggle');
  menuToggle.setAttribute('aria-controls', menu.id);
  menuToggle.hidden = Boolean(temporary);
  function setMenuOpen(open) {
    menuToggle.setAttribute('aria-expanded', String(open));
    nav.toggleAttribute('data-menu-open', open);
  }
  setMenuOpen(false);
  nav.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !nav.hasAttribute('data-menu-open')) return;
    setMenuOpen(false);
    menuToggle.focus();
  });
  const logout = withIcon(button('Sign out', () => exitProductDraft ? exitProductDraft(onSignOut) : onSignOut()), 'log-out');
  logout.id = 'sign-out';
  nav.append(identity, menuToggle, menu, logout);
  const main = element('main', undefined, 'management-main');
  const heading = element('h1');
  heading.tabIndex = -1;
  const header = element('header', undefined, 'management-header');
  const headerActions = element('div', undefined, 'management-controls');
  header.append(heading, headerActions);
  const status = element('p', '', 'management-status');
  status.setAttribute('role', 'status');
  const body = element('div', undefined, 'management-body');
  const dialog = element('dialog', undefined, 'management-dialog');
  dialog.setAttribute('aria-labelledby', 'management-dialog-title');
  const savedTools = element('div');
  savedTools.hidden = true;
  main.append(header, status, body, savedTools, dialog);
  frame.append(nav, main);
  root.replaceChildren(frame);

  function announce(text, error = false) {
    status.textContent = text;
    status.dataset.error = String(error);
  }
  async function refresh() {
    announce('Loading current records…');
    data = await read();
    if (!closed) { render(); announce('Records refreshed.'); }
  }
  async function submit(change, success) {
    if (busy || closed) return false;
    busy = true;
    const previousButtons = [...frame.querySelectorAll('button')].filter(item => !item.disabled);
    for (const item of previousButtons) item.disabled = true;
    announce('Saving…');
    const notice = dialog.querySelector('[role="status"]');
    if (notice) notice.textContent = 'Saving…';
    let written = false;
    try {
      const result = await save(change);
      written = true;
      if (result.signInAgain) { onExpired('Password changed. Sign in again with your new password.'); return true; }
      if (dialog.open) dialog.close();
      await refresh();
      announce(success);
      return true;
    } catch (failure) {
      if (failure.status === 401) onExpired('Sign in again to continue.');
      else {
        const text = written ? 'Saved. The view could not refresh. Use Refresh to see current records.'
          : failure.message || 'The request could not be completed.';
        announce(text, !written);
        if (notice) notice.textContent = text;
      }
      return written;
    } finally {
      busy = false;
      for (const item of previousButtons) item.disabled = false;
    }
  }
  function open(title, submitText, populate, handle) {
    dialog.replaceChildren();
    const top = element('div', undefined, 'management-dialog-head');
    const label = element('h2', title);
    label.id = 'management-dialog-title';
    top.append(label, button('Close', () => dialog.close()));
    dialog.append(top);
    const form = element('form', undefined, 'management-form');
    populate(form);
    const note = element('p', '', 'management-status');
    note.setAttribute('role', 'status');
    form.append(note);
    if (submitText) {
      const saveButton = element('button', submitText, 'management-primary');
      saveButton.type = 'submit';
      form.append(saveButton);
      form.addEventListener('submit', event => {
        event.preventDefault();
        try { handle(new FormData(form)); }
        catch (failure) { note.textContent = failure.message; }
      });
    }
    dialog.append(form);
    if (!dialog.open) dialog.showModal();
  }

  const selected = () => data.branches.filter(branch => selectedBranch === 'all' || branch.id === selectedBranch);
  const allOrders = () => selected().flatMap(branch => branch.orders).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const currencyField = value => value === '' ? null : Math.round(Number(value) * 100);
  const productOptions = () => data.products.map(product => [product.id, product.name]).sort((a, b) => a[1].localeCompare(b[1]));

  function navigateTo(next) {
    const navigate = () => { setMenuOpen(false); view = next; render(true); };
    if (exitProductDraft) exitProductDraft(navigate);
    else navigate();
  }

  function quickSearch() {
    if (temporary || exitProductDraft || dialog.open) return;
    let search;
    open('Quick search', null, form => {
      search = control(form, 'Product name, code or order reference', 'quick-search', { type: 'search' });
      const status = element('p', '', 'management-search-status');
      status.setAttribute('role', 'status');
      const results = element('div', undefined, 'management-search-results');
      const rows = new Map(selected().flatMap(branch => branch.stock.map(row => [row.id, { branch, row }])));
      const targets = [
        ...data.products.filter(product => isCEO || rows.has(product.id)).map(product => ({
          label: product.name, detail: product.category, keywords: product.id,
          open: () => {
            if (isCEO) productEditor(product);
            else {
              const { branch, row } = rows.get(product.id);
              stockEditor(branch, product, row);
            }
          },
        })),
        ...allOrders().map(order => ({
          label: order.reference || order.id.slice(0, 8).toUpperCase(),
          detail: data.branches.find(branch => branch.id === order.branch)?.name || 'Order',
          keywords: 'order ' + order.id, open: () => viewOrder(order),
        })),
      ];
      function showResults() {
        const query = search.value.trim().toLowerCase();
        const matches = query ? targets.filter(item => [item.label, item.detail, item.keywords].join(' ').toLowerCase().includes(query)) : [];
        status.textContent = !query ? 'Search the catalogue and orders in this branch view.'
          : matches.length > 8 ? 'Showing 8 of ' + matches.length + ' matches.'
          : matches.length === 1 ? '1 match.' : matches.length ? matches.length + ' matches.' : 'No matches found.';
        results.replaceChildren(...matches.slice(0, 8).map(item => {
          const result = button(item.label, item.open);
          result.append(element('small', item.detail));
          return result;
        }));
      }
      search.addEventListener('input', showResults);
      showResults();
    });
    search.focus();
  }

  function onSearchShortcut(event) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !temporary && !exitProductDraft && !dialog.open) {
      event.preventDefault();
      quickSearch();
    }
  }

  function overview() {
    const records = selected();
    const orders = allOrders();
    const low = records.reduce((total, branch) => total + branch.stock.filter(row => row.quantity !== null && row.quantity <= row.threshold).length, 0);
    body.append(metrics([['Catalogue products', data.products.length], ['Active orders', orders.filter(active).length],
      ['Low or out of stock', low], ['Payments recorded', money(orders.filter(order => order.paidAt).reduce((sum, order) => sum + order.total, 0))]]));
    const tasks = element('section', undefined, 'management-panel management-tasks');
    const waiting = orders.filter(awaitingTransfer).length;
    tasks.append(element('h2', 'Payment review'),
      element('p', waiting === 1 ? '1 submitted transfer to verify.' : waiting + ' submitted transfers to verify.'),
      button('Open review queue', () => {
        orderViewFilter = 'transfers';
        navigateTo('orders');
      }));
    body.append(tasks);
    const alerts = element('section', undefined, 'management-panel');
    const exceptions = orders.filter(order => order.cancelRequested || (order.refundRequested && !order.refundAt)
      || order.transferRequested || (order.transferReference && !order.paidAt) || (order.paidAt && order.phase === 'cancelled' && !order.refundAt));
    if (exceptions.length) {
      body.append(element('h2', 'Orders needing review'), table(['Order', 'Branch', 'Reason', 'Action'], exceptions.map(order => [
        order.reference || order.id.slice(0, 8).toUpperCase(), data.branches.find(branch => branch.id === order.branch)?.name ?? order.branch,
        order.paidAt && order.phase === 'cancelled' ? 'Payment on cancelled order' : order.refundRequested ? 'Refund requested' :
          order.cancelRequested ? 'Cancellation requested' : order.transferRequested ? 'Transfer requested' : 'Wallet verification pending',
        button('View order', () => viewOrder(order)),
      ])));
    }
    alerts.append(element('h2', 'Alerts'));
    const alertRows = [];
    const products = new Map(data.products.map(item => [item.id, item]));
    for (const branch of records) {
      for (const row of branch.stock.filter(value => value.quantity !== null && value.quantity <= value.threshold)) {
        const product = products.get(row.id);
        alertRows.push([branch.name, productCell(product?.name ?? row.id, product?.image), badge(stockFlag(row)), String(row.quantity)]);
      }
    }
    if (alertRows.length) alerts.append(table(['Branch', 'Product', 'Alert', 'Units'], alertRows));
    else alerts.append(element('p', 'No low-stock alerts among records with a confirmed quantity.', 'management-empty'));
    const unrecorded = records.reduce((sum, branch) => sum + branch.stock.filter(row => row.quantity === null).length, 0);
    if (unrecorded) alerts.append(element('p', unrecorded + ' branch stock records still need a quantity.'));
    body.append(alerts);
    const comparison = element('section', undefined, 'management-panel');
    comparison.append(element('h2', isCEO ? 'Branch comparison' : 'Branch performance'),
      table(['Branch', 'Items with known stock', 'Low-stock items', 'Active orders', 'Completed orders', 'Recorded payments'], records.map(branch => [
        isCEO && selectedBranch === 'all' ? button(branch.name, () => { selectedBranch = branch.id; render(true); }) : branch.name,
        String(branch.stock.filter(row => row.quantity !== null).length),
        String(branch.stock.filter(row => row.quantity !== null && row.quantity <= row.threshold).length),
        String(branch.orders.filter(active).length),
        String(branch.orders.filter(order => order.phase === 'completed').length),
        money(branch.orders.filter(order => order.paidAt).reduce((sum, order) => sum + order.total, 0)),
      ])));
    body.append(comparison);
  }

  function addProduct(product, existing = []) {
    productLoad = undefined;
    const editing = Boolean(product);
    const photos = existing;
    let photosChanged = false;
    let dirty = false;
    let reading = false;
    const form = element('form', undefined, 'product-entry');
    const grid = element('div', undefined, 'product-entry-grid');
    const left = element('div');
    const right = element('div');
    function panel(column, title, help) {
      const section = element('section', undefined, 'product-entry-panel');
      section.append(element('h2', title), element('p', help));
      column.append(section);
      return section;
    }
    const details = panel(left, 'Product details', 'Fields marked * are required.');
    function required(section, label, name, options = {}) {
      return control(section, label + ' *', name, { ...options, required: true });
    }
    const name = required(details, 'Product name', 'name', { maxLength: 120, value: product?.name });
    const sku = required(details, 'SKU', 'id', { maxLength: 90, value: product?.id });
    sku.readOnly = editing;
    sku.pattern = '[a-z0-9]+(?:-[a-z0-9]+)*';
    sku.autocapitalize = 'none';
    sku.spellcheck = false;
    const help = element('small', editing ? 'This code identifies the existing product.' : 'Use a unique code with lowercase letters, numbers and hyphens.');
    help.id = 'product-sku-help';
    sku.setAttribute('aria-describedby', help.id);
    sku.closest('label').append(help);
    const category = required(details, 'Category', 'category', { maxLength: 80, value: product?.category });
    const categories = element('datalist');
    categories.id = 'entry-categories';
    categories.append(...[...new Set(data.products.map(product => product.category))].sort().map(value => new Option(value)));
    category.setAttribute('list', categories.id);
    details.append(categories);
    control(details, 'Brand (optional)', 'brand', { maxLength: 80, value: product?.brand });
    control(details, 'Pack size (optional)', 'pack', { maxLength: 100, value: product?.pack });
    control(details, 'Description (optional)', 'description', { type: 'textarea', maxLength: 800, value: product?.description });
    if (!editing) {
      const pricePanel = panel(left, 'Price', 'Selling price in Ghana cedis.');
      const price = required(pricePanel, 'Price (GH₵)', 'price', { type: 'number', min: '0.01', max: '1000000', step: '0.01' });
      price.inputMode = 'decimal';
      price.addEventListener('blur', () => {
        if (price.value && price.validity.valid) price.value = Number(price.value).toFixed(2);
      });
    }
    const media = panel(right, 'Product images', 'Optional. The first image becomes the storefront cover.');
    const drop = element('div', undefined, 'product-entry-drop');
    const picker = element('input');
    picker.type = 'file';
    picker.accept = 'image/jpeg,image/png,image/webp';
    picker.multiple = true;
    picker.hidden = true;
    const browse = button('Browse files', () => picker.click());
    drop.append(element('strong', 'Drag and drop images here'), browse, element('small', 'JPG, PNG or WebP · Up to 5 images · 10 MB each'), picker);
    const uploadStatus = element('p', '', 'management-status');
    uploadStatus.setAttribute('role', 'status');
    const gallery = element('ol', undefined, 'product-entry-images');
    gallery.setAttribute('aria-label', 'Product images in display order');
    media.append(drop, uploadStatus, gallery);
    if (!editing) {
      const inventory = panel(right, 'Inventory', 'Set the price and opening stock for one branch.');
      required(inventory, 'Branch', 'branch', { values: [['', 'Choose a branch'], ...data.branches.map(branch => [branch.id, branch.name])],
        value: selectedBranch === 'all' ? '' : selectedBranch });
      required(inventory, 'Stock quantity', 'quantity', { type: 'number', min: '0', max: '999999', step: '1' }).inputMode = 'numeric';
      inventory.append(element('small', 'Use 0 for out of stock. Other branches can be set up in Products & stock.'));
    }
    const listing = panel(right, 'Storefront', 'Review retail eligibility before enabling online orders.');
    control(listing, 'Visibility', 'visible', { values: [['yes', 'Shown in the store'], ['no', 'Hidden from the store']], value: product?.visible === false ? 'no' : 'yes' });
    control(listing, 'Ordering', 'online', { values: [['no', 'Catalogue only'], ['yes', 'Allow online orders']], value: product?.online ? 'yes' : 'no' });
    grid.append(left, right);
    const footer = element('div', undefined, 'product-entry-footer');
    const feedback = element('p', '', 'management-status');
    feedback.setAttribute('role', 'status');
    const saveButton = element('button', 'Save product', 'management-primary');
    saveButton.type = 'submit';
    const closeForm = () => render(true);
    footer.append(feedback, button('Cancel', () => exitProductDraft(closeForm)), saveButton);
    form.append(grid, footer);
    const close = button('×', () => exitProductDraft(closeForm), 'product-entry-close');
    close.setAttribute('aria-label', editing ? 'Close edit product' : 'Close add product');
    heading.textContent = editing ? 'Edit product' : 'Add product';
    headerActions.replaceChildren(close);
    body.replaceChildren(form);
    announce('');
    heading.focus();
    exitProductDraft = next => {
      if (reading || busy) return;
      if (!dirty) { next(); return; }
      open('Discard changes?', 'Discard changes', content => {
        content.append(element('p', 'Product details and photos in this draft will be lost.'), button('Keep editing', () => dialog.close()));
      }, () => { dialog.close(); next(); });
    };
    form.addEventListener('input', event => {
      dirty = true;
      if (event.target.validity?.valid) {
        event.target.removeAttribute('aria-invalid');
        event.target.closest('label')?.querySelector('.product-entry-error')?.remove();
        if (event.target === sku) sku.setAttribute('aria-describedby', help.id);
        else event.target.removeAttribute('aria-describedby');
      }
    });
    form.addEventListener('invalid', event => {
      const field = event.target;
      field.setAttribute('aria-invalid', 'true');
      const label = field.closest('label');
      if (!label) return;
      let error = label.querySelector('.product-entry-error');
      if (!error) {
        error = element('small', '', 'product-entry-error');
        error.id = 'entry-error-' + field.name;
        label.append(error);
      }
      field.setAttribute('aria-describedby', [field === sku ? help.id : '', error.id].filter(Boolean).join(' '));
      error.textContent = field === sku ? 'Enter a lowercase SKU with letters, numbers and hyphens.' : field.validationMessage;
    }, true);
    function showPhotos(focusIndex = -1) {
      gallery.replaceChildren(...photos.map((photo, index) => {
        const row = element('li');
        const preview = element('img');
        if (photo.content) preview.src = 'data:image/jpeg;base64,' + photo.content;
        else if (photo.image) preview.src = photo.image;
        else preview.hidden = true;
        preview.alt = '';
        const meta = element('div');
        meta.append(element('strong', photo.name), element('small', index === 0 ? 'Cover image' : 'Image ' + (index + 1)));
        const actions = element('div', undefined, 'management-row-actions');
        for (const [label, offset] of [['Move up', -1], ['Move down', 1], ['Remove', 0]]) {
          const next = index + offset;
          const action = button(label, () => {
            if (busy || reading) return;
            if (offset) [photos[index], photos[next]] = [photos[next], photos[index]];
            else photos.splice(index, 1);
            dirty = photosChanged = true;
            if (photos.length) showPhotos(Math.min(next, photos.length - 1));
            else { showPhotos(); browse.focus(); }
            uploadStatus.textContent = offset ? photo.name + ' moved to position ' + (next + 1) + '.' : photo.name + ' removed.';
          });
          action.setAttribute('aria-label', label + ' image ' + (index + 1) + ': ' + photo.name);
          action.disabled = next < 0 || next >= photos.length;
          actions.append(action);
        }
        row.append(preview, meta, actions);
        return row;
      }));
      if (focusIndex >= 0) (gallery.children[focusIndex]?.querySelector('button:not(:disabled)') || browse).focus();
    }
    async function addImages(files) {
      if (reading || busy || !files.length) return;
      reading = true;
      saveButton.disabled = browse.disabled = true;
      uploadStatus.textContent = 'Preparing images…';
      const failures = [];
      try {
        for (const file of files) {
          if (photos.length >= 5) { failures.push('The five-image limit was reached.'); break; }
          if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || !file.size || file.size > 10000000) {
            failures.push(file.name + ': choose a JPG, PNG or WebP image up to 10 MB.');
            continue;
          }
          try {
            const bitmap = await createImageBitmap(file);
            try {
              const canvas = element('canvas');
              const context = canvas.getContext('2d');
              let content = '';
              for (const edge of [960, 720, 480]) {
                const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
                canvas.width = Math.max(1, Math.round(bitmap.width * scale));
                canvas.height = Math.max(1, Math.round(bitmap.height * scale));
                context.fillStyle = '#ffffff';
                context.fillRect(0, 0, canvas.width, canvas.height);
                context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
                content = canvas.toDataURL('image/jpeg', .78).split(',')[1];
                if (content && content.length <= 300000) break;
              }
              if (!content || content.length > 300000) throw new Error('Image too large');
              photos.push({ name: file.name, content });
              dirty = photosChanged = true;
            } finally { bitmap.close(); }
          } catch {
            failures.push(file.name + ': could not prepare this image. Choose another file.');
          }
        }
        showPhotos();
        uploadStatus.textContent = [photos.length + ' of 5 images selected.', ...failures].join(' ');
        uploadStatus.dataset.error = String(failures.length > 0);
      } finally { reading = false; saveButton.disabled = browse.disabled = false; }
    }
    showPhotos();
    picker.addEventListener('change', () => {
      const files = [...picker.files];
      picker.value = '';
      void addImages(files);
    });
    drop.addEventListener('dragover', event => { event.preventDefault(); drop.classList.add('is-dragging'); });
    drop.addEventListener('dragleave', event => { if (!drop.contains(event.relatedTarget)) drop.classList.remove('is-dragging'); });
    drop.addEventListener('drop', event => {
      event.preventDefault();
      drop.classList.remove('is-dragging');
      void addImages([...event.dataTransfer.files]);
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (reading || busy) return;
      const fields = Object.fromEntries(new FormData(form));
      if (!name.value.trim() || !category.value.trim()) { feedback.textContent = 'Enter a product name and category.'; (name.value.trim() ? category : name).focus(); return; }
      feedback.dataset.error = 'false';
      feedback.textContent = editing ? 'Saving product…' : 'Saving product and branch stock…';
      const { branch, price, quantity, ...details } = fields;
      const change = { ...details, action: 'product', create: !editing, version: product?.version ?? 0,
        online: fields.online === 'yes', visible: fields.visible === 'yes',
      };
      if (!editing) {
        change.initialStock = { branch, price: currencyField(price), quantity: Number(quantity) };
        change.photos = photos.map(photo => photo.content);
      } else if (photosChanged) {
        change.photoEdits = photos.map(photo => photo.slot ?? photo.content);
      }
      const saved = await submit(change, editing ? 'Product saved. The storefront now uses this update.' : 'Product and branch stock saved.');
      if (!saved) { feedback.textContent = status.textContent; feedback.dataset.error = 'true'; }
      else if (form.isConnected) closeForm();
    });
  }

  async function productEditor(product) {
    if (closed || busy || exitProductDraft) return;
    if (dialog.open) dialog.close();
    const request = Symbol();
    productLoad = request;
    announce('Loading product images…');
    try {
      const gallery = await save({ action: 'product-photos', id: product.id, version: product.version });
      if (closed || productLoad !== request) return;
      addProduct({ ...product, online: gallery.online }, gallery.photos.map(({ image }, slot) => ({
        slot, name: 'Existing image ' + (slot + 1),
        image: image ? new URL(image, 'https://dek450pharm.com/').href : '',
      })));
    } catch (failure) {
      if (closed || productLoad !== request) return;
      if (failure.status === 401) onExpired('Sign in again to continue.');
      else announce(failure.message || 'Could not load product images. Reopen the product to try again.', true);
    }
  }
  function stockEditor(branch, product, row) {
    open(product.name + ' · ' + branch.name, isCEO ? 'Save price and stock' : 'Save stock', form => {
      form.append(element('p', 'Leave price or quantity blank if it is unconfirmed.'));
      const price = control(form, 'Branch price (GH₵)', 'price', { type: 'number', min: '0.01', max: '1000000', step: '0.01', value: row.price === null ? '' : row.price / 100 });
      price.readOnly = !isCEO;
      control(form, 'Stock quantity', 'quantity', { type: 'number', min: '0', max: '999999', step: '1', value: row.quantity });
      control(form, 'Low-stock threshold', 'threshold', { type: 'number', min: '0', max: '999999', step: '1', value: row.threshold, required: true });
      control(form, 'Reason for change', 'reason', { required: true, maxLength: 120 });
    }, form => submit({ action: 'stock', branch: branch.id, id: product.id, version: row.version,
      price: currencyField(form.get('price')), quantity: form.get('quantity') === '' ? null : Number(form.get('quantity')),
      threshold: Number(form.get('threshold')), reason: form.get('reason') }, 'Branch price and stock saved. The storefront now uses this update.'));
  }
  function inventory() {
    const filters = element('div', undefined, 'management-controls');
    const search = control(filters, 'Search products', 'search', { type: 'search' });
    const categories = [...new Set(data.products.map(item => item.category))].sort();
    const category = control(filters, 'Category', 'category', { values: [['', 'All categories'], ...categories.map(item => [item, item])] });
    const stock = control(filters, 'Stock status', 'status', { values: [['', 'All stock statuses'], ...['In stock', 'Low stock', 'Out of stock', 'Unrecorded'].map(item => [item, item])] });
    if (isCEO) filters.append(button('Add product', () => addProduct(), 'management-primary'));
    const results = element('div');
    const show = () => {
      const query = search.value.trim().toLowerCase();
      const products = new Map(data.products.map(product => [product.id, product]));
      const rows = selected().flatMap(branch => branch.stock.flatMap(row => {
        const item = products.get(row.id);
        if (!item || (category.value && item.category !== category.value) || (stock.value && stockFlag(row) !== stock.value)
          || ![item.name, item.id, item.brand].join(' ').toLowerCase().includes(query)) return [];
        const controls = element('div', undefined, 'management-row-actions');
        controls.append(button(isCEO ? 'Edit price & stock' : 'Edit stock', () => stockEditor(branch, item, row)));
        if (isCEO) controls.append(button('Edit product', () => productEditor(item)));
        return [[productCell(item.name, item.image), item.category, branch.name, row.price === null ? 'Unconfirmed' : money(row.price), row.quantity ?? '—', badge(stockFlag(row)), controls]];
      }));
      results.replaceChildren(table(['Product', 'Category', 'Branch', 'Price', 'Quantity', 'Stock status', 'Actions'], rows));
    };
    for (const input of [search, category, stock]) input.addEventListener('input', show);
    body.append(filters, results); show();
  }

  function orderEditor() {
    const id = crypto.randomUUID();
    open('Record an order', 'Record order', form => {
      form.append(element('p', 'Record a request received by WhatsApp, phone or in person.'));
      control(form, 'Branch', 'branch', { values: selected().map(branch => [branch.id, branch.name]), required: true });
      control(form, 'Customer name', 'customer', { required: true, maxLength: 80 });
      control(form, 'Contact for this order', 'contact', { type: 'tel', maxLength: 80 });
      control(form, 'Request reference', 'reference', { maxLength: 100 });
      const mode = control(form, 'Fulfilment', 'method', { values: [['pickup', 'Pickup'], ['delivery', 'Delivery']] });
      const fee = control(form, 'Agreed delivery fee (GH₵)', 'fee', { type: 'number', min: '0', max: '10000', step: '0.01', value: 0, required: true });
      const showFee = () => { fee.parentElement.hidden = mode.value !== 'delivery'; fee.disabled = fee.parentElement.hidden; };
      mode.addEventListener('change', showFee); showFee();
      const lines = element('fieldset');
      lines.append(element('legend', 'Products'));
      const rows = element('div');
      lines.append(rows);
      function newLine() {
        const row = element('div', undefined, 'management-controls');
        control(row, 'Product', 'product', { values: [['', 'Select a product'], ...productOptions()], required: true });
        control(row, 'Units', 'units', { type: 'number', min: '1', max: '999', step: '1', value: 1, required: true });
        row.append(button('Remove line', () => { if (rows.children.length > 1) row.remove(); }));
        rows.append(row);
      }
      newLine();
      lines.append(button('Add product line', () => { if (rows.children.length < 12) newLine(); }));
      form.append(lines);
    }, form => {
      const lines = form.getAll('product').map((product, index) => ({ id: product, quantity: Number(form.getAll('units')[index]) }));
      submit({ action: 'create-order', id, branch: form.get('branch'), customer: form.get('customer'), contact: form.get('contact'),
        reference: form.get('reference'), delivery: form.get('method') === 'delivery', fee: currencyField(form.get('fee') ?? '0'), lines }, 'Order recorded.');
    });
  }
  function viewOrder(order) {
    open('Order ' + order.id.slice(0, 8).toUpperCase(), '', form => {
      form.append(element('p', order.customer + (order.contact ? ' · ' + order.contact : '')),
        element('p', (order.reference || 'No request reference') + ' · ' + (order.delivery ? 'Delivery' : 'Pickup') + ' · ' + date(order.createdAt)),
        badge(statusName(order.phase)), table(['Product', 'Units', 'Unit price'], order.lines.map(line => [
          productCell(line.name, data.products.find(item => item.id === line.id)?.image), String(line.quantity), money(line.price),
        ])),
        element('p', 'Delivery ' + money(order.fee) + ' · Total ' + money(order.total)),
        element('p', order.paidAt ? 'Payment recorded · ' + order.payment + ' · ' + date(order.paidAt) : 'No payment recorded.'));
      if (order.address) form.append(element('p', 'Delivery address · ' + order.address + ' · ' + order.zone));
      if (order.paymentChoice) form.append(element('p', 'Payment choice · ' + ({ 'at-fulfillment': 'At pickup or delivery',
        'mobile-money': 'Mobile money service', 'direct-transfer': 'Direct mobile money transfer' })[order.paymentChoice]));
      if (order.paidAt && order.phase === 'cancelled') form.append(badge('Paid after cancellation · Review'));
      if (order.transferReference) form.append(element('p', 'Customer wallet reference · ' + order.transferReference));
      if (order.paymentReference) form.append(element('p', 'Verified reference · ' + order.paymentReference));
      if (order.refundAt) form.append(element('p', 'Refund recorded · ' + money(order.refundAmount) + ' · ' + date(order.refundAt)));
      if (order.cancelRequested) form.append(element('p', 'Cancellation requested · ' + order.cancelRequested));
      if (order.refundRequested) form.append(element('p', 'Refund requested · ' + order.refundRequested));
      if (order.transferRequested) form.append(element('p', 'Pickup transfer requested · ' + (data.branches.find(b => b.id === order.transferRequested)?.name ?? order.transferRequested)));
      const mutation = { id: order.id, branch: order.branch, version: order.version };
      const footer = element('div', undefined, 'management-controls');
      const request = (action, title, transfer = false) => open(title, 'Send to CEO', form => {
        if (transfer) control(form, 'Destination branch', 'destination', { values: [['klagon', 'Klagon'], ['tamale', 'Tamale']].filter(([id]) => id !== order.branch) });
        control(form, 'Reason', 'reason', { required: true, maxLength: 120 });
      }, form => submit({ ...mutation, action, reason: form.get('reason'), destination: form.get('destination') }, 'Request sent to CEO.'));
      if (!isCEO && !order.paidAt && !order.cancelRequested && ['received', 'confirmed', 'preparing', 'ready'].includes(order.phase))
        footer.append(button('Request cancellation', () => request('request-cancel', 'Request cancellation')));
      if (!isCEO && order.paidAt && !order.refundAt && !order.refundRequested)
        footer.append(button('Request refund', () => request('request-refund', 'Request refund')));
      if (!isCEO && !order.delivery && order.phase === 'received' && !order.transferRequested)
        footer.append(button('Request branch transfer', () => request('request-transfer', 'Request branch transfer', true)));
      if (isCEO) for (const [kind, pending] of [['cancel', order.cancelRequested], ['refund', order.refundRequested], ['transfer', order.transferRequested]]) {
        if (!pending) continue;
        footer.append(button('Decline ' + kind + ' request', () => open('Decline ' + kind + ' request', 'Save decision', form => {
          control(form, 'Reason', 'reason', { required: true, maxLength: 120 });
        }, form => submit({ ...mutation, action: 'dismiss-request', kind, reason: form.get('reason') }, 'Decision recorded.'))));
      }
      if (isCEO && !order.delivery && order.phase === 'received')
        footer.append(button('Transfer pickup order', () => open('Transfer pickup order', 'Transfer order', form => {
          control(form, 'Destination branch', 'destination', { values: data.branches.filter(branch => branch.id !== order.branch).map(branch => [branch.id, branch.name]) });
        }, form => submit({ ...mutation, action: 'transfer', destination: form.get('destination') }, 'Pickup order transferred.'))));
      if (isCEO && order.paidAt && !order.refundAt)
        footer.append(button('Record completed refund', () => open('Record completed refund', 'Record refund', form => {
          form.append(element('p', 'Issue the refund through your wallet or payment provider first. Enter its confirmation details here.'));
          control(form, 'Amount refunded (GH₵)', 'amount', { type: 'number', min: '0.01', max: String(order.total / 100), step: '0.01', required: true });
          control(form, 'Refund confirmation reference', 'reference', { required: true, maxLength: 80 });
        }, form => submit({ ...mutation, action: 'record-refund', amount: currencyField(form.get('amount')), reference: form.get('reference') }, 'Refund recorded.'))));
      for (const next of order.transitions) footer.append(button(statusName(next), () => {
        open('Update order to ' + statusName(next).toLowerCase(), 'Apply status', form => {
          form.append(element('p', next === 'confirmed' ? 'Confirmation deducts product quantities from branch stock.'
            : next === 'cancelled' ? 'Check the payment records before cancelling. Cancellation releases reserved stock.' : 'Confirm that this order has reached the selected stage.'));
        }, () => submit({ ...mutation, action: 'transition', status: next }, 'Order status updated.'));
      }));
      if (!order.paidAt && !['received', 'cancelled'].includes(order.phase) && order.paymentChoice === 'direct-transfer') {
        footer.append(button('Verify wallet transfer', () => open('Verify wallet transfer', 'Record verified payment', form => {
          form.append(element('p', 'Find the transfer in the business wallet history and compare the actual amount and reference.'));
          control(form, 'Amount received (GH₵)', 'amount', { type: 'number', step: '0.01', min: '0.01', required: true });
          control(form, 'Wallet transaction reference', 'reference', { value: order.transferReference, required: true, maxLength: 80 });
        }, form => submit({ ...mutation, action: 'verify-transfer', amount: currencyField(form.get('amount')), reference: form.get('reference') }, 'Wallet payment verified.'))));
      }
      if (!order.paidAt && !['received', 'cancelled'].includes(order.phase) && (!order.paymentChoice || order.paymentChoice === 'at-fulfillment')) {
        footer.append(button('Record payment', () => open('Record payment received', 'Record ' + money(order.total), form => {
          form.append(element('p', 'Confirm that the full amount was received. This records payment in the dashboard.'));
          control(form, 'Payment method', 'method', { values: ['Cash', 'Mobile money', 'Card', 'Bank transfer', 'Other'].map(item => [item, item]) });
        }, form => submit({ ...mutation, action: 'record-payment', method: form.get('method') }, 'Payment recorded.'))));
      }
      if (order.paidAt && !order.refundAt && isCEO && (!order.paymentChoice || order.paymentChoice === 'at-fulfillment')) {
        footer.append(button('Correct payment record', () => open('Correct a payment record', 'Clear recorded payment', form => {
          form.append(element('p', 'This clears a mistaken entry in the dashboard. Use your payment provider or cash process for refunds.'));
          control(form, 'Reason', 'reason', { required: true, maxLength: 120 });
        }, form => submit({ ...mutation, action: 'correct-payment', reason: form.get('reason') }, 'Payment record corrected.'))));
      }
      form.append(footer, element('h3', 'Order history'), table(['Time', 'Person', 'Action'],
        order.history.slice().reverse().map(event => [date(event.at), event.by, event.action])));
    });
  }
  function ordersView() {
    const filter = element('div', undefined, 'management-controls');
    const search = control(filter, 'Search orders', 'search', { type: 'search' });
    const phase = control(filter, 'Status', 'phase', { values: [['active', 'Active orders'], ['transfers', 'Transfers to verify'], ['', 'All statuses'], ...phases.map(value => [value, statusName(value)])], value: orderViewFilter });
    filter.append(button('Record order', orderEditor, 'management-primary'));
    const results = element('div');
    const show = () => {
      const records = allOrders().filter(order => (!phase.value || (phase.value === 'active' ? active(order) : phase.value === 'transfers' ? awaitingTransfer(order) : order.phase === phase.value))
        && [order.id, order.customer, order.reference].join(' ').toLowerCase().includes(search.value.trim().toLowerCase()));
      results.replaceChildren(table(['Order', 'Customer', 'Branch', 'Created', 'Status', 'Total', 'Payment', 'Details'], records.map(order => [
        order.id.slice(0, 8).toUpperCase(), order.customer, data.branches.find(branch => branch.id === order.branch)?.name || order.branch, date(order.createdAt),
        badge(statusName(order.phase)), money(order.total), badge(order.paidAt ? 'Recorded' : 'Unpaid'), button('View order', () => viewOrder(order)),
      ])));
    };
    search.addEventListener('input', show);
    phase.addEventListener('change', () => { orderViewFilter = phase.value; show(); });
    body.append(element('p', 'Online orders arrive here automatically. Record orders received in person or through WhatsApp with New order.'), filter, results); show();
  }

  function finance() {
    const controls = element('div', undefined, 'management-controls');
    const period = control(controls, 'Reporting period', 'period', { values: [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days']], value: '30' });
    const result = element('div');
    const show = () => {
      const orders = allOrders();
      const paid = orders.filter(order => filterDate(period.value, order.paidAt));
      const completed = orders.filter(order => order.phase === 'completed' && filterDate(period.value, order.history.find(event => event.action === 'Order completed')?.at));
      const refunds = orders.filter(order => filterDate(period.value, order.refundAt)).reduce((sum, order) => sum + order.refundAmount, 0);
      const due = orders.filter(order => ['confirmed', 'preparing', 'ready', 'dispatched', 'completed'].includes(order.phase) && !order.paidAt && filterDate(period.value, order.createdAt));
      const amounts = group => group.reduce((sum, order) => sum + order.total, 0);
      const days = new Map();
      for (const order of paid) {
        const day = order.paidAt.slice(0, 10);
        const row = days.get(day) || [0, 0];
        row[0]++; row[1] += order.total; days.set(day, row);
      }
      const rows = [...days].sort(([a], [b]) => b.localeCompare(a));
      const report = table(['Payment date (GMT)', 'Payments', 'Amount recorded'], rows.map(([day, [count, total]]) => [day, String(count), money(total)]));
      result.replaceChildren(metrics([['Payments recorded', money(amounts(paid))], ['Completed order value', money(amounts(completed))],
        ['Refunds recorded', money(refunds)], ['Net recorded receipts', money(amounts(paid) - refunds)],
        ['Unpaid confirmed order value', money(amounts(due))]]),
      element('p', 'Payment and refund totals use their recorded dates. Net receipts subtract refunds in the same reporting period. Completed order value uses the completion date. Unpaid order value uses the order date. Figures cover orders recorded in this dashboard.'),
      element('h2', 'Daily recorded payments'), report,
      button('Download daily totals CSV', async () => {
        try {
          await save({ action: 'record-export', branch: selectedBranch, period: Number(period.value) });
          downloadCsv('dek450-daily-payments.csv', [['Date (GMT)', 'Payments', 'Amount (GHS)'],
            ...rows.map(([day, [count, total]]) => [day, count, (total / 100).toFixed(2)])]);
        } catch (failure) {
          if (failure.status === 401) onExpired('Sign in again to continue.');
          else announce('The report could not be exported. Please retry.', true);
        }
      }));
    };
    period.addEventListener('change', show);
    body.append(controls, result); show();
  }

  function history() {
    const events = selected().flatMap(branch => [
      ...branch.stock.filter(row => row.updatedAt).map(row => ({ at: row.updatedAt, by: row.by, action: 'Stock or price updated · ' + (data.products.find(p => p.id === row.id)?.name || row.id), branch: branch.name })),
      ...branch.orders.flatMap(order => order.history.map(event => ({ ...event, branch: branch.name, action: event.action + ' · ' + order.id.slice(0, 8).toUpperCase() }))),
    ]);
    if (isCEO) {
      events.push(...(data.events ?? []).filter(event => selectedBranch === 'all' || event.branch === selectedBranch), ...data.accounts.filter(item => item.updatedAt).map(item => ({ at: item.updatedAt, by: 'CEO', action: 'Account updated · ' + item.name, branch: data.branches.find(b => b.id === item.branch)?.name || item.branch })),
        ...data.products.filter(item => item.updatedAt).map(item => ({ at: item.updatedAt, by: item.by, action: 'Product details updated · ' + item.name, branch: 'Shared catalogue' })));
    }
    body.append(element('p', 'Recent order events and the latest changes to stock, products and accounts.'),
      table(['Time', 'Branch', 'Person', 'Activity'], events.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 100).map(event => [date(event.at), event.branch, event.by, event.action])));
  }
  function accountEditor(account) {
    open(account ? 'Manage branch account' : 'Create branch account', 'Save account', form => {
      const email = control(form, 'Email address', 'email', { type: 'email', required: true, value: account?.email, maxLength: 254 });
      email.readOnly = !!account;
      control(form, 'Staff name', 'name', { required: true, value: account?.name, maxLength: 80 });
      for (const branch of data.branches) {
        const assigned = control(form, branch.name, 'branches', { type: 'checkbox', value: branch.id });
        assigned.checked = (account?.branches ?? []).includes(branch.id);
      }
      control(form, 'Access', 'active', { values: [['yes', 'Active'], ['no', 'Disabled']], value: account && !account.active ? 'no' : 'yes' });
      control(form, account ? 'New temporary password (optional)' : 'Temporary password', 'password', { type: 'password', minLength: 15, maxLength: 256, required: !account });
      form.append(element('p', 'Share a temporary password privately with the staff member. They must change it at their next sign-in. Saving ends their current session.'));
    }, form => submit({ ...Object.fromEntries(form), action: 'account', branches: form.getAll('branches'), active: form.get('active') === 'yes', version: account?.version || 0 }, 'Branch account saved.'));
  }
  function accounts() {
    body.append(button('Create branch account', () => accountEditor(), 'management-primary'),
      table(['Name', 'Email', 'Branch', 'Access', 'Actions'], data.accounts.map(account => [
        account.name, account.email, (account.branches ?? [account.branch]).map(id => data.branches.find(b => b.id === id)?.name ?? id).join(', '),
        badge(!account.active ? 'Disabled' : account.temporary ? 'Password change required' : 'Active'),
        button('Manage account', () => accountEditor(account)),
      ])));
  }
  function settings() {
    body.append(table(['Branch', 'Hours', 'Checkout', 'Actions'], (data.settings ?? []).map(setting => {
      const branch = data.branches.find(item => item.id === setting.id);
      return [branch?.name ?? setting.id, setting.hours, setting.open ? 'Open' : 'Paused',
        button('Edit branch settings', () => open('Edit ' + (branch?.name ?? setting.id), 'Save settings', form => {
          control(form, 'Posted hours', 'hours', { value: setting.hours, required: true, maxLength: 80 });
          for (const [key, label] of [['open', 'Checkout'], ['pickup', 'Branch pickup'], ['delivery', 'Rider delivery']])
            control(form, label, key, { values: [['yes', 'Enabled'], ['no', 'Disabled']], value: setting[key] ? 'yes' : 'no' });
          const mode = control(form, 'Delivery zones', 'zoneMode', { values: [['default', 'Use default zones and rates'], ['custom', 'Use branch zones and rates']],
            value: Array.isArray(setting.zones) ? 'custom' : 'default' });
          const lines = control(form, 'One zone per line, followed by a vertical bar and its fee in GH₵', 'zones', { type: 'textarea', maxLength: 1400,
            value: (setting.zones ?? []).map(([name, fee]) => name + ' | ' + (fee === null ? '' : (fee / 100).toFixed(2))).join('\n') });
          const sync = () => {
            lines.closest('label').hidden = mode.value !== 'custom';
            lines.required = mode.value === 'custom';
          };
          mode.addEventListener('change', sync);
          sync();
        }, form => {
          const zones = form.get('zoneMode') === 'default' ? null : String(form.get('zones')).split(/\r?\n/).filter(line => line.trim()).map(line => {
            const parts = line.split('|').map(part => part.trim());
            if (parts.length !== 2 || !parts[0] || (parts[1] && !/^\d+(?:\.\d{1,2})?$/.test(parts[1])))
              throw new Error('Enter each zone like Klagon | 25.00. Leave the fee after the bar blank for a branch quote.');
            return { name: parts[0], fee: currencyField(parts[1]) };
          });
          return submit({ action: 'branch-settings', branch: setting.id, version: setting.version, zones,
            hours: form.get('hours'), open: form.get('open') === 'yes', pickup: form.get('pickup') === 'yes',
            delivery: form.get('delivery') === 'yes' }, 'Branch settings saved. The storefront now uses this update.');
        }))];
    })));
  }
  function changePassword() {
    const sharedCode = data.me.sharedCode;
    body.append(element('p', temporary
      ? sharedCode ? 'Choose your personal password to open the branch workspace.' : 'Set up your authenticator and choose a new password to open the branch workspace.'
      : 'Change your branch password.'));
    const start = button(temporary ? 'Set up sign-in' : 'Change password', async () => {
      start.disabled = true;
      try {
        const enrollment = temporary && !sharedCode ? await save({ action: 'enroll-mfa' }) : null;
        open(temporary ? 'Set up sign-in' : 'Change branch password', 'Save password', form => {
          if (enrollment) {
            form.append(element('p', 'In your authenticator app, add a time-based account named Dek450 and enter this setup key. Keep the key private.'));
            form.append(element('code', enrollment.seed));
          } else if (!temporary) control(form, 'Current password', 'current', { type: 'password', maxLength: 256, required: true }).autocomplete = 'current-password';
          if (sharedCode) control(form, 'DEK450PHARM sign-in code', 'code', { type: 'password', required: true, maxLength: 128 }).autocomplete = 'off';
          else control(form, 'Authenticator code', 'code', { required: true, maxLength: 6 }).pattern = '[0-9]{6}';
          control(form, 'New password', 'password', { type: 'password', minLength: 15, maxLength: 256, required: true });
          control(form, 'Confirm new password', 'confirm', { type: 'password', minLength: 15, maxLength: 256, required: true });
        }, form => {
          if (form.get('password') !== form.get('confirm')) throw new Error('The two passwords must match.');
          submit({ action: 'password', password: form.get('password'), code: form.get('code'), current: form.get('current') }, 'Password changed.');
        });
      } catch (failure) { announce(failure.message || 'Sign-in setup is unavailable.', true); }
      finally { start.disabled = false; }
    }, 'management-primary');
    body.append(start);
  }
  let toolsReady = false;
  async function storefrontTools() {

    savedTools.hidden = false;
    if (toolsReady) return;
    savedTools.textContent = 'Loading storefront tools…';
    try {
      await loadTools(savedTools, data.products);
      toolsReady = true;
    } catch (failure) {
      savedTools.textContent = '';
      if (failure.status === 401) onExpired('Sign in again to continue.');
      else savedTools.append(button('Retry storefront tools', storefrontTools));
    }
  }
  function render(focus = false) {
    if (closed) return;
    productLoad = undefined;
    exitProductDraft = undefined;
    heading.textContent = temporary ? 'Set up sign-in' : view === 'password' ? 'Change password' : actions[view];
    menu.replaceChildren();
    if (!temporary) for (const key of sections) {
      const item = withIcon(button(actions[key], () => navigateTo(key)), sectionIcons[key]);
      if (key === view) item.setAttribute('aria-current', 'page');
      menu.append(item);
    }
    if (!isCEO && !temporary) {
      const item = withIcon(button('Change password', () => { setMenuOpen(false); view = 'password'; render(true); }), 'settings');
      if (view === 'password') item.setAttribute('aria-current', 'page');
      menu.append(item);
    }
    headerActions.replaceChildren();
    if (!temporary && view !== 'tools' && view !== 'password') {
      if (isCEO && view !== 'accounts') {
        const scope = control(headerActions, 'Branch', 'branch', { values: [['all', 'Both branches'], ...data.branches.map(branch => [branch.id, branch.name])], value: selectedBranch });
        scope.addEventListener('change', () => { selectedBranch = scope.value; render(); });
      } else if (!isCEO) {
        headerActions.append(element('span', data.branches[0]?.name || data.me.name));
        if (data.me.branches?.length > 1) headerActions.append(button('Switch branch', switchBranch));
      }
      headerActions.append(button('Refresh', () => refresh().catch(failure => {
        if (failure.status === 401) onExpired('Sign in again to continue.');
        else announce('Could not refresh the records. Please retry.', true);
      })));
    }
    header.classList.toggle('management-hero', !temporary && view === 'overview');
    if (!temporary) headerActions.prepend(button('Quick search', quickSearch, 'management-quick-search'));
    body.replaceChildren(); savedTools.hidden = true;
    if (temporary || view === 'password') changePassword();
    else {
      if (data.limited || selected().some(branch => branch.limited)) body.append(element('p', 'This view reached its record limit. Totals cover the records loaded.', 'management-empty'));
      ({ overview, pos:()=>{
        const switchStore=element('a','Open PK Green POS ↗');switchStore.href='https://br-wild-truth-bd6upfbt-pkcounter.compute.c-8.us-east-2.aws.neon.tech/';switchStore.target='_blank';switchStore.rel='noopener';body.append(switchStore);
        if(selectedBranch==='all')return body.append(element('p','Choose a branch to begin.'));
        mountTill(body,{...selected()[0],cashier:data.me.name},data.products,save,refresh);
      }, inventory, orders: ordersView, finance, history, accounts, settings, tools: storefrontTools })[view]();
    }
    if (focus) {
      heading.focus();
      if (window.matchMedia('(prefers-reduced-motion: no-preference)').matches) {
        body.getAnimations().forEach(animation => animation.cancel());
        body.animate([{ opacity: 0.68, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' }],
          { duration: 210, easing: 'ease-out' });
      }
    }
  }
  render();
  document.addEventListener('keydown', onSearchShortcut);
  return () => {
    closed = true;
    document.removeEventListener('keydown', onSearchShortcut);
    if (dialog.open) dialog.close();
  };
}

function mountTill(root,branch,products,save,refresh,brand='DEK450 Pharmacy'){
  const box=document.createElement('section');
  root.append(box);
  const panel=box.attachShadow({mode:'open'});
  panel.innerHTML=`<style>
  :host{display:block;min-width:0;color:#142e2b;font:15px system-ui}
  *{box-sizing:border-box}main{display:grid;grid-template-columns:1.3fr minmax(290px,1fr);gap:16px}
  article,aside{min-width:0;background:white;padding:18px;border:1px solid #dce6e1;border-radius:14px}
  button,input,select{font:inherit;color:inherit;padding:11px;border:1px solid #cbd9d3;background:white;border-radius:8px;max-width:100%}
  button{cursor:pointer;font-weight:600}button:hover{background:#e7f4ec}button:disabled{opacity:.52;cursor:default}
  input,select{width:100%}h3{margin:0 0 14px;font-size:19px}small{display:block;color:#536c64;margin:5px 0}
  #items{max-height:52vh;overflow:auto}#items button{display:block;width:100%;text-align:left;border:0;border-radius:0;border-bottom:1px solid #e1ebe6;padding:14px 4px;overflow-wrap:anywhere}
  #items button::after{content:'＋';float:right;margin-top:-35px;color:#126c54;font-size:21px}
  #items button{padding-right:26px}#items button::after{margin-right:-24px}
  #pay{background:#075744;color:white;width:100%;margin-top:15px;min-height:50px}
  #cart>div{border-bottom:1px solid #dae4df;padding:10px 0;overflow-wrap:anywhere}
  #cart button{min-width:40px}strong{display:block;font-size:24px;margin:18px 0}
  label{display:block;margin-top:9px}p{line-height:1.5}#note{color:#8c411f}
  @media(max-width:850px){main{grid-template-columns:100%}#items{max-height:28vh}article,aside{padding:12px}}
  </style><main><article><h3></h3><input type=search id=q placeholder="Search or scan product code" aria-label="Search or scan product code"><div id=items></div></article>
  <aside><h3>Current sale</h3><div id=cart></div><strong></strong>
  <label>Payment received<select id=method><option>Cash</option><option>Mobile money</option><option>Card</option><option>Split</option></select></label>
  <div id=parts hidden></div><small>Record only payments already received.</small>
  <label>Receipt width<select id=paper><option>80 mm</option><option>58 mm</option></select></label>
  <button id=pay>Complete sale</button><p role=status id=note></p><div id=history></div></aside></main>`;
  const el=s=>panel.querySelector(s),q=el('#q'),note=el('#note'),pay=el('#pay'),method=el('#method');
  const money=n=>'GH₵ '+(n/100).toFixed(2);
  const catalog=new Map(products.map(p=>[p.id,p]));
  const stock=branch.stock.filter(r=>catalog.has(r.id)&&Number.isInteger(r.quantity)&&r.quantity>0&&Number.isInteger(r.price)&&r.price>0);
  const cart=new Map(),methods=['Cash','Mobile money','Card'];
  const key='counter-v1/'+brand+'/'+branch.id+'/'+branch.cashier;
  const make=(tag,text,parent)=>{const n=document.createElement(tag);n.textContent=text;parent.append(n);return n};
  const btn=(label,parent,fn)=>{const b=make('button',label,parent);b.type='button';b.onclick=fn;return b};
  const inputs=methods.map(m=>{const input=make('input','',make('label',m,el('#parts')));input.type='number';input.min='0';input.step='0.01';return input});
  let pending=null,total=0;
  try{pending=JSON.parse(sessionStorage.getItem(key))}catch{}
  el('h3').textContent=branch.name+' · Counter';
  const code=r=>[r.id,catalog.get(r.id).barcode].filter(Boolean).map(x=>String(x).toLowerCase());
  function change(r,delta){
    if(pending)return;
    const n=(cart.get(r.id)?.quantity||0)+delta;
    if(n>Math.min(999,r.quantity)||(!cart.has(r.id)&&cart.size>=12)){note.textContent='Check stock or the 12-item limit.';return}
    if(n)cart.set(r.id,{id:r.id,price:r.price,quantity:n});else cart.delete(r.id);
    note.textContent='';q.value='';draw();search();q.focus();
  }
  function search(){
    const term=q.value.trim().toLowerCase(),list=el('#items');list.replaceChildren();
    const rows=stock.filter(r=>code(r).some(c=>c.includes(term))||catalog.get(r.id).name.toLowerCase().includes(term));
    for(const r of rows.slice(0,60)){
      const b=btn(catalog.get(r.id).name,list,()=>change(r,1));
      make('small',money(r.price)+'  ·  '+r.quantity+' in stock',b);
    }
    if(!rows.length)make('p','No matching stock with a confirmed price.',list);
  }
  q.oninput=search;q.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();const rows=stock.filter(r=>code(r).includes(q.value.trim().toLowerCase()));if(rows.length===1)change(rows[0],1);else note.textContent='Select a matching item.'}};
  function draw(){
    const list=el('#cart');list.replaceChildren();total=0;
    if(!cart.size)make('small','Add an item to begin.',list);
    for(const l of cart.values()){
      const r=stock.find(x=>x.id===l.id),line=make('div',catalog.get(l.id)?.name||l.id,list);
      make('small',l.quantity+' × '+money(l.price)+' = '+money(l.price*l.quantity),line);
      if(!pending){btn('−',line,()=>change(r,-1));btn('+',line,()=>change(r,1))}
      total+=l.price*l.quantity;
    }
    el('strong').textContent=money(total);pay.disabled=!total;
    el('#parts').hidden=method.value!=='Split';
    method.disabled=q.disabled=!!pending;inputs.forEach(i=>i.disabled=!!pending);
    pay.textContent=pending?'Retry same sale':'Complete sale';
  }
  method.onchange=draw;
  function print(s){
    const win=window.open('','_blank');if(!win){note.textContent='Allow pop-ups to print.';return}
    const doc=win.document;doc.title=s.reference;
    make('style','@page{margin:2mm}body{width:'+(el('#paper').value==='58 mm'?48:70)+'mm;font:12px monospace;overflow-wrap:anywhere;margin:0}h2{font-size:16px}',doc.head);
    make('h2',brand,doc.body);
    for(const t of [branch.name,s.reference,new Date(s.createdAt).toLocaleString('en-GH',{timeZone:'Africa/Accra'}),...s.lines.map(l=>l.name+' · '+l.quantity+' × '+money(l.price)+' = '+money(l.quantity*l.price)),'Total '+money(s.total),s.refundAt?'Refund recorded':s.paidAt?'Paid · '+s.payment:'Payment unconfirmed'])make('p',t,doc.body);
    win.print();
  }
  function history(){
    const h=el('#history');h.replaceChildren();
    for(const s of branch.orders.filter(o=>o.ticket).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,5))
      btn('Print '+s.reference+' · '+money(s.total),h,()=>print(s));
  }
  pay.onclick=async()=>{
    if(!navigator.onLine){note.textContent='Reconnect to complete the sale.';return}
    if(!pending){
      const tender=Object.fromEntries(methods.map((m,i)=>[m,method.value==='Split'?Math.round(100*Number(inputs[i].value)):method.value===m?total:0]));
      if(inputs.some(i=>method.value==='Split'&&!i.validity.valid)||Object.values(tender).reduce((a,b)=>a+b,0)!==total){note.textContent='Payments must equal the total.';return}
      const request={action:'pos-sale',id:crypto.randomUUID(),branch:branch.id,lines:[...cart.values()],tender};
      try{sessionStorage.setItem(key,JSON.stringify(request))}catch{note.textContent='Allow session storage to continue.';return}
      pending=request;
    }
    draw();pay.disabled=true;note.textContent='Saving…';
    try{
      const result=await save(pending);
      if(result?.sale?.id!==pending.id)throw Error();
      sessionStorage.removeItem(key);pending=null;cart.clear();
      branch.orders=[result.sale,...branch.orders.filter(s=>s.id!==result.sale.id)];history();
      note.textContent='Sale saved. Refreshing stock…';
      try{await refresh()}catch{note.textContent='Sale saved. Refresh before selling again.'}
    }catch(e){
      if([400,422].includes(e.status)){sessionStorage.removeItem(key);pending=null;cart.clear();note.textContent='Sale rejected. Refresh stock and check prices.'}
      else note.textContent='Unconfirmed. Check Orders or retry this same sale.';
      draw();
    }
  };
  if(pending){
    pending.lines.forEach(l=>cart.set(l.id,l));method.value='Split';methods.forEach((m,i)=>inputs[i].value=pending.tender[m]/100);
    note.textContent='Check Orders before retrying this sale.';
  }
  draw();search();history();
}
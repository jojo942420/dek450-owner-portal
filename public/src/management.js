const money = value => new Intl.NumberFormat('en-GH', { style: 'currency', currency: 'GHS' }).format(value / 100);
const date = value => new Intl.DateTimeFormat('en-GH', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Accra' }).format(new Date(value));
const statusName = value => ({ received: 'Received', confirmed: 'Confirmed', ready: 'Ready for pickup', dispatched: 'Dispatched', completed: 'Completed', cancelled: 'Cancelled' })[value] || value;
const active = order => !['completed', 'cancelled'].includes(order.phase);
const stockFlag = row => row.quantity === null ? 'Unrecorded' : row.quantity === 0 ? 'Out of stock' : row.quantity <= row.threshold ? 'Low stock' : 'In stock';
const filterDate = (days, value) => value && Date.parse(value) >= Date.now() - Number(days) * 86400000;
const phases = ['received', 'confirmed', 'ready', 'dispatched', 'completed', 'cancelled'];
const actions = { overview: 'Overview', inventory: 'Products & stock', orders: 'Orders', finance: 'Finance', history: 'Activity', accounts: 'Branch accounts', tools: 'Storefront tools' };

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
  for (const label of headers) {
    const cell = element('th', label); cell.scope = 'col'; header.append(cell);
  }
  grid.append(element('thead')); grid.tHead.append(header);
  const body = element('tbody');
  for (const values of rows) {
    const row = element('tr');
    for (const value of values) {
      const cell = element('td');
      if (value instanceof Node) cell.append(value);
      else cell.textContent = value;
      row.append(cell);
    }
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

export function mountManagement({ root, read, save, initial, onSignOut, onExpired, loadTools }) {
  let data = initial;
  let view = 'overview';
  let selectedBranch = data.me.role === 'branch' ? data.me.branch : 'all';
  let busy = false;
  let closed = false;
  const isCEO = data.me.role === 'ceo';
  const temporary = data.me.temporary;
  const sections = isCEO ? Object.keys(actions) : ['overview', 'inventory', 'orders', 'finance', 'history'];
  const frame = element('div', undefined, 'management');
  const nav = element('nav', undefined, 'management-nav');
  nav.setAttribute('aria-label', 'Management sections');
  const identity = element('div', undefined, 'management-brand');
  identity.append(element('strong', 'Dek450 Pharm'), element('small', isCEO ? 'CEO workspace' : 'Branch workspace'));
  nav.append(identity);
  const menu = element('div', undefined, 'management-menu');
  nav.append(menu);
  const logout = button('Sign out', onSignOut);
  logout.id = 'sign-out';
  nav.append(logout);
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

  function overview() {
    const records = selected();
    const orders = allOrders();
    const low = records.reduce((total, branch) => total + branch.stock.filter(row => row.quantity !== null && row.quantity <= row.threshold).length, 0);
    body.append(metrics([['Catalogue products', data.products.length], ['Active orders', orders.filter(active).length],
      ['Low or out of stock', low], ['Payments recorded', money(orders.filter(order => order.paidAt).reduce((sum, order) => sum + order.total, 0))]]));
    const alerts = element('section', undefined, 'management-panel');
    alerts.append(element('h2', 'Alerts'));
    const alertRows = [];
    for (const branch of records) {
      for (const row of branch.stock.filter(value => value.quantity !== null && value.quantity <= value.threshold)) {
        alertRows.push([branch.name, data.products.find(p => p.id === row.id)?.name || row.id, badge(stockFlag(row)), String(row.quantity)]);
      }
    }
    if (alertRows.length) alerts.append(table(['Branch', 'Product', 'Alert', 'Units'], alertRows));
    else alerts.append(element('p', 'No low-stock alerts among records with a confirmed quantity.', 'management-empty'));
    const unrecorded = records.reduce((sum, branch) => sum + branch.stock.filter(row => row.quantity === null).length, 0);
    if (unrecorded) alerts.append(element('p', unrecorded + ' branch stock records still need a quantity.'));
    body.append(alerts);
    const comparison = element('section', undefined, 'management-panel');
    comparison.append(element('h2', isCEO ? 'Branch comparison' : 'Branch performance'),
      table(['Branch', 'Items with known stock', 'Active orders', 'Completed orders', 'Recorded payments'], records.map(branch => [
        branch.name, String(branch.stock.filter(row => row.quantity !== null).length), String(branch.orders.filter(active).length),
        String(branch.orders.filter(order => order.phase === 'completed').length),
        money(branch.orders.filter(order => order.paidAt).reduce((sum, order) => sum + order.total, 0)),
      ])));
    body.append(comparison);
  }

  function productEditor(product) {
    open(product ? 'Edit product' : 'Add product', 'Save product', form => {
      const code = control(form, 'Product code', 'id', { value: product?.id, required: true, maxLength: 90 });
      code.readOnly = !!product;
      code.pattern = '[a-z0-9]+(?:-[a-z0-9]+)*';
      control(form, 'Product name', 'name', { value: product?.name, required: true, maxLength: 120 });
      control(form, 'Category', 'category', { value: product?.category, required: true, maxLength: 80 });
      control(form, 'Brand', 'brand', { value: product?.brand, maxLength: 80 });
      control(form, 'Pack size', 'pack', { value: product?.pack, maxLength: 100 });
      control(form, 'Description', 'description', { type: 'textarea', value: product?.description, maxLength: 800 });
    }, form => submit({ ...Object.fromEntries(form), action: 'product', create: !product, version: product?.version ?? 0 }, 'Product saved.'));
  }
  function stockEditor(branch, product, row) {
    open(product.name + ' · ' + branch.name, 'Save price and stock', form => {
      form.append(element('p', 'Leave price or quantity blank if it is unconfirmed.'));
      control(form, 'Branch price (GH₵)', 'price', { type: 'number', min: '0.01', max: '1000000', step: '0.01', value: row.price === null ? '' : row.price / 100 });
      control(form, 'Stock quantity', 'quantity', { type: 'number', min: '0', max: '999999', step: '1', value: row.quantity });
      control(form, 'Low-stock threshold', 'threshold', { type: 'number', min: '0', max: '999999', step: '1', value: row.threshold, required: true });
    }, form => submit({ action: 'stock', branch: branch.id, id: product.id, version: row.version,
      price: currencyField(form.get('price')), quantity: form.get('quantity') === '' ? null : Number(form.get('quantity')),
      threshold: Number(form.get('threshold')) }, 'Branch price and stock saved.'));
  }
  function inventory() {
    const filters = element('div', undefined, 'management-controls');
    const search = control(filters, 'Search products', 'search', { type: 'search' });
    const categories = [...new Set(data.products.map(item => item.category))].sort();
    const category = control(filters, 'Category', 'category', { values: [['', 'All categories'], ...categories.map(item => [item, item])] });
    const stock = control(filters, 'Stock status', 'status', { values: [['', 'All stock statuses'], ...['In stock', 'Low stock', 'Out of stock', 'Unrecorded'].map(item => [item, item])] });
    if (isCEO) filters.append(button('Add product', () => productEditor(), 'management-primary'));
    const results = element('div');
    const show = () => {
      const query = search.value.trim().toLowerCase();
      const products = new Map(data.products.map(product => [product.id, product]));
      const rows = selected().flatMap(branch => branch.stock.flatMap(row => {
        const item = products.get(row.id);
        if (!item || (category.value && item.category !== category.value) || (stock.value && stockFlag(row) !== stock.value)
          || ![item.name, item.id, item.brand].join(' ').toLowerCase().includes(query)) return [];
        const controls = element('div', undefined, 'management-row-actions');
        controls.append(button('Edit price & stock', () => stockEditor(branch, item, row)));
        if (isCEO) controls.append(button('Edit details', () => productEditor(item)));
        return [[item.name, item.category, branch.name, row.price === null ? 'Unconfirmed' : money(row.price), row.quantity ?? '—', badge(stockFlag(row)), controls]];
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
        badge(statusName(order.phase)), table(['Product', 'Units', 'Unit price'], order.lines.map(line => [line.name, String(line.quantity), money(line.price)])),
        element('p', 'Delivery ' + money(order.fee) + ' · Total ' + money(order.total)),
        element('p', order.paidAt ? 'Payment recorded · ' + order.payment + ' · ' + date(order.paidAt) : 'No payment recorded.'));
      const mutation = { id: order.id, branch: order.branch, version: order.version };
      const footer = element('div', undefined, 'management-controls');
      for (const next of order.transitions) footer.append(button(statusName(next), () => {
        open('Update order to ' + statusName(next).toLowerCase(), 'Apply status', form => {
          form.append(element('p', next === 'confirmed' ? 'Confirmation deducts product quantities from branch stock.'
            : next === 'cancelled' ? 'Cancellation releases any stock reserved for this order.' : 'Confirm that this order has reached the selected stage.'));
        }, () => submit({ ...mutation, action: 'transition', status: next }, 'Order status updated.'));
      }));
      if (!order.paidAt && !['received', 'cancelled'].includes(order.phase)) {
        footer.append(button('Record payment', () => open('Record payment received', 'Record ' + money(order.total), form => {
          form.append(element('p', 'Confirm that the full amount was received. This records payment in the dashboard.'));
          control(form, 'Payment method', 'method', { values: ['Cash', 'Mobile money', 'Card', 'Bank transfer', 'Other'].map(item => [item, item]) });
        }, form => submit({ ...mutation, action: 'record-payment', method: form.get('method') }, 'Payment recorded.'))));
      }
      if (order.paidAt && isCEO) {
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
    const phase = control(filter, 'Status', 'phase', { values: [['active', 'Active orders'], ['', 'All statuses'], ...phases.map(value => [value, statusName(value)])] });
    filter.append(button('Record order', orderEditor, 'management-primary'));
    const results = element('div');
    const show = () => {
      const records = allOrders().filter(order => (!phase.value || (phase.value === 'active' ? active(order) : order.phase === phase.value))
        && [order.id, order.customer, order.reference].join(' ').toLowerCase().includes(search.value.trim().toLowerCase()));
      results.replaceChildren(table(['Order', 'Customer', 'Branch', 'Created', 'Status', 'Total', 'Payment', 'Details'], records.map(order => [
        order.id.slice(0, 8).toUpperCase(), order.customer, data.branches.find(branch => branch.id === order.branch)?.name || order.branch, date(order.createdAt),
        badge(statusName(order.phase)), money(order.total), badge(order.paidAt ? 'Recorded' : 'Unpaid'), button('View order', () => viewOrder(order)),
      ])));
    };
    search.addEventListener('input', show);
    phase.addEventListener('change', show);
    body.append(element('p', 'Record incoming requests here to track fulfilment and payments. WhatsApp messages stay in WhatsApp.'), filter, results); show();
  }

  function finance() {
    const controls = element('div', undefined, 'management-controls');
    const period = control(controls, 'Reporting period', 'period', { values: [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days']], value: '30' });
    const result = element('div');
    const show = () => {
      const orders = allOrders();
      const paid = orders.filter(order => filterDate(period.value, order.paidAt));
      const completed = orders.filter(order => order.phase === 'completed' && filterDate(period.value, order.history.find(event => event.action === 'Order completed')?.at));
      const due = orders.filter(order => ['confirmed', 'ready', 'dispatched', 'completed'].includes(order.phase) && !order.paidAt && filterDate(period.value, order.createdAt));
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
        ['Unpaid confirmed order value', money(amounts(due))]]),
      element('p', 'Payment totals use the date staff recorded receipt. Completed order value uses the completion date. Unpaid order value uses the order date. Figures cover orders recorded in this dashboard.'),
      element('h2', 'Daily recorded payments'), report,
      button('Download daily totals CSV', () => downloadCsv('dek450-daily-payments.csv', [['Date (GMT)', 'Payments', 'Amount (GHS)'],
        ...rows.map(([day, [count, total]]) => [day, count, (total / 100).toFixed(2)])])));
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
      events.push(...data.accounts.filter(item => item.updatedAt).map(item => ({ at: item.updatedAt, by: 'CEO', action: 'Account updated · ' + item.name, branch: data.branches.find(b => b.id === item.branch)?.name || item.branch })),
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
      control(form, 'Assigned branch', 'branch', { values: data.branches.map(branch => [branch.id, branch.name]), value: account?.branch });
      control(form, 'Access', 'active', { values: [['yes', 'Active'], ['no', 'Disabled']], value: account && !account.active ? 'no' : 'yes' });
      control(form, account ? 'New temporary password (optional)' : 'Temporary password', 'password', { type: 'password', minLength: 12, maxLength: 256, required: !account });
      form.append(element('p', 'Share a temporary password privately with the staff member. They must change it at their next sign-in. Saving ends their current session.'));
    }, form => submit({ ...Object.fromEntries(form), action: 'account', active: form.get('active') === 'yes', version: account?.version || 0 }, 'Branch account saved.'));
  }
  function accounts() {
    body.append(button('Create branch account', () => accountEditor(), 'management-primary'),
      table(['Name', 'Email', 'Branch', 'Access', 'Actions'], data.accounts.map(account => [
        account.name, account.email, data.branches.find(b => b.id === account.branch)?.name || account.branch,
        badge(!account.active ? 'Disabled' : account.temporary ? 'Password change required' : 'Active'),
        button('Manage account', () => accountEditor(account)),
      ])));
  }
  function changePassword() {
    body.append(element('p', temporary ? 'Set a new password to open your branch workspace.' : 'Change your branch password.'));
    body.append(button('Set new password', () => open('Set branch password', 'Save password', form => {
      control(form, 'New password', 'password', { type: 'password', minLength: 12, maxLength: 256, required: true });
      control(form, 'Confirm new password', 'confirm', { type: 'password', minLength: 12, maxLength: 256, required: true });
    }, form => {
      if (form.get('password') !== form.get('confirm')) throw new Error('The two passwords must match.');
      submit({ action: 'password', password: form.get('password') }, 'Password changed.');
    }), 'management-primary'));
  }
  let toolsReady = false;
  async function storefrontTools() {
    body.append(element('p', 'Manage published website availability, delivery settings and assistant learning. Internal management prices and quantities are kept separately from the public catalogue.'));
    savedTools.hidden = false;
    if (toolsReady) return;
    savedTools.textContent = 'Loading storefront tools…';
    try {
      await loadTools(savedTools);
      toolsReady = true;
    } catch (failure) {
      savedTools.textContent = '';
      if (failure.status === 401) onExpired('Sign in again to continue.');
      else savedTools.append(button('Retry storefront tools', storefrontTools));
    }
  }
  function render(focus = false) {
    if (closed) return;
    heading.textContent = temporary ? 'Change temporary password' : actions[view];
    menu.replaceChildren();
    if (!temporary) for (const key of sections) {
      const item = button(actions[key], () => { view = key; render(true); });
      if (key === view) item.setAttribute('aria-current', 'page');
      menu.append(item);
    }
    if (!isCEO && !temporary) {
      const item = button('Change password', () => { heading.textContent = 'Change password'; body.replaceChildren(); changePassword(); heading.focus(); });
      menu.append(item);
    }
    headerActions.replaceChildren();
    if (!temporary && view !== 'tools') {
      if (isCEO && view !== 'accounts') {
        const scope = control(headerActions, 'Branch', 'branch', { values: [['all', 'Both branches'], ...data.branches.map(branch => [branch.id, branch.name])], value: selectedBranch });
        scope.addEventListener('change', () => { selectedBranch = scope.value; render(); });
      } else if (!isCEO) {
        headerActions.append(element('span', data.branches[0]?.name || data.me.name));
      }
      headerActions.append(button('Refresh', () => refresh().catch(failure => {
        if (failure.status === 401) onExpired('Sign in again to continue.');
        else announce('Could not refresh the records. Please retry.', true);
      })));
    }
    body.replaceChildren(); savedTools.hidden = true;
    if (temporary) changePassword();
    else {
      if (data.limited || selected().some(branch => branch.limited)) body.append(element('p', 'This view reached its record limit. Totals cover the records loaded.', 'management-empty'));
      ({ overview, inventory, orders: ordersView, finance, history, accounts, tools: storefrontTools })[view]();
    }
    if (focus) heading.focus();
  }
  render();
  return () => { closed = true; if (dialog.open) dialog.close(); };
}

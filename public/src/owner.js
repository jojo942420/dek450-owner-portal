import { branches, branchKeys, canRequest, readEntry, matches, money, node, readDelivery } from './model.js';
import { quoteDelivery, whatsappOrder, zonesFor } from './checkout.js';

const byId = id => document.getElementById(id);
function numeric(labelText, value, options) {
  const label = node('label', labelText);
  const input = node('input');
  input.type = 'number';
  input.min = options.min;
  input.max = options.max;
  input.step = options.step;
  input.value = value ?? '';
  label.append(input);
  return { label, input };
}

export function mountOwner({ items, published }) {
  const entries = new Map(items.map(item => [item.id, readEntry(item, published[item.id])]));
  const delivery = Object.fromEntries(branchKeys.map(branch => [branch, readDelivery(published._delivery?.[branch])]));
  const editor = byId('editor');
  const status = byId('owner-status');
  const prepare = byId('prepare');
  const copy = byId('copy');
  const output = byId('output');

  const testMessage = byId('pilot-message');
  const testStatus = byId('pilot-status');
  const readyAt = branch => items.filter(item => canRequest(item, entries.get(item.id), branch));
  const launchCards = new Map();

  for (const branch of branchKeys) {
    const panel = node('article', '', 'launch-branch');
    const count = readyAt(branch).length;
    const published = node('p', 'Published order-ready items: ' + count, 'secondary');
    const draft = node('p');
    const link = node('a', 'View order-ready items in this branch');
    link.href = 'https://dek450pharm.com/shop/?branch=' + branch + '&ready=1#store-grid';
    panel.append(node('h3', branches[branch]), published, draft, link);
    byId('launch-branches').append(panel);
    launchCards.set(branch, draft);
  }

  function updateReadiness() {
    for (const [branch, draft] of launchCards) {
      const count = readyAt(branch).length;
      const settings = readBranch(branch);
      const zones = zonesFor(branch, settings);
      const label = count ? count + ' order-ready in this draft.' : 'Draft needs an eligible item with a price and available stock.';
      const shipping = zones.length === 0 ? ' Pickup only.' : ' ' + zones.length + ' delivery zones configured.';
      draft.textContent = label + shipping;
    }
  }


  function invalidateDraft() {
    byId('output-label').hidden = true;
    copy.disabled = true;
    status.textContent = 'Changes are ready to prepare.';
    testMessage.hidden = true;
    testStatus.textContent = '';
    updateReadiness();
    refreshPreviewZones();
  }

  const deliveryFields = new Map();
  for (const branch of branchKeys) {
    const settings = delivery[branch];
    const fieldset = node('fieldset');
    fieldset.append(node('legend', branches[branch]));
    const enableLabel = node('label', 'Accept delivery requests', 'eligible');
    const enable = node('input');
    enable.type = 'checkbox';
    enable.checked = settings.enabled;
    enableLabel.prepend(enable);
    const fee = numeric('Estimated fee (GH₵)', settings.feePesewas === null ? null : settings.feePesewas / 100, {
      min: '0', max: '100000', step: '.01',
    });
    const areaLabel = node('label', 'Coverage areas');
    const areas = node('input');
    areas.type = 'text';
    areas.maxLength = 600;
    areas.placeholder = 'Use storefront defaults';
    areas.value = settings.areas.join(', ');
    areaLabel.append(areas);
    const noteLabel = node('label', 'Public service note');
    const serviceNote = node('input');
    serviceNote.type = 'text';
    serviceNote.maxLength = 150;
    serviceNote.value = settings.serviceNote;
    serviceNote.placeholder = 'E.g. The branch confirms requests during opening hours';
    noteLabel.append(serviceNote);
    fieldset.append(enableLabel, fee.label, areaLabel, noteLabel);
    fieldset.addEventListener('input', invalidateDraft);
    deliveryFields.set(branch, { enable, fee: fee.input, areas, serviceNote });
    byId('delivery-settings').append(fieldset);
  }

  function readBranch(branch) {
    const { enable, fee, areas, serviceNote } = deliveryFields.get(branch);
    return readDelivery({
      enabled: enable.checked,
      feePesewas: fee.value && fee.validity.valid ? Math.round(fee.valueAsNumber * 100) : null,
      areas: areas.value.split(','),
      serviceNote: serviceNote.value,
    });
  }

  const previewBranch = byId('pilot-branch');
  const previewMethod = byId('pilot-method');
  const previewArea = byId('pilot-area');

  function refreshPreviewZones() {
    const previous = previewArea.value;
    const zones = zonesFor(previewBranch.value, readBranch(previewBranch.value));
    previewArea.replaceChildren(new Option('Select a zone', ''), ...zones.map(([name, fee]) =>
      new Option(fee === null ? name : name + ' · ' + money.format(fee / 100), name)));
    if (zones.some(([name]) => name === previous)) previewArea.value = previous;
    byId('pilot-area-label').hidden = previewMethod.value !== 'delivery';
  }

  for (const input of [previewBranch, previewMethod, previewArea]) {
    input.addEventListener('change', () => {
      refreshPreviewZones();
      testMessage.hidden = true;
      testStatus.textContent = '';
    });
  }
  refreshPreviewZones();
  const pilot = byId('pilot-preview');
  pilot.disabled = false;
  pilot.addEventListener('click', () => {
    const branch = byId('pilot-branch').value;
    const method = byId('pilot-method').value;
    const item = readyAt(branch)[0];
    testMessage.hidden = true;
    if (!item) {
      testStatus.textContent = 'Set a confirmed price and stock quantity and enable requests for an eligible product at this branch.';
      return;
    }
    const zones = zonesFor(branch, readBranch(branch));
    const subtotal = entries.get(item.id).pricePesewas;
    const zone = previewArea.value;
    const quote = quoteDelivery(zones, zone, subtotal);
    if (method === 'delivery' && !quote.valid) {
      testStatus.textContent = zones.length ? 'Select a delivery zone.' : 'Delivery is unavailable for this branch.';
      return;
    }
    const lines = ['1 × ' + item.name + ' at ' + money.format(subtotal / 100)];
    const request = whatsappOrder({ method, branch: branches[branch], zone, lines, subtotal,
      deliveryFee: method === 'delivery' ? quote.fee : 0 });
    if (!request) return;
    testMessage.textContent = new URL(request).searchParams.get('text');
    testMessage.hidden = false;
    testStatus.textContent = 'Preview using draft values. No request was sent.';
  });

  const rows = new Map();
  byId('item-count').textContent = items.length;

  function metrics() {
    byId('stock-count').textContent = items.filter(item =>
      branchKeys.some(branch => entries.get(item.id).stock[branch] !== null)
    ).length;
    byId('pickup-count').textContent = items.filter(item =>
      branchKeys.some(branch => canRequest(item, entries.get(item.id), branch))
    ).length;
  }

  for (const item of items) {
    const entry = entries.get(item.id);
    const row = node('article', '', 'editor-row');
    const info = node('div');
    info.append(node('h3', item.name), node('p', item.category, 'secondary'));
    const details = node('a', 'View product page');
    details.href = 'https://dek450pharm.com/products/' + encodeURIComponent(item.id) + '.html';
    info.append(details);
    const price = numeric('Price (GH₵)', entry.pricePesewas === null ? null : entry.pricePesewas / 100, {
      min: '.01', max: '100000', step: '.01',
    });
    const stocks = branchKeys.map(branch => numeric(branches[branch] + ' quantity', entry.stock[branch], {
      min: '0', max: '9999', step: '1',
    }));
    const pickup = node('input');
    pickup.type = 'checkbox';
    pickup.checked = entry.pickup;
    const eligibility = item.retailPickup ? node('label', 'Enable pickup and delivery requests', 'eligible')
      : node('p', 'Pharmacy enquiry only', 'secondary');
    if (item.retailPickup) eligibility.prepend(pickup);
    const availability = node('div');
    availability.append(...stocks.map(stock => stock.label));
    row.append(info, price.label, availability, eligibility);
    const fields = [price.input, ...stocks.map(x => x.input), pickup];

    row.addEventListener('input', () => {
      entry.pricePesewas = price.input.value && price.input.validity.valid
        ? Math.round(price.input.valueAsNumber * 100) : null;
      branchKeys.forEach((branch, index) => {
        const input = stocks[index].input;
        entry.stock[branch] = input.value && input.validity.valid ? input.valueAsNumber : null;
      });
      entry.pickup = item.retailPickup && pickup.checked;
      invalidateDraft();
      metrics();
    });
    editor.append(row);
    rows.set(item.id, { row, fields });
  }

  const search = byId('owner-search');
  const eligibleOnly = byId('eligible-only');
  const visibleCount = node('p', '', 'secondary');
  editor.before(visibleCount);
  function filterRows() {
    let count = 0;
    for (const item of items) {
      const row = rows.get(item.id).row;
      row.hidden = (eligibleOnly.checked && !item.retailPickup) || !matches(item, search.value);
      if (!row.hidden) count++;
    }
    visibleCount.textContent = count + ' of ' + items.length + ' items';
  }
  search.addEventListener('input', filterRows);
  eligibleOnly.addEventListener('change', filterRows);

  prepare.disabled = false;
  prepare.addEventListener('click', () => {
    for (const item of items) {
      const { row, fields } = rows.get(item.id);
      const invalid = fields.find(field => !field.validity.valid);
      if (invalid) {
        search.value = '';
        eligibleOnly.checked = false;
        for (const part of rows.values()) part.row.hidden = false;
        row.hidden = false;
        invalid.reportValidity();
        status.textContent = 'Check the price or stock quantity for ' + item.name + '.';
        return;
      }
    }
    const updated = {};
    for (const item of items) {
      const { pricePesewas, stock, pickup } = entries.get(item.id);
      if (pricePesewas !== null || branchKeys.some(branch => stock[branch] !== null) || pickup) {
        updated[item.id] = { pricePesewas, stock, pickup };
      }
    }
    const deliveryUpdate = {};
    for (const [branch, { fee }] of deliveryFields) {
      if (!fee.validity.valid) {
        fee.reportValidity();
        status.textContent = 'Check the delivery fee for ' + branches[branch] + '.';
        return;
      }
      const config = readBranch(branch);
      if (!config.enabled || config.feePesewas !== null || config.areas.length || config.serviceNote) {
        deliveryUpdate[branch] = config;
      }
    }
    if (Object.keys(deliveryUpdate).length) updated._delivery = deliveryUpdate;
    output.value = JSON.stringify(updated, null, 2) + '\n';
    byId('output-label').hidden = false;
    copy.disabled = false;
    status.textContent = 'Update prepared. Copy it into the GitHub editor and commit to publish.';
    output.focus();
  });

  copy.addEventListener('click', async () => {
    if (copy.disabled || copy.getAttribute('aria-busy') === 'true') return;
    const prepared = output.value;
    copy.disabled = true;
    copy.setAttribute('aria-busy', 'true');
    try {
      await navigator.clipboard.writeText(prepared);
      if (!byId('output-label').hidden && output.value === prepared) {
        status.textContent = 'Update copied. Open the GitHub editor and replace the file contents.';
      }
    } catch {
      if (byId('output-label').hidden || output.value !== prepared) return;
      output.focus();
      output.select();
      status.textContent = 'Use your device’s Copy command, then paste the update into the GitHub editor.';
    } finally {
      copy.removeAttribute('aria-busy');
      copy.disabled = byId('output-label').hidden;
    }
  });
  filterRows();
  status.textContent = 'Catalogue loaded.';
  metrics();
  updateReadiness();
}

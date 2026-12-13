export const branches = { klagon: 'Klagon, Tema', tamale: 'Tamale' };
export const money = new Intl.NumberFormat('en-GH', { style: 'currency', currency: 'GHS' });
export const branchKeys = Object.keys(branches);

function quantity(value) {
  return Number.isInteger(value) && value >= 0 && value <= 9999 ? value : null;
}

export function readEntry(item, value = {}) {
  value = value && typeof value === 'object' ? value : {};
  return {
    pricePesewas: Number.isInteger(value.pricePesewas) && value.pricePesewas > 0 && value.pricePesewas <= 10000000
      ? value.pricePesewas : null,
    stock: Object.fromEntries(branchKeys.map(branch => [branch, quantity(value.stock?.[branch])])),
    pickup: item.retailPickup === true && value.pickup === true,
  };
}

export function canRequest(item, entry, branch) {
  return item.retailPickup === true && entry.pickup && entry.pricePesewas !== null && entry.stock[branch] > 0;
}

export function readDelivery(value) {
  const config = value && typeof value === 'object' ? value : {};
  const validFee = Number.isInteger(config.feePesewas) && config.feePesewas >= 0 && config.feePesewas <= 10000000;
  const areas = Array.isArray(config.areas)
    ? config.areas.filter(area => typeof area === 'string').map(area => area.trim().slice(0, 70)).filter(Boolean)
    : [];
  const serviceNote = typeof config.serviceNote === 'string' ? config.serviceNote.trim().slice(0, 150) : '';
  return { enabled: config.enabled !== false, feePesewas: validFee ? config.feePesewas : null,
    areas: [...new Set(areas)], serviceNote };
}

export function deliveryAreaStatus(delivery, area) {
  if (!delivery.enabled) return 'Delivery requests are unavailable from this branch.';
  const entered = area.trim();
  if (!entered) return 'Enter your town or neighbourhood.';
  const normalize = value => value.normalize('NFKC').toLocaleLowerCase('en-GH').replace(/\s+/g, ' ').trim();
  if (delivery.areas.length && !delivery.areas.some(allowed => normalize(allowed) === normalize(entered))) {
    return 'Choose an area served by this branch: ' + delivery.areas.join(', ') + '.';
  }
  return '';
}

export function orderRequest({ method, branch, area = '', delivery, lines, subtotal }) {
  if (!lines.length || !Object.hasOwn(branches, branch)) return null;
  const shipping = method === 'delivery';
  if (shipping && (!delivery || deliveryAreaStatus(delivery, area))) return null;

  const format = pesewas => money.format(pesewas / 100);
  const estimate = 'Estimated subtotal: ' + format(subtotal);
  const message = [
    'Hello Dek450 Pharmacy. Please confirm this ' + (shipping ? 'delivery' : 'pickup') + ' request.',
    'Branch: ' + branches[branch],
  ];
  if (shipping) message.push('Delivery area: ' + area.trim());
  message.push(...lines, estimate);
  if (shipping) {
    if (delivery.feePesewas === null) message.push('Please confirm delivery coverage, fee and timing.');
    else message.push('Estimated delivery fee: ' + format(delivery.feePesewas),
      'Estimated total: ' + format(subtotal + delivery.feePesewas), 'Please confirm availability and delivery timing.');
  }
  return 'https://wa.me/233533805134?text=' + encodeURIComponent(message.join('\n'));
}

async function fetchJson(path) {
  const response = await fetch(new URL(path, import.meta.url), { cache: 'no-cache' });
  if (!response.ok) throw new Error('The catalogue could not be loaded.');
  return response.json();
}

let productIndex;

export function loadProductIndex() {
  if (!productIndex) {
    productIndex = fetchJson('catalog.json').catch(error => {
      productIndex = undefined;
      throw error;
    });
  }
  return productIndex;
}

export async function loadCatalogue({ allowUnavailableStock = false } = {}) {
  const [items, published] = await Promise.all([
    loadProductIndex(),
    fetchJson('availability.json').catch(error => {
      if (!allowUnavailableStock) throw error;
      return null;
    }),
  ]);
  const availabilityUnavailable = published === null && allowUnavailableStock;
  const source = availabilityUnavailable ? {} : published;
  if (!Array.isArray(items) || !source || typeof source !== 'object' || Array.isArray(source)) {
    throw new Error('The catalogue data is invalid.');
  }
  return {
    items, availabilityUnavailable,
    entries: new Map(items.map(item => [item.id, readEntry(item, source[item.id])])),
    delivery: Object.fromEntries(branchKeys.map(branch => [branch, readDelivery(source._delivery?.[branch])])),
  };
}

export function node(tag, label, className) {
  const el = document.createElement(tag);
  if (label) el.textContent = label;
  if (className) el.className = className;
  return el;
}

export function matches(item, value) {
  return value.toLocaleLowerCase().trim().split(/\s+/).every(term =>
    (item.name + ' ' + item.category + ' ' + (item.brand || '') + ' ' + item.searchText).toLocaleLowerCase().includes(term)
  );
}

const zoneTable = {
  klagon: [
    ['Klagon / Lashibi / Comm. 18–20', 2500],
    ['Spintex / Sakumono / Tema Central', 3500],
    ['East Legon / Airport / Accra Central', 5000],
  ],
  tamale: [['Tamale Central / Karmina', 2000]],
};

export const FREE_DELIVERY_THRESHOLD = 40000;

export function zonesFor(branch, settings) {
  if (!settings.enabled) return [];
  if (settings.areas.length) return settings.areas.map(name => [name, settings.feePesewas]);
  const defaults = zoneTable[branch] ?? [];
  return settings.feePesewas === null || settings.feePesewas === undefined
    ? defaults : defaults.map(([name]) => [name, settings.feePesewas]);
}

export function quoteDelivery(zones, zone, subtotal) {
  const option = zones.find(([name]) => name === zone);
  if (!option) return { valid: false, fee: null };
  return { valid: true, fee: subtotal >= FREE_DELIVERY_THRESHOLD ? 0 : option[1] };
}

const cedi = amount => '₵' + (amount / 100).toFixed(2);

export function whatsappOrder({ branch, method, zone, lines, subtotal, deliveryFee }) {
  if (!lines.length) return null;
  const destination = method === 'delivery' ? 'Rider delivery (' + zone + ')' : 'Branch pickup';
  const delivery = deliveryFee === null ? 'Confirm fee' : cedi(deliveryFee);
  const total = deliveryFee === null ? cedi(subtotal) + ' plus delivery' : cedi(subtotal + deliveryFee);
  const text = [
    'Order for Dek450 Pharmacy', 'Branch: ' + branch, 'Mode: ' + destination,
    'Items: ' + lines.join(', '), 'Delivery: ' + delivery, 'Total: ' + total,
    'Please confirm stock, collection or delivery time, and payment at pickup or delivery.',
  ].join(' | ');
  return 'https://wa.me/233533805134?text=' + encodeURIComponent(text);
}

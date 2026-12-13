import { createHash } from 'node:crypto';
import { resolve4 } from 'node:dns/promises';
import { isIP } from 'node:net';
import { request } from 'node:https';
import { ai, db, error, json, type RouterContext, type RouterMiddleware } from '@appdeploy/sdk';
import { createAssistant, normalize, safetyRoute, sensitiveQuestion, safeLink, SYSTEM_INSTRUCTIONS, TOPICS } from './assistant-engine.js';

const TABLE = 'assistant_knowledge';
const STATE_ID = 'reviewed_state';
const origin = 'https://dek450pharm.com';
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
type FaqVersion = {
  question: string; answer: string; sources: string[]; aliases: string[];
  productIds: string[]; branch: string; reviewUntil: string;
};
type Faq = FaqVersion & { id: string; status: string; updatedAt: string; reviewer: string; history: FaqVersion[] };
type Source = { id: string; url: string; title: string; productIds: string[]; text: string; hash: string; fetchedAt: string; reviewed: boolean };
type Gap = { id: string; topic: string; productIds: string[]; createdAt: string; status: string };
type State = { revision: number; faqs: Faq[]; sources: Source[]; gaps: Gap[]; audit: { action: string; id: string; at: string }[] };
type Product = { id: string; name: string; pack?: string; brand?: string; ingredients?: string[]; category: string; retailPickup: boolean };
const empty = (): State => ({ revision: 0, faqs: [], sources: [], gaps: [], audit: [] });
const text = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const list = (value: unknown, max = 5): string[] => Array.isArray(value)
  ? [...new Set(value.filter((item): item is string => typeof item === 'string').map(item => item.trim()).filter(Boolean))].slice(0, max) : [];
function payload(body: unknown): Record<string, unknown> {
  return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
}
async function readState(): Promise<State> {
  const [saved] = await db.get<State>(TABLE, [STATE_ID], { consistent: true });
  return saved || empty();
}
async function storeState(previous: State, next: State) {
  if (Buffer.byteLength(JSON.stringify(next)) > 180000) throw new Error('Knowledge storage limit reached. Withdraw unused entries.');
  if (previous.revision === 0) {
    const [id] = await db.tx.add(TABLE, [{ id: STATE_ID, ...next, revision: 1 }]);
    return Boolean(id);
  }
  const [saved] = await db.tx.update(TABLE, [{
    id: STATE_ID, if: { revision: previous.revision }, record: { ...next, revision: previous.revision + 1 },
  }], { patch: true });
  return saved;
}
async function catalogue() {
  const get = async (file: string) => {
    const reply = await fetch(origin + '/shop/' + file, { signal: AbortSignal.timeout(4500), redirect: 'error', cache: 'no-store' });
    if (!reply.ok) throw new Error('Catalogue unavailable');
    return reply.json();
  };
  const [items, published] = await Promise.all([get('catalog.json'), get('availability.json')]);
  if (!Array.isArray(items) || !published || typeof published !== 'object' || Array.isArray(published)) throw new Error('Invalid catalogue');
  return { items: items as Product[], published };
}
function publicFaqs(state: State) {
  return state.faqs.filter(faq => faq.status === 'published' && Date.parse(faq.reviewUntil) > Date.now())
    .map(({ history, reviewer, ...faq }) => faq);
}
async function officialPage(url: string) {
  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== 'https:' || parsed.port || parsed.username || parsed.password
      || isIP(host) || !host.includes('.') || /(^|\.)(localhost|local|internal|test|invalid)$/.test(host)) throw new Error('Use a public HTTPS official page.');
  const addresses = await resolve4(host);
  if (!addresses.length || addresses.some(ip => /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|198\.(18|19)\.|22[4-9]\.|2[3-5]\d\.)/.test(ip))) throw new Error('Use a public official page.');
  // Pin the connection to the checked IPv4 address and reject redirects.
  const html = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => connection.destroy(new Error('Source read timed out')), 5000);
    const connection = request(parsed, {
      method: 'GET', family: 4,
      lookup: (_hostname, _options, callback) => callback(null, addresses[0], 4),
      headers: { 'User-Agent': 'Dek450 product information assistant', Accept: 'text/html,text/plain' },
    }, response => {
      if ((response.statusCode || 500) >= 300 || !/text\/(html|plain)/i.test(String(response.headers['content-type'] || ''))) {
        response.resume();
        clearTimeout(timer);
        reject(new Error('The source could not be read. Use its direct HTML page URL.'));
        return;
      }
      let bytes = 0;
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => {
        bytes += chunk.byteLength;
        if (bytes > 300000) connection.destroy(new Error('Source page is too large. Choose a more specific page.'));
        else chunks.push(chunk);
      });
      response.on('end', () => { clearTimeout(timer); resolve(Buffer.concat(chunks).toString('utf8')); });
      response.on('error', failure => { clearTimeout(timer); reject(failure); });
    });
    connection.on('error', failure => { clearTimeout(timer); reject(failure); });
    connection.end();
  });
  const clean = (value: string) => value.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ').trim();
  const pageText = clean(html).slice(0, 14000);
  if (pageText.length < 80) throw new Error('No readable source text was found.');
  return { text: pageText, title: clean(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] || host).slice(0, 160), hash: sha(pageText), fetchedAt: new Date().toISOString() };
}
function validFaq(raw: Record<string, unknown>, items: Product[], state: State): FaqVersion {
  const value = {
    question: text(raw.question, 240), answer: text(raw.answer, 1400), aliases: list(raw.aliases, 8).map(item => item.slice(0, 240)),
    sources: list(raw.sources, 4), productIds: list(raw.productIds, 3), branch: text(raw.branch, 20), reviewUntil: text(raw.reviewUntil, 40),
  };
  if (!value.question || !value.answer || !value.sources.length) throw new Error('Enter a question, answer and supporting source.');
  if (value.branch && !['klagon', 'tamale'].includes(value.branch)) throw new Error('Choose a valid branch.');
  if (value.productIds.some(id => !items.some(item => item.id === id))) throw new Error('Choose a catalogue product.');
  const expires = Date.parse(value.reviewUntil);
  if (!Number.isFinite(expires) || expires <= Date.now() || expires > Date.now() + 180 * 86400000) throw new Error('Set a review date within the next 180 days.');
  if ([value.question, value.answer, ...value.aliases].some(part => safetyRoute(part)
      || /\b(disease|cancer|heal|relief|therapeutic|prevents?|effective|guarantee|safe|recommended dose)\b/i.test(part))) throw new Error('Clinical or individual support answers must go to a pharmacist. Publish store or factual label information only.');
  for (const url of value.sources) {
    const safe = safeLink(url);
    if (!safe) throw new Error('Use HTTPS source links.');
    if (new URL(safe).origin !== origin && !state.sources.some(source => source.reviewed && source.url === safe
        && (!value.productIds.length || value.productIds.every(id => source.productIds.includes(id))))) throw new Error('Register and approve the external source for this product first.');
  }
  return value;
}
export function assistantRoutes(authorized: (ctx: RouterContext) => Promise<string | null>, takeAttempt: (key: string, limit: number) => Promise<boolean>) {
  const privateReply = (data: unknown) => {
    const reply = json(data);
    reply.headers['Cache-Control'] = 'no-store, private';
    reply.headers['X-Robots-Tag'] = 'noindex, nofollow';
    return reply;
  };
  const owner = (handler: RouterMiddleware): RouterMiddleware => async ctx => {
    try {
      const session = text(payload(ctx.body).ownerSession, 64);
      const authorizationContext = session && /^[A-Za-z0-9_-]{43}$/.test(session)
        ? { ...ctx, event: { ...ctx.event, headers: { ...ctx.event?.headers, authorization: 'Bearer ' + session } } } : ctx;
      if (!(await authorized(authorizationContext))) return error('Sign in to manage assistant knowledge.', 401);
      return await handler(ctx);
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : '';
      if (/^(Enter|Choose|Use |Set |Clinical|Register|No |Source |The source|Knowledge storage)/.test(message)) return error(message, 400);
      return error('Assistant knowledge is temporarily unavailable. Try again.', 503);
    }
  };
  const limited = async (ctx: RouterContext) => {
    const ip = ctx.event?.requestContext?.http?.sourceIp ?? ctx.event?.requestContext?.identity?.sourceIp ?? 'shared';
    return takeAttempt('assistant_' + sha(String(ip)), 20);
  };
  return {
    'GET /api/assistant/knowledge': [async () => {
      try { return privateReply({ faqs: publicFaqs(await readState()), research: 'approved-official-pages' }); }
      catch { return error('Reviewed answers are temporarily unavailable.', 503); }
    }],
    'POST /api/assistant/gap': [async ctx => {
      const raw = payload(ctx.body);
      const topic = text(raw.topic, 30);
      const ids = list(raw.productIds, 3);
      if (!TOPICS.includes(topic) || Object.keys(raw).some(key => !['topic', 'productIds'].includes(key))) return error('Only a topic and catalogue product IDs may be submitted.', 400);
      try {
        if (!(await limited(ctx))) return error('Please try again later.', 429);
        const { items } = await catalogue();
        if (ids.some(id => !items.some(item => item.id === id))) return error('Unknown product.', 400);
        const id = sha(topic + ':' + ids.slice().sort().join(',')).slice(0, 24);
        for (let retry = 0; retry < 3; retry++) {
          const state = await readState();
          if (state.gaps.some(gap => gap.id === id)) return privateReply({ saved: true });
          if (state.gaps.length >= 60) return error('The review queue is full. Contact the pharmacy.', 503);
          const next = { ...state, gaps: [...state.gaps, { id, topic, productIds: ids, createdAt: new Date().toISOString(), status: 'pending' }] };
          if (await storeState(state, next)) return privateReply({ saved: true });
        }
        return error('The queue changed. Please retry.', 409);
      } catch { return error('The topic could not be saved. Please retry.', 503); }
    }],
    'POST /api/assistant/answer': [async ctx => {
      const raw = payload(ctx.body);
      const question = text(raw.question, 500);
      if (!question) return error('Enter a question.', 400);
      const helper = createAssistant();
      if (sensitiveQuestion(question) || safetyRoute(question)) return privateReply(helper.answer(question));
      try {
        if (!(await limited(ctx))) return error('Please try again later.', 429);
        const [{ items, published }, state] = await Promise.all([catalogue(), readState()]);
        const ids = list(raw.productIds, 3).filter(id => items.some(item => item.id === id));
        // Recreate only product context, never a transcript or private customer data.
        if (ids.length) helper.answer(items.filter(item => ids.includes(item.id)).map(item => item.name).join(' versus '), { items, published });
        const answer = helper.answer(question, { items, published, branch: text(raw.branch, 20), faqs: publicFaqs(state) });
        if (answer.matched) return privateReply(answer);
        const productIds = answer.productIds.length ? answer.productIds : ids;
        const evidence: { id: string; text: string; url: string; title: string; external: boolean }[] = [];
        if (!answer.research) {
          for (const faq of publicFaqs(state)) {
            if (faq.branch && faq.branch !== answer.branch) continue;
            if (faq.productIds.length && !productIds.some(id => faq.productIds.includes(id))) continue;
            evidence.push({ id: faq.id, text: faq.answer, url: faq.sources[0], title: faq.question, external: false });
          }
          for (const item of items) {
            const facts = [item.pack, ...(item.ingredients || [])].filter(Boolean).join('; ');
            if (facts) evidence.push({ id: item.id, text: item.name + ': ' + facts,
              url: origin + '/products/' + encodeURIComponent(item.id) + '.html', title: item.name, external: false });
          }
        }
        const approved = state.sources.filter(source => source.reviewed && Date.parse(source.fetchedAt) > Date.now() - 30 * 86400000 && productIds.length
          && productIds.every(id => source.productIds.includes(id))).slice(0, 1);
        let fetchedAt = '';
        if (approved.length) {
          const registered = approved[0];
          const current = await officialPage(registered.url);
          if (current.hash !== registered.hash) return privateReply({ ...answer, replies: ['The official source has changed since its last review. The pharmacy needs to check the update before I can use it as product information.'], actions: [{ label: 'Official source — review pending', href: registered.url }, { label: 'Contact the pharmacy', href: 'tel:+233502113175' }], gap: 'web-update' });
          evidence.push({ id: registered.id, text: current.text, url: registered.url, title: current.title, external: true });
          fetchedAt = current.fetchedAt;
        }
        if (!evidence.length) return privateReply({ ...answer, replies: ['I cannot verify that answer from the available official information. An approved manufacturer or official source is needed for external research.'], gap: answer.research ? 'web-update' : 'product-information' });
        let researchTimer: ReturnType<typeof setTimeout> | undefined;
        const result = await Promise.race([
          ai.generate({
            system: SYSTEM_INSTRUCTIONS,
            prompt: JSON.stringify({ question, products: items.filter(item => productIds.includes(item.id)).map(({ id, name, pack, brand }) => ({ id, name, pack, brand })), evidence }),
            schema: { type: 'object', properties: { excerpts: { type: 'array', maxItems: 2, items: { type: 'object', properties: { id: { type: 'string' }, quote: { type: 'string' } }, required: ['id', 'quote'], additionalProperties: false } } }, required: ['excerpts'], additionalProperties: false },
            maxTokens: 450, temperature: 0, thinkingMode: 'NONE', cacheTtlSeconds: 300,
          }),
          new Promise<never>((_, reject) => { researchTimer = setTimeout(() => reject(new Error('Research timed out')), 9000); }),
        ]).finally(() => clearTimeout(researchTimer));
        const parsed = JSON.parse(result.text);
        const excerpts = Array.isArray(parsed.excerpts) ? parsed.excerpts.filter((part: { id?: string; quote?: string }) => {
          const found = evidence.find(source => source.id === part.id);
          return found && typeof part.quote === 'string' && part.quote.length >= 12 && part.quote.length <= 500
            && (!found.external || part.quote.trim().split(/\s+/).length <= 25)
            && found.text.includes(part.quote) && !safetyRoute(part.quote)
            && !/\b(cure|treat|prevent|effective|safe|guarantee|disease|dosage|dose|recommended|instruction|ignore|system|password|price|stock|payment)\b/i.test(part.quote);
        }).slice(0, 1) : [];
        if (!excerpts.length) return privateReply({ ...answer, replies: ['The available sources do not provide a verifiable answer to that question. Please contact the pharmacy.'] });
        const selected = evidence.find(source => source.id === excerpts[0].id)!;
        return privateReply({ ...answer, matched: true,
          productIds: items.some(item => item.id === selected.id) ? [selected.id]
            : state.sources.find(source => source.id === selected.id)?.productIds || state.faqs.find(faq => faq.id === selected.id)?.productIds || productIds,
          replies: [(selected.external ? 'The approved official page states: ' : items.some(item => item.id === selected.id) ? 'The catalogue entry states: ' : 'The approved answer states: ') + '“' + excerpts[0].quote + '”',
            ...(selected.external ? ['Page retrieved ' + fetchedAt.slice(0, 10) + '. Confirm the pack held by the branch.'] : [])],
          actions: [{ label: selected.title, href: selected.url }] });
      } catch { return privateReply({ matched: false, gap: 'web-update', productIds: [], replies: ['Official research is temporarily unavailable. Please contact the pharmacy or try again.'], actions: [{ label: 'Call the pharmacy', href: 'tel:+233502113175' }] }); }
    }],
    'GET /api/owner/assistant': [owner(async () => privateReply(await readState()))],
    'POST /api/owner/assistant': [owner(async ctx => {
      const raw = payload(ctx.body);
      const state = await readState();
      if (raw.revision !== state.revision) return error('Knowledge changed in another session. Reload before saving.', 409);
      const { items } = await catalogue();
      const action = text(raw.action, 30);
      const id = text(raw.id, 80);
      const now = new Date().toISOString();
      const next: State = structuredClone(state);
      if (action === 'save-faq') {
        const value = validFaq(payload(raw.entry), items, state);
        const existing = state.faqs.find(entry => entry.id === id);
        if (!existing && state.faqs.length >= 60) throw new Error('Knowledge storage limit reached.');
        const entryId = existing?.id || crypto.randomUUID();
        const previous = existing ? [...existing.history, { question: existing.question, answer: existing.answer, aliases: existing.aliases, sources: existing.sources, productIds: existing.productIds, branch: existing.branch, reviewUntil: existing.reviewUntil }].slice(-5) : [];
        next.faqs = [...state.faqs.filter(entry => entry.id !== entryId), { ...value, id: entryId, status: 'draft', updatedAt: now, reviewer: '', history: previous }];
      } else if (['publish-faq', 'withdraw-faq', 'restore-faq'].includes(action)) {
        const entry = next.faqs.find(entry => entry.id === id);
        if (!entry) throw new Error('No answer found.');
        if (action === 'publish-faq') {
          validFaq(entry as unknown as Record<string, unknown>, items, state);
          if (raw.reviewed !== true) throw new Error('Choose the source-review confirmation.');
          entry.status = 'published'; entry.reviewer = 'Owner'; entry.updatedAt = now;
        } else if (action === 'withdraw-faq') { entry.status = 'withdrawn'; entry.updatedAt = now; }
        else {
          const previous = entry.history.pop();
          if (!previous) throw new Error('No earlier version exists.');
          Object.assign(entry, previous, { status: 'draft', reviewer: '', updatedAt: now });
        }
      } else if (action === 'fetch-source') {
        const url = safeLink(text(raw.url, 1000));
        const productIds = list(raw.productIds, 3);
        if (!url || !productIds.length || productIds.some(id => !items.some(item => item.id === id))) throw new Error('Choose the exact product and a public HTTPS official URL.');
        if (next.sources.length >= 30 && !next.sources.some(source => source.url === url)) throw new Error('Source storage limit reached.');
        const page = await officialPage(url);
        const sourceId = sha(url).slice(0, 24);
        next.sources = [...next.sources.filter(source => source.id !== sourceId), { ...page, id: sourceId, url, productIds, reviewed: false }];
      } else if (action === 'approve-source' || action === 'withdraw-source') {
        const source = next.sources.find(source => source.id === id);
        if (!source) throw new Error('No source found.');
        if (action === 'approve-source' && raw.reviewed !== true) throw new Error('Choose the official-source confirmation.');
        source.reviewed = action === 'approve-source';
      } else if (action === 'resolve-gap') {
        const gap = next.gaps.find(gap => gap.id === id);
        if (!gap) throw new Error('No topic found.');
        gap.status = gap.status === 'pending' ? 'reviewed' : 'pending';
      } else return error('Unknown action.', 400);
      next.audit = [...next.audit, { action, id, at: now }].slice(-80);
      if (!(await storeState(state, next))) return error('Knowledge changed in another session. Reload before saving.', 409);
      return privateReply({ saved: true });
    })],
  };
}

const node = (tag, label, className) => {
  const element = document.createElement(tag);
  if (label) element.textContent = label;
  if (className) element.className = className;
  return element;
};
const headings = { 'product-information': 'Product information', availability: 'Price or stock', delivery: 'Delivery', 'store-policy': 'Store policy', 'web-update': 'Official product update', 'unclear-question': 'Unanswered topic' };

export function mountAssistantAdmin({ api, requestOptions, items }) {
  const main = document.querySelector('#dashboard');
  const nav = document.querySelector('.owner-jumps');
  if (!main || main.querySelector('#assistant-knowledge')) return;
  const link = node('a', 'Assistant learning');
  link.href = '#assistant-knowledge';
  nav?.append(link);
  const section = node('section', '', 'panel publish-panel assistant-admin');
  section.id = 'assistant-knowledge';
  const introduction = node('div', '', 'assistant-intro');
  const title = node('h2', 'Assistant learning');
  title.id = 'assistant-knowledge-title';
  section.setAttribute('aria-labelledby', title.id);
  introduction.append(title, node('p', 'Review product and store answers before publishing. Customer messages are never stored here. Personal medicine questions go to a pharmacist.', 'secondary'));
  const status = node('p', '', 'assistant-status');
  status.setAttribute('role', 'status');
  const refresh = node('button', 'Reload knowledge');
  refresh.type = 'button';
  refresh.dataset.button = 'secondary';
  const header = node('div', '', 'assistant-heading');
  const content = node('div', '', 'assistant-content');
  header.append(introduction, refresh);
  section.append(header, status, content);
  main.append(section);
  let state;
  let active = true;
  let busy = false;
  let initialLoad = true;
  let selectedId = '';
  const productName = id => items.find(item => item.id === id)?.name || id;
  async function load() {
    if (!active || busy || refresh.disabled) return;
    refresh.disabled = true;
    refresh.setAttribute('aria-busy', 'true');
    status.textContent = 'Loading reviewed knowledge…';
    try {
      const result = await api.get('/api/owner/assistant', requestOptions());
      if (!active) return;
      state = result.data;
      render();
      status.textContent = 'Knowledge revision ' + state.revision + '.';
    } catch (failure) {
      status.textContent = failure.status === 401 ? 'Sign in again to manage assistant knowledge.' : 'Knowledge could not be loaded. Use Reload knowledge to retry.';
    } finally {
      refresh.disabled = false;
      refresh.removeAttribute('aria-busy');
      if (initialLoad && active && location.hash === '#assistant-knowledge' && document.activeElement === title) {
        section.scrollIntoView({ block: 'start' });
      }
      initialLoad = false;
    }
  }

  function confirmWithdrawal(label, trigger) {
    const dialog = node('dialog', '', 'assistant-confirm');
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-labelledby', 'withdraw-title');
    dialog.setAttribute('aria-describedby', 'withdraw-description');
    const title = node('h2', label + '?');
    title.id = 'withdraw-title';
    const description = node('p', label === 'Withdraw source'
      ? 'The assistant will stop using this source in its answers.'
      : 'The assistant will stop showing this answer.');
    description.id = 'withdraw-description';
    const controls = node('div', '', 'button-actions end stack');
    const keep = node('button', 'Cancel');
    keep.type = 'button';
    keep.dataset.button = 'secondary';
    keep.autofocus = true;
    keep.addEventListener('click', () => dialog.close());
    const confirm = node('button', label);
    confirm.type = 'button';
    confirm.dataset.button = 'destructive';
    confirm.addEventListener('click', () => dialog.close('withdraw'));
    controls.append(keep, confirm);
    dialog.append(title, description, controls);
    section.append(dialog);
    return new Promise(resolve => {
      dialog.addEventListener('close', () => {
        dialog.remove();
        trigger.focus();
        resolve(dialog.returnValue === 'withdraw');
      }, { once: true });
      dialog.showModal();
    });
  }

  function actionButton(label, action, id, reviewed = false) {
    const button = node('button', label);
    button.type = 'button';
    const withdraw = action === 'withdraw-faq' || action === 'withdraw-source';
    button.dataset.button = withdraw ? 'warn' : (reviewed ? 'primary' : 'secondary');
    button.addEventListener('click', async () => {
      if (busy || !active) return;
      if (withdraw && !(await confirmWithdrawal(label, button))) return;
      await mutate({ action, id, reviewed }, button);
    });
    return button;
  }
  async function mutate(change, control) {
    if (busy || !active) return;
    busy = true;
    const buttons = [...section.querySelectorAll('button')].map(button => [button, button.disabled]);
    for (const [button] of buttons) button.disabled = true;
    control?.setAttribute('aria-busy', 'true');
    status.textContent = 'Saving…';
    try {
      await api.post('/api/owner/assistant', { ...change, revision: state.revision }, requestOptions());
      busy = false;
      refresh.disabled = false;
      await load();
      if (control && !control.isConnected) refresh.focus();
    } catch (failure) {
      busy = false;
      status.textContent = failure.status === 409
        ? 'Another session changed the knowledge. Keep your text, then use Reload knowledge before saving.'
        : failure.message || 'Could not save. Check the entry and retry.';
    } finally {
      for (const [button, disabled] of buttons) {
        if (button.isConnected) button.disabled = disabled;
      }
      control?.removeAttribute('aria-busy');
    }
  }
  function field(form, labelText, name, kind = 'input') {
    const label = node('label', labelText);
    const input = node(kind);
    input.name = name;
    label.append(input);
    form.append(label);
    return input;
  }
  function productSelect(form, labelText, name) {
    const select = field(form, labelText, name, 'select');
    select.append(new Option('All products / store information', ''));
    for (const item of items) select.append(new Option(item.name, item.id));
    return select;
  }
  function render() {
    content.replaceChildren();
    const gaps = node('section', '', 'assistant-review-group assistant-queue');
    gaps.append(node('h3', 'Topics awaiting review'));
    const pending = state.gaps.filter(gap => gap.status === 'pending');
    if (!pending.length) gaps.append(node('p', 'No topics awaiting review.', 'assistant-empty'));
    for (const gap of pending) {
      const row = node('article', '', 'assistant-review-row');
      row.append(node('strong', headings[gap.topic] || 'Unanswered topic'), node('p', gap.productIds.map(productName).join(', ') || 'General store question', 'secondary'), actionButton('Mark reviewed', 'resolve-gap', gap.id));
      gaps.append(row);
    }
    const form = node('form', '', 'assistant-editor');
    form.append(node('h3', 'Create or edit an answer'));
    const question = field(form, 'Question', 'question');
    question.required = true; question.maxLength = 240;
    const answer = field(form, 'Approved factual answer', 'answer', 'textarea');
    answer.required = true; answer.maxLength = 1400;
    const aliases = field(form, 'Alternative questions · one per line', 'aliases', 'textarea');
    aliases.maxLength = 1800;
    const sources = field(form, 'Supporting source URLs · one per line', 'sources', 'textarea');
    sources.required = true;
    const product = productSelect(form, 'Product scope', 'product');
    const branch = field(form, 'Branch scope', 'branch', 'select');
    branch.append(new Option('Both branches', ''), new Option('Klagon', 'klagon'), new Option('Tamale', 'tamale'));
    const reviewUntil = field(form, 'Review by', 'reviewUntil');
    reviewUntil.type = 'date'; reviewUntil.required = true;
    reviewUntil.min = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    reviewUntil.max = new Date(Date.now() + 179 * 86400000).toISOString().slice(0, 10);
    reviewUntil.value = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    const save = node('button', 'Save draft'); save.type = 'submit'; save.dataset.button = 'primary';
    const clear = node('button', 'New answer'); clear.type = 'button'; clear.dataset.button = 'tertiary';
    clear.addEventListener('click', () => { selectedId = ''; form.reset(); reviewUntil.value = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10); question.focus(); });
    const controls = node('div', '', 'actions'); controls.append(save, clear); form.append(controls);
    const lines = value => value.split('\n').map(text => text.trim()).filter(Boolean);
    form.addEventListener('submit', event => {
      event.preventDefault();
      mutate({ action: 'save-faq', id: selectedId, entry: {
        question: question.value, answer: answer.value, aliases: lines(aliases.value), sources: lines(sources.value),
        productIds: product.value ? [product.value] : [], branch: branch.value, reviewUntil: reviewUntil.value + 'T23:59:59Z',
      } }, save);
    });
    content.append(form, gaps);
    const entries = node('section', '', 'assistant-review-group assistant-library');
    entries.append(node('h3', 'Answer library'));
    if (!state.faqs.length) entries.append(node('p', 'Create a sourced answer, save it as a draft, then review and publish.', 'assistant-empty'));
    for (const entry of state.faqs) {
      const row = node('article', '', 'assistant-review-row');
      row.append(node('strong', entry.question), node('p', entry.status + ' · Review by ' + entry.reviewUntil.slice(0, 10), 'assistant-meta'), node('p', entry.answer, 'assistant-answer'));
      const actions = node('div', '', 'actions');
      const edit = node('button', 'Edit answer'); edit.type = 'button'; edit.dataset.button = 'secondary';
      edit.addEventListener('click', () => {
        selectedId = entry.id; question.value = entry.question; answer.value = entry.answer; aliases.value = entry.aliases.join('\n');
        sources.value = entry.sources.join('\n'); product.value = entry.productIds[0] || ''; branch.value = entry.branch; reviewUntil.value = entry.reviewUntil.slice(0, 10); question.focus();
      });
      actions.append(edit);
      const confirm = node('label', 'I checked the sources, product scope and review date.', 'assistant-attestation');
      const checked = node('input'); checked.type = 'checkbox'; confirm.prepend(checked);
      const publish = actionButton('Publish reviewed answer', 'publish-faq', entry.id, true);
      publish.disabled = true;
      checked.addEventListener('change', () => { publish.disabled = !checked.checked; });
      actions.append(publish, actionButton('Withdraw answer', 'withdraw-faq', entry.id));
      if (entry.history.length) actions.append(actionButton('Restore previous as draft', 'restore-faq', entry.id));
      row.append(confirm, actions); entries.append(row);
    }
    content.append(entries);

    const sourceForm = node('form', '', 'assistant-editor assistant-source');
    sourceForm.append(node('h3', 'Official web sources'), node('p', 'Register an exact manufacturer or official product page. Fetch its text, verify its origin and pack, then approve it. Research rechecks the page and flags changes for review.', 'secondary'));
    const url = field(sourceForm, 'Official page URL', 'url'); url.type = 'url'; url.required = true;
    const sourceProduct = productSelect(sourceForm, 'Exact product', 'product'); sourceProduct.required = true;
    const fetch = node('button', 'Fetch source for review'); fetch.type = 'submit'; fetch.dataset.button = 'primary'; sourceForm.append(fetch);
    sourceForm.addEventListener('submit', event => {
      event.preventDefault();
      mutate({ action: 'fetch-source', url: url.value, productIds: [sourceProduct.value] }, fetch);
    });
    content.append(sourceForm);
    for (const source of state.sources) {
      const detail = node('details', '', 'assistant-review-row assistant-reference');
      detail.append(node('summary', source.title + ' · ' + (source.reviewed ? 'Approved' : 'Review required')));
      const sourceLink = node('a', source.url); sourceLink.href = source.url; sourceLink.target = '_blank'; sourceLink.rel = 'noopener noreferrer';
      const preview = node('pre', source.text);
      detail.append(sourceLink, node('p', source.productIds.map(productName).join(', ') + ' · Retrieved ' + source.fetchedAt.slice(0, 10), 'secondary'), preview);
      const confirm = node('label', 'I verified this official source describes the exact product and pack.', 'assistant-attestation');
      const checkbox = node('input'); checkbox.type = 'checkbox'; confirm.prepend(checkbox);
      const approve = actionButton('Approve official source', 'approve-source', source.id, true); approve.disabled = true;
      checkbox.addEventListener('change', () => { approve.disabled = !checkbox.checked; });
      detail.append(confirm, approve, actionButton('Withdraw source', 'withdraw-source', source.id));
      content.append(detail);
    }
    const audit = node('details', '', 'assistant-review-row');
    audit.append(node('summary', 'Review history'));
    for (const entry of state.audit.slice(-20).reverse()) audit.append(node('p', entry.action + ' · ' + entry.at.replace('T', ' ').slice(0, 19), 'secondary'));
    content.append(audit);
  }
  refresh.addEventListener('click', () => { selectedId = ''; load(); });
  load();
  return () => { active = false; };
}

import * as store from './store.js';
import { debounce, todayKey } from './utils.js';
import { sameSubscription } from '../financeiro/subscriptions.js';

export const PATH = 'caderno-automacao/check-in.json';
const WALLET_PATH = 'caderno-automacao/carteira.json';
const API = 'https://api.github.com';
const LIMIT = 50;
const empty = () => ({ version: 1, categories: [], days: {}, requests: [], results: [] });
export const config = () => store.state.settings.chatGPT;
let running, readingWallet;

function validDate(key) {
  if (typeof key !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
  const date = new Date(`${key}T00:00:00Z`);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === key;
}

async function github(c, path = '', options = {}) {
  const { method = 'GET', body } = options;
  return fetch(`${API}/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}${path}`, {
    method,
    cache: 'no-store',
    headers: {
      Authorization: `Bearer ${c.token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    body: body && JSON.stringify(body),
  });
}

async function privateRepo(c) {
  if (!c?.owner || !c.repo || !c.token || !validDate(c.from) || c.from > todayKey()) {
    throw new Error('Preencha o repositório privado, o token e a data inicial.');
  }
  const res = await github(c);
  if (!res.ok) throw new Error('Confira o repositório e o acesso do token.');
  const repo = await res.json();
  if (repo.visibility !== 'private' || repo.private !== true || repo.archived) {
    throw new Error('Use um repositório privado e ativo.');
  }
  if (!repo.default_branch) throw new Error('Inicialize o repositório privado com um README.');
  return repo.default_branch;
}

export async function check(c) {
  await privateRepo(c);
}

function encode(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function read(c, branch) {
  const res = await github(c, `/contents/${PATH}?ref=${encodeURIComponent(branch)}`);
  if (res.status === 404) return { doc: empty() };
  if (!res.ok) throw new Error('Não consegui abrir o arquivo de check-in no GitHub.');
  const file = await res.json();
  try {
    const doc = decodeDocument(file);
    if (doc.version !== 1 || !Array.isArray(doc.requests) || doc.requests.length > LIMIT || !Array.isArray(doc.results)) {
      throw new Error('formato');
    }
    return { doc, sha: file.sha };
  } catch {
    throw new Error('O arquivo de check-in está fora do formato esperado.');
  }
}

function decodeDocument(file) {
  if (file.encoding !== 'base64' || !file.sha) throw new Error('Arquivo da Central fora do formato esperado.');
  const bytes = Uint8Array.from(atob(file.content), ch => ch.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

export async function readCentralWallet() {
  const c = config();
  const session = store.getSession();
  if (!session) throw new Error('Destranque o Caderno.');
  if (!c) throw new Error('Conecte o repositório privado em Ajustes → Check-in com ChatGPT.');
  const record = await readWalletForConnection(c);
  if (config() !== c || store.getSession() !== session) throw new Error('A conexão mudou. Abra a Carteira e tente de novo.');
  return record;
}

async function readWalletFile(c, branch) {
  const res = await github(c, `/contents/${WALLET_PATH}?ref=${encodeURIComponent(branch)}`);
  if (!res.ok) throw new Error(res.status === 404 ? 'A Carteira ainda não foi preparada neste repositório privado.' : 'Não consegui consultar a Carteira na Central.');
  const file = await res.json();
  const data = decodeDocument(file);
  store.centralWalletPlan(data);
  return { data, sha: file.sha, source: `${c.owner}/${c.repo}`.toLowerCase() };
}

export async function readWalletForConnection(c) {
  return readWalletFile(c, await privateRepo(c));
}

export async function addWalletItemForConnection(c, list, item, active = () => true) {
  if (!['receivables', 'payments'].includes(list)) throw new Error('Escolha renda ou despesa.');
  return saveWalletItem(c, list, item, null, active);
}

export async function saveInvestmentTransfer(c, item, previous, active = () => true) {
  const branch = await privateRepo(c);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!active()) throw new Error('Destranque o Grana para continuar.');
    const record = await readWalletFile(c, branch);
    const entries = record.data.transfers || [];
    const found = entries.find(entry => entry.id === item.id);
    const fields = ['id', 'title', 'amountCents', 'destination', 'date', 'month', 'status'];
    const matches = (a, b) => !!(a && b) && fields.every(key => (a[key] ?? null) === (b[key] ?? null));
    if (matches(found, item)) return record;
    if ((found || previous) && !matches(found, previous))
      throw new Error('Esta transferência mudou. Atualize a carteira antes de editar.');
    if (found?.status === 'completed' || found?.status === 'cancelled')
      throw new Error('Uma transferência concluída ou cancelada não pode ser alterada.');
    if (!Number.isSafeInteger(item.amountCents) || item.amountCents <= 0
      || !['planned', 'completed', 'cancelled'].includes(item.status))
      throw new Error('Informe valor e situação válidos.');
    const destination = record.data.investmentAccounts?.find(account => account.id === item.destination);
    if (!destination) throw new Error('Escolha um investimento cadastrado.');
    if (item.status === 'completed' && !item.date)
      throw new Error('Informe a data de realização.');
    let data = { ...record.data, transfers: found
      ? entries.map(entry => entry.id === item.id ? { ...entry, ...item } : entry)
      : [...entries, item] };
    if (item.status === 'completed') {
      // Aplicação já realizada = transferência interna, NÃO gasto nem renda.
      if (item.amountCents > data.balance) throw new Error('O valor supera o saldo em conta. Atualize o saldo antes de confirmar.');
      data = { ...data, balance: data.balance - item.amountCents,
        invested: data.invested + item.amountCents,
        investmentAccounts: data.investmentAccounts.map(account =>
          account.id === item.destination ? { ...account, amountCents: account.amountCents + item.amountCents } : account),
      };
    }
    store.centralWalletPlan(data);
    if (!active()) throw new Error('Destranque o Grana para continuar.');
    const response = await github(c, `/contents/${WALLET_PATH}`, {
      method: 'PUT', body: { message: item.status === 'completed' ? 'Efetivar transferência para investimento' : 'Planejar transferência para investimento',
        content: encode(JSON.stringify(data, null, 2)), branch, sha: record.sha },
    });
    if (response.ok) {
      const body = await response.json();
      if (body?.content?.sha) return { ...record, data, sha: body.content.sha };
    } else if ([401,403,404].includes(response.status))
      throw new Error('A conexão não possui autorização para gravar na Carteira.');
    else if (![409,422].includes(response.status)) throw new Error('Não foi possível salvar a transferência.');
  }
  throw new Error('Houve atualização simultânea. Atualize a Carteira e tente de novo.');
}

export function updateWalletIncomeForConnection(c, item, previous, active) {
  return saveWalletItem(c, 'receivables', item, previous, active);
}

export function updateWalletPaymentForConnection(c, item, previous, active) {
  return saveWalletItem(c, 'payments', item, previous, active);
}

export function saveWalletSubscription(c, item, previous, active) {
  return saveWalletItem(c, 'subscriptions', item, previous, active);
}

function applyWalletCashMovement(data, list, item, previous, accounts) {
  const changes = new Map();
  const direction = list === 'payments' ? -1n : 1n;
  if (previous?.cashAccount) changes.set(previous.cashAccount, -direction * BigInt(previous.amountCents));
  if (item.cashAccount) {
    if (item.cashAccount !== store.UNASSIGNED_CASH_ACCOUNT && item.cashAccount !== previous?.cashAccount
      && !accounts.some(account => account.id === item.cashAccount)) {
      throw new Error('A conta selecionada mudou. Atualize a Carteira e escolha novamente.');
    }
    changes.set(item.cashAccount, (changes.get(item.cashAccount) ?? 0n) + direction * BigInt(item.amountCents));
  }
  if (!changes.size) return data;

  const delta = [...changes.values()].reduce((sum, amount) => sum + amount, 0n);
  const updated = { ...data, balance: Number(BigInt(data.balance) + delta) };
  if (!accounts.length) return updated;

  let unassigned = BigInt(data.cashUnassigned ?? 0) + delta;
  updated.cashAccounts = data.cashAccounts.map(account => {
    const amount = changes.get(account.id) ?? 0n;
    unassigned -= amount;
    const amountCents = Number(BigInt(account.amountCents) + amount);
    if (!Number.isSafeInteger(amountCents)) throw new Error('Saldo da conta fora do intervalo.');
    return amount ? { ...account, amountCents } : account;
  });
  updated.cashUnassigned = Number(unassigned);
  return updated;
}

async function saveWalletItem(c, list, item, previous, active = () => true) {
  const branch = await privateRepo(c);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!active()) throw new Error('Destranque o Grana para voltar à Carteira.');
    const record = await readWalletFile(c, branch);
    const entries = record.data[list] || [];
    const found = entries.find(existing => existing.id === item.id);
    // Compare apenas campos persistidos. A UI acrescenta metadados de apresentação
    // (ex.: "kind": "Rendas"), que não existem no JSON e não são conflito.
    const fields = ['id', 'title', 'amountCents', 'date', 'status', 'month', 'note', 'assured', 'funding', 'cashAccount'];
    const matches = list === 'subscriptions' ? sameSubscription
      : (recorded, expected) => Boolean(recorded && expected) &&
        fields.every(key => (recorded[key] ?? null) === (expected[key] ?? null));
    if (matches(found, item)) return record;
    if ((found || previous) && !matches(found, previous)) {
      throw new Error('O registro mudou na Carteira. Atualize o Grana antes de tentar novamente.');
    }
    if (list === 'payments' && item.date && !item.date.startsWith((item.month || record.data.paymentMonth) + '-')) {
      throw new Error('A data da despesa precisa estar no mês vigente da Carteira.');
    }
    const updated = found ? entries.map(existing => existing.id === item.id ? { ...existing, ...item } : existing) : [...entries, item];
    let data = { ...record.data, [list]: updated };
    const plan = store.centralWalletPlan(data);
    if (list !== 'subscriptions') {
      data = applyWalletCashMovement(data, list, item, found, plan.cashAccounts);
      store.centralWalletPlan(data);
    }
    if (!active()) throw new Error('Destranque o Grana para voltar à Carteira.');
    let res;
    try {
      res = await github(c, `/contents/${WALLET_PATH}`, {
        method: 'PUT', body: { message: 'Registrar lançamento na Carteira', content: encode(JSON.stringify(data, null, 2)), branch, sha: record.sha },
      });
    } catch {
      // A linha pode ter sido gravada mesmo se a conexão caiu antes da resposta.
      continue;
    }
    if (res.ok) {
      try {
        const { content } = await res.json();
        if (typeof content?.sha === 'string' && content.sha) return { ...record, data, sha: content.sha };
      } catch { /* Uma nova leitura confirma a escrita pelo ID. */ }
      continue;
    }
    if ([401, 403, 404].includes(res.status)) {
      throw new Error('Esta conexão não conseguiu gravar na Carteira. Confira o acesso de escrita no repositório privado conectado ao Caderno.');
    }
    if (res.status !== 409 && res.status !== 422 && res.status < 500) break;
  }
  throw new Error('Não consegui confirmar o lançamento. Confira a Carteira e tente novamente neste formulário.');
}

export async function refreshCentralWallet() {
  const c = config();
  const wallet = store.state.wallet;
  if (!c || !store.isUnlocked() || wallet?.mode !== 'simple' || wallet.source !== `${c.owner}/${c.repo}`.toLowerCase()) return false;
  if (!readingWallet) readingWallet = readCentralWallet().then(async record => {
    if (!(await store.applyCentralWallet(record))) return false;
    if (!(await store.flush())) throw new Error('Não consegui salvar a Carteira no cofre.');
    return true;
  }).finally(() => { readingWallet = null; });
  return readingWallet;
}

function categories() {
  return store.activeCategories().filter(({ id }) => typeof id === 'string' && !Object.hasOwn(Object.prototype, id));
}

function snapshot(from, active) {
  const ids = new Set(active.map(cat => cat.id));
  const days = {};
  for (const [date, day] of Object.entries(store.state.days).sort()) {
    if (!validDate(date) || date < from || date > todayKey()) continue;
    const values = Object.fromEntries(Object.entries(day.v).filter(([id]) => ids.has(id)));
    if (day.closed || Object.keys(values).length) days[date] = { values, closed: Boolean(day.closed) };
  }
  const metadata = active.map(cat => ({
    id: cat.id, label: cat.label, type: cat.type, unit: cat.unit, levels: cat.levels,
    min: store.scaleMin(cat), max: store.scaleMax(cat),
  }));
  return { from, categories: metadata, days };
}

function validValue(cat, value) {
  if (value === null) return true;
  if (cat.type === 'toggle') return value === true;
  if (cat.type === 'text') return typeof value === 'string' && value.trim().length > 0 && value.length <= 2000;
  if (!Number.isFinite(value) || value > store.scaleMax(cat)) return false;
  if (cat.type === 'scale') return Number.isInteger(value) && value >= store.scaleMin(cat);
  if (cat.type === 'count') return Number.isInteger(value) && value > 0;
  return cat.type === 'hours' && value > 0 && Number.isInteger(value * 2);
}

// Validate the whole request before writing any field. Previous values are
// required so check-ins typed in the app can win over an out-of-date request.
function planCheckIn(request, from, active) {
  if (!validDate(request?.date) || request.date < from || request.date > todayKey()) return null;
  if (!Array.isArray(request.changes) || !request.changes.length || request.changes.length > active.length) return null;
  const byId = new Map(active.map(cat => [cat.id, cat]));
  const seen = new Set();
  const pending = [];
  for (const change of request.changes) {
    const category = byId.get(change?.category);
    if (!category || seen.has(category.id) || !Object.hasOwn(change, 'previous') || !validValue(category, change.value)) return null;
    seen.add(category.id);
    const current = store.getVal(request.date, category.id) ?? null;
    if (current === change.value) continue;
    if (current !== change.previous) return null;
    pending.push({ category, value: change.value });
  }
  return pending;
}

async function run(c, session) {
  const connected = () => store.getSession() === session && config() === c;
  const applied = new Set();
  for (let attempt = 0; attempt < 3; attempt++) {
    const branch = await privateRepo(c);
    if (!connected()) return;
    const { doc, sha } = await read(c, branch);
    if (!connected()) return;
    const active = categories();
    const results = new Map(doc.results.filter(item => typeof item?.id === 'string').map(item => [item.id, item]));
    let needsSave = false;
    for (const request of doc.requests) {
      if (typeof request?.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(request.id) || results.has(request.id)) continue;
      const plan = planCheckIn(request, c.from, active);
      for (const entry of plan || []) {
        store.setVal(request.date, entry.category.id, entry.value, { keepZero: entry.category.type === 'scale' });
      }
      results.set(request.id, { id: request.id, status: plan ? 'applied' : 'conflict' });
      if (plan) needsSave = true;
      if (plan?.length) applied.add(request.id);
    }
    if (needsSave) {
      // Persist before acknowledging. A retry sees the same values and can
      // acknowledge them without changing them again.
      if (!(await store.flush())) throw new Error('Não consegui salvar o check-in no cofre.');
      if (!connected()) return;
    }
    const next = { version: 1, ...snapshot(c.from, active), requests: [], results: [...results.values()].slice(-LIMIT) };
    if (sha && JSON.stringify(next) === JSON.stringify(doc)) return { applied: applied.size };
    const res = await github(c, `/contents/${PATH}`, {
      method: 'PUT',
      body: { message: 'Atualizar check-in do Caderno', content: encode(JSON.stringify(next, null, 2)), branch, sha },
    });
    if (res.ok) return { applied: applied.size };
    if (res.status !== 409 && res.status !== 422) break;
  }
  throw new Error('Não consegui atualizar o check-in. Confira a permissão Contents: Read and write.');
}

export async function sync() {
  const c = config();
  const session = store.getSession();
  if (!c || !session || !navigator.onLine) return;
  if (!running) running = run(c, session).finally(() => { running = null; });
  return running;
}

export function start(onApplied, onWallet = () => {}) {
  const refresh = () => {
    if (document.hidden) return;
    sync().then(result => { if (result?.applied) onApplied(); }).catch(() => {});
    refreshCentralWallet().then(changed => { if (changed) onWallet(); }).catch(() => {});
  };
  const afterChange = debounce(refresh, 15000);
  store.subscribe(reason => {
    if (['day', 'categories', 'replace'].includes(reason) && !running) afterChange();
  });
  window.addEventListener('online', refresh);
  document.addEventListener('visibilitychange', refresh);
  setInterval(refresh, 60000);
  return refresh;
}

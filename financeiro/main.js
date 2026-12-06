import { addDays, el, humanDay, monthLabel, todayKey } from '../js/utils.js';
import { centralWalletPlan, UNASSIGNED_CASH_ACCOUNT } from '../js/store.js';
import { addWalletItemForConnection, readWalletForConnection, saveWalletSubscription, updateWalletPaymentForConnection, updateWalletIncomeForConnection, saveInvestmentTransfer } from '../js/chatgpt.js';
import { monthOverview, parseCents } from './overview.js';
import { bindQuickAdd, currencies, money as brl, movements, river, spendingCalendar, spendingBreakdown, reserveForecast, projectedBalances, subscriptions } from './experience.js';
import { normalizeSubscriptions, subscriptionTypes } from './subscriptions.js';
import { FINANCE_ACCESS, openTransfer } from '../js/companion-transfer.js';

import * as biometria from '../js/biometria.js';

const KEY = 'caderno.financeiro.acesso.v1';
const FACE_KEY = 'caderno.financeiro.face.v1';
const app = document.querySelector('#app');
let access, revision, facePassword, lastActivity = 0;
let activeEntry, refreshing;
let view = 'fluxo', movementFilter = 'Todos', selectedMonth = todayKey().slice(0, 7);
const shiftMonth = (month, delta) => { const [year, number] = month.split('-').map(Number); return new Date(Date.UTC(year, number - 1 + delta, 1)).toISOString().slice(0, 7); };
const monthLimits = { min: '2026-11', max: '2027-01' };


function render(...content) {
  document.body.classList.remove('entry');
  app.replaceChildren(el('h1', { text: 'Grana' }), ...content);
  app.scrollIntoView({ block: 'start' });
}

function login(forceSetup = false) {
  activeEntry = null;
  access = null;
  revision = null;
  facePassword = null;
  const saved = forceSetup ? null : localStorage.getItem(KEY);
  const password = el('input', { type: 'password', autocomplete: 'current-password', required: true });
  const code = el('textarea', { rows: 3, spellcheck: 'false', autocapitalize: 'none', required: true });
  const status = el('p.status', { role: 'status' });
  const submit = el('button.primary', { type: 'submit', text: saved ? 'Entrar' : 'Conectar Grana' });
  async function unlock(useFace) {
    submit.disabled = true;
    status.classList.remove('error');
    status.textContent = 'Abrindo a Carteira…';
    try {
      const envelope = saved || code.value.trim();
      const secret = useFace ? await biometria.entrar(FACE_KEY) : password.value;
      const connection = await openTransfer(envelope, secret, FINANCE_ACCESS);
      const record = await readWalletForConnection(connection);
      const wallet = centralWalletPlan(record.data);
      if (!form.isConnected) return;
      if (!saved) {
        localStorage.setItem(KEY, envelope);
        biometria.desarmar(FACE_KEY);
      }
      facePassword = biometria.armada(FACE_KEY) ? null : secret;
      password.value = '';
      code.value = '';
      access = connection;
      lastActivity = Date.now();
      revision = record.sha;
      showWallet(wallet);
    } catch (error) {
      status.classList.add('error');
      status.textContent = useFace && (['prf', 'selo', 'cancelado', 'desarmada'].includes(error.message) || ['NotAllowedError', 'NotSupportedError'].includes(error.name))
        ? faceError(error) : error.message;
    } finally { submit.disabled = face.disabled = false; }
  }
  const face = el('button.primary', { type: 'button', text: 'Entrar com Face ID', onclick: () => { face.disabled = true; unlock(true); } });
  const canUnlockWithFace = Boolean(saved && biometria.armada(FACE_KEY));
  const form = el('form.panel.stack', { onsubmit: event => { event.preventDefault(); face.disabled = true; unlock(false); } }, [
    ...(!saved ? [
      el('p.muted', { text: 'No Caderno instalado, vá em Ajustes → Dados dos outros apps → Conectar app Financeiro, escolha uma senha e copie o código cifrado.' }),
      el('label', {}, ['Código do Caderno', code]),
    ] : []),
    canUnlockWithFace ? face : null,
    el(canUnlockWithFace ? 'details.connection-settings' : 'div.stack', {}, [
      canUnlockWithFace ? el('summary', { text: 'Usar senha' }) : null,
      el('label', {}, [saved ? 'Senha do Grana' : 'Senha escolhida ao gerar o código', password]),
      el('div.actions', {}, [submit, saved ? el('button', { type: 'button', text: 'Usar outro código', onclick: () => login(true) }) : null]),
    ]),
    status,
  ]);
  render(form);
  document.body.classList.add('entry');
}

function faceError(error) {
  if (error.message === 'prf' || error.name === 'NotSupportedError') return 'O Face ID não está disponível neste navegador. Use a senha do Grana.';
  if (error.name === 'NotAllowedError' || error.message === 'cancelado') return 'Face ID cancelado. Toque para tentar novamente.';
  return 'Não consegui abrir com Face ID. Entre com a senha do Grana.';
}

function faceSetupButton(status) {
  const connection = access;
  let pending;
  const button = el('button', { type: 'button', text: 'Ativar Face ID', onclick: async () => {
    button.disabled = true;
    try {
      const credential = pending ? await biometria.completarCredencial(pending) : await biometria.criarCredencial('Grana');
      if (access !== connection || !facePassword) return;
      if (credential.precisaSegundoToque) {
        pending = credential;
        button.textContent = 'Confirmar Face ID';
        return;
      }
      await biometria.guardar(facePassword, credential, FACE_KEY);
      if (access !== connection) return;
      facePassword = null;
      button.remove();
      status.textContent = 'Face ID ativado.';
    } catch (error) { status.textContent = faceError(error); }
    finally { button.disabled = false; }
  } });
  return button;
}

function percent(value, total) {
  return total ? Number(value * 10000n / total) / 100 : 0;
}

function expensesChart(overview) {
  const total = overview.expenses.total;
  if (!total) return null;
  const chart = overview.largestPayments.map(item => [item.title, BigInt(item.amountCents)]);
  if (overview.otherPayments > 0n) chart.push(['Outras despesas', overview.otherPayments]);
  return el('section.panel.stack.spending-panel', {}, [
    el('div', {}, [
      el('h2', { text: 'Peso das despesas' }),
      el('p.meta.muted', { text: 'Participação no total de despesas registradas no mês' }),
    ]),
    el('ul.spending-list', {}, chart.map(([title, value]) => {
      const share = percent(value, total);
      return el('li', {}, [
        el('div.spending-name', {}, [
          el('span', { text: title }),
          el('span.money', { text: `${brl(value)} · ${share.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%` }),
        ]),
        el('div.spending-track', { 'aria-hidden': 'true' }, [
          el('span', { style: { '--width': share + '%' } }),
        ]),
      ]);
    })),
  ]);
}

function openWalletEntry(wallet, type, button, selected = null) {
  if (!access || activeEntry) return;
  const isIncome = type === 'receivables';

  const label = isIncome ? 'renda' : 'despesa';
  const title = el('input', { type: 'text', name: 'title', maxlength: 120, required: true, autofocus: true });
  const amount = el('input', { type: 'text', name: 'amount', inputmode: 'decimal', placeholder: '0,00', maxlength: 24, required: true });
  const currentMonth = selected?.month || selected?.date?.slice(0,7) || selectedMonth;
  const date = el('input', { type: 'date', name: 'date' });
  const today = todayKey();
  if (!isIncome) {
    const first = `${currentMonth}-01`;
    const [year, month] = currentMonth.split('-').map(Number);
    const nextMonth = month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`;
    date.min = first;
    date.max = addDays(`${nextMonth}-01`, -1);
  }
  if (isIncome && selectedMonth === today.slice(0,7) || !isIncome && today.startsWith(currentMonth + '-')) date.value = today;
  if (selected) { title.value = selected.title; amount.value = selected.amountCents == null ? '' : (selected.amountCents / 100).toFixed(2).replace('.', ','); date.value = selected.date || ''; }
  const status = el('select', { name: 'status' }, [
    el('option', { value: 'pending', text: isIncome ? 'A receber' : 'A pagar' }),
    el('option', { value: isIncome ? 'received' : 'paid', text: isIncome ? 'Recebida' : 'Paga' }),
  ]);
  if (selected) status.value = selected.status;
  const funding = el('select', { name: 'funding' }, [
    el('option', { value: '', text: 'Fluxo do mês' }),
    el('option', { value: 'investment', text: 'Resgate de investimento' }),
  ]);
  funding.value = selected?.funding || '';
  const fundingField = el('label', {}, ['Origem do pagamento', funding]);
  const cashAccount = el('select', { name: 'cashAccount' }, [
    el('option', { value: UNASSIGNED_CASH_ACCOUNT, text: 'Atualizar saldo total' }),
    ...wallet.cashAccounts.map(account => el('option', { value: account.id, text: account.label })),
    el('option', { value: '', text: 'Já incluído no saldo' }),
  ]);
  if (selected?.cashAccount && ![...cashAccount.options].some(option => option.value === selected.cashAccount)) {
    cashAccount.add(el('option', { value: selected.cashAccount, text: 'Manter conta anterior' }));
  }
  const legacySettlement = selected && selected.status !== 'pending' && !selected.funding && !selected.cashAccount;
  cashAccount.value = selected?.cashAccount ?? (legacySettlement ? '' : UNASSIGNED_CASH_ACCOUNT);
  const cashField = el('label', {}, ['Atualizar saldo em conta', cashAccount]);
  const cashHint = el('p.meta.muted', {});
  function showSettlementFields() {
    fundingField.hidden = status.value !== 'paid';
    cashField.hidden = status.value === 'pending' || funding.value === 'investment';
    cashHint.textContent = status.value === 'pending' ? 'Este valor entra na projeção do fluxo.'
      : funding.value === 'investment' ? 'A despesa entra no fluxo com origem em resgate.'
      : 'Se o movimento já faz parte do saldo informado no Grana, selecione “Já incluído no saldo”.';
  }
  status.addEventListener('change', showSettlementFields);
  funding.addEventListener('change', showSettlementFields);
  showSettlementFields();
  const receipt = el('p.status', { role: 'status' });
  const save = el('button.primary', { type: 'submit', text: `Salvar ${label}` });
  const cancel = el('button', { type: 'button', text: 'Cancelar', onclick: () => dialog.close() });
  const connection = access;
  const id = selected?.id || `grana-${crypto.randomUUID()}`;
  let saving = false;
  const active = () => access === connection && dialog.isConnected;
  const controls = [title, amount, date, status, funding, cashAccount, save, cancel];
  const dialog = el('dialog.wallet-entry', { 'aria-labelledby': 'wallet-entry-title',
    oncancel: event => { if (saving) event.preventDefault(); },
    onclose: () => {
      if (activeEntry === dialog) activeEntry = null;
      dialog.remove();
      if (button.isConnected) button.focus();
    },
  }, [el('form.stack', { onsubmit: async event => {
    event.preventDefault();
    if (saving || !active()) return;
    receipt.classList.remove('error');
    const amountCents = parseCents(amount.value);
    if (!amountCents || !title.value.trim()) {
      receipt.classList.add('error');
      receipt.textContent = 'Preencha a descrição e um valor maior que zero.';
      (!title.value.trim() ? title : amount).focus();
      return;
    }
    const item = {
      id, title: title.value.trim(), amountCents, date: date.value || null, status: status.value,
      ...(!isIncome ? {
        month: selected?.month || currentMonth,
        funding: status.value === 'paid' ? funding.value || null : null,
      } : {}),
      ...(selected?.note ? { note: selected.note } : {}),
      ...(isIncome && selected?.assured ? { assured: true } : {}),
      cashAccount: cashField.hidden ? null : cashAccount.value || null,
    };
    saving = true;
    controls.forEach(control => { control.disabled = true; });
    receipt.textContent = 'Salvando na Carteira…';
    try {
      const record = selected ? await (isIncome ? updateWalletIncomeForConnection(connection, item, selected, active) : updateWalletPaymentForConnection(connection, item, selected, active))
        : await addWalletItemForConnection(connection, type, item, active);
      if (!active()) return;
      revision = record.sha;
      dialog.close();
      showWallet(centralWalletPlan(record.data), isIncome ? 'Renda registrada.' : 'Despesa registrada.');
      app.querySelector('#wallet-feedback')?.focus();
    } catch (error) {
      if (!active()) return;
      receipt.classList.add('error');
      receipt.textContent = error.message || 'Não consegui confirmar o lançamento. Tente novamente neste formulário.';
    } finally {
      saving = false;
      controls.forEach(control => { control.disabled = false; });
    }
  } }, [
    el('h2', { id: 'wallet-entry-title', text: selected ? `Editar ${label}` : `Adicionar ${label}` }),
    el('label', {}, ['Descrição', title]),
    el('label', {}, ['Valor em reais', amount]),
    el('div.wallet-entry-fields', {}, [el('label', {}, ['Data', date]), el('label', {}, ['Situação', status])]),
    isIncome ? null : fundingField,
    cashField,
    selected?.note ? el('p.meta.muted', { text: selected.note }) : null,
    cashHint,
    el('div.actions', {}, [save, cancel]),
    receipt,
  ])]);
  app.append(dialog);
  activeEntry = dialog;
  dialog.showModal();
}

function editTransfer(wallet, selected, from) {
  if (!access || activeEntry) return;
  if (selected && selected.status !== 'planned') return;
  const title = el('input', { type: 'text', value: selected?.title || 'Aplicação para investimento', maxlength: 120, required: true });
  const amount = el('input', { type: 'text', inputmode: 'decimal', value: selected ? (selected.amountCents / 100).toFixed(2).replace('.', ',') : '', placeholder: '0,00', required: true });
  const destination = el('select', {}, wallet.investmentAccounts.map(account =>
    el('option', { value: account.id, text: account.label, selected: account.id === (selected?.destination || 'btg') })));
  const state = el('select', {}, [
    el('option', { value: 'planned', text: 'Planejada', selected: true }),
    el('option', { value: 'completed', text: 'Já aplicada — confirmar transferência' }),
    el('option', { value: 'cancelled', text: 'Cancelar planejamento' }),
  ]);
  const date = el('input', { type: 'date', value: selected?.date || '', max: todayKey() });
  const status = el('p.status', { role: 'status' });
  const save = el('button.primary', { type: 'submit', text: 'Salvar transferência' });
  const cancel = el('button', { type: 'button', text: 'Voltar', onclick: () => dialog.close() });
  const connection = access;
  const id = selected?.id || 'transfer-' + crypto.randomUUID();
  const controls = [title, amount, destination, state, date, save, cancel];
  let saving = false;
  const active = () => access === connection && dialog.isConnected;
  const dialog = el('dialog.wallet-entry', { 'aria-labelledby': 'investment-transfer-title',
    oncancel: event => { if (saving) event.preventDefault(); },
    onclose: () => { if (activeEntry === dialog) activeEntry = null; dialog.remove(); from?.isConnected && from.focus(); },
  }, [el('form.stack', { onsubmit: async event => {
    event.preventDefault();
    if (saving || !active()) return;
    status.classList.remove('error');
    const amountCents = parseCents(amount.value);
    if (!amountCents || !title.value.trim()) { status.textContent = 'Informe um valor válido.'; status.classList.add('error'); return; }
    const completed = state.value === 'completed';
    if (completed && !date.value) { status.textContent = 'Informe a data da aplicação realizada.'; status.classList.add('error'); date.focus(); return; }
    if (completed && date.value > todayKey()) { status.textContent = 'A data de aplicação realizada não pode ser futura.'; status.classList.add('error'); return; }
    const item = { id, title: title.value.trim(), amountCents, destination: destination.value,
      date: completed ? date.value : (date.value || null),
      month: selected?.month || selectedMonth, status: state.value };
    saving = true;
    controls.forEach(field => { field.disabled = true; });
    status.textContent = completed ? 'Confirmando transferência…' : 'Salvando planejamento…';
    try {
      const result = await saveInvestmentTransfer(connection, item, selected, active);
      if (!active()) return;
      revision = result.sha;
      dialog.close();
      showWallet(centralWalletPlan(result.data), completed ? 'Aplicação confirmada: conta e investimento atualizados sem alterar patrimônio.'
        : 'Transferência salva. O saldo atual não foi alterado.');
    } catch (error) {
      if (!active()) return;
      status.classList.add('error');
      status.textContent = error.message || 'Não foi possível gravar a transferência.';
    } finally { saving = false; controls.forEach(field => { field.disabled = false; }); }
  } }, [
    el('h2', { id: 'investment-transfer-title', text: selected ? 'Editar aplicação' : 'Transferir para investimento' }),
    el('p.meta.muted', { text: 'Mover dinheiro da conta para um investimento não é gasto. O patrimônio permanece igual.' }),
    el('label', {}, ['Descrição', title]),
    el('label', {}, ['Valor', amount]),
    el('label', {}, ['Destino', destination]),
    el('label', {}, ['Situação', state]),
    el('label', {}, ['Data (se já realizada)', date]),
    el('p.meta.muted', { text: 'Planejada: afeta só a projeção. Já aplicada: desconta da conta, soma ao investimento e não permite uma segunda confirmação.' }),
    el('div.actions', {}, [save, cancel]), status,
  ])]);
  app.append(dialog);
  activeEntry = dialog;
  dialog.showModal();
}

function editSubscription(wallet, selected, from) {
  if (!access || activeEntry) return;
  const previous = selected ? normalizeSubscriptions([selected])[0] : null;
  const type = el('select', {}, Object.entries(subscriptionTypes).map(([value, text]) =>
    el('option', { value, text, selected: value === (previous?.type || 'subscription') })));
  const currency = el('select', {}, Object.entries(currencies).map(([key, text]) =>
    el('option', { value: key, text, selected: key === (previous?.currency || 'BRL') })));
  const title = el('input', { value: previous?.title || '', required: true, maxlength: 100, autofocus: true });
  const amount = el('input', { value: previous?.amountCents != null ? (previous.amountCents / 100).toFixed(2).replace('.', ',') : '', inputmode: 'decimal', placeholder: 'A definir', maxlength: 24 });
  const day = el('input', { type: 'number', min: 1, max: 31, step: 1, value: previous?.day || '', placeholder: 'A definir', inputmode: 'numeric' });
  const nextChargeMonth = el('input', { type: 'month', value: previous?.nextChargeMonth || '' });
  const dataList = el('datalist', { id: 'grana-cards' }, [...new Set(wallet.subscriptions.map(item => item.card))].map(card => el('option', { value: card })));
  const card = el('input', { value: previous?.card || '', maxlength: 70, list: 'grana-cards', placeholder: 'A definir' });
  const state = el('select', {}, [
    el('option', { text: 'Ativa', value: 'active', selected: previous?.active !== false }),
    el('option', { text: 'Pausada', value: 'paused', selected: previous?.active === false }),
  ]);
  const status = el('p.status', { role: 'status' });
  const submit = el('button.primary', { type: 'submit', text: 'Salvar' });
  const cancel = el('button', { type: 'button', text: 'Cancelar', onclick: () => dialog.close() });
  const id = previous?.id || 'sub-' + crypto.randomUUID();
  const connection = access;
  const fields = [title, type, amount, currency, day, nextChargeMonth, card, state, submit, cancel];
  let saving = false;
  const active = () => access === connection && dialog.isConnected;
  const dialog = el('dialog.wallet-entry', { 'aria-labelledby': 'subscription-title',
    oncancel: event => { if (saving) event.preventDefault(); },
    onclose: () => { if (activeEntry === dialog) activeEntry = null; dialog.remove(); if (from.isConnected) from.focus(); },
  }, [el('form.stack', { onsubmit: async event => {
    event.preventDefault();
    if (saving || !active()) return;
    status.classList.remove('error');
    try {
      const [item] = normalizeSubscriptions([{
        id, title: title.value, type: type.value,
        amountCents: amount.value.trim() ? parseCents(amount.value) : null,
        currency: currency.value, day: day.value ? Number(day.value) : null,
        card: card.value, active: state.value === 'active', nextChargeMonth: nextChargeMonth.value || null,
      }]);
      saving = true;
      fields.forEach(field => { field.disabled = true; });
      status.textContent = 'Salvando na Carteira…';
      const record = await saveWalletSubscription(connection, item, previous, active);
      if (!active()) return;
      revision = record.sha;
      dialog.close();
      showWallet(centralWalletPlan(record.data), item.type === 'fixed-card' ? 'Gasto fixo salvo.' : 'Assinatura salva.');
    } catch (error) {
      status.classList.add('error');
      status.textContent = error.message;
    } finally {
      saving = false;
      fields.forEach(field => { field.disabled = false; });
    }
  } }, [
    el('h2', { id: 'subscription-title', text: previous?.type === 'fixed-card' ? 'Editar gasto fixo' : previous ? 'Editar assinatura' : 'Nova assinatura' }),
    el('label', {}, ['Serviço', title]),
    el('label', {}, ['Tipo', type]),
    el('div.subscription-columns', {}, [el('label', {}, ['Valor mensal', amount]), el('label', {}, ['Moeda', currency])]),
    el('div.subscription-columns', {}, [el('label', {}, ['Dia da cobrança', day]), el('label', {}, ['Situação', state])]),
    el('label', {}, ['Mês da próxima cobrança (opcional)', nextChargeMonth]),
    el('label', {}, ['Cartão ou forma de cobrança (opcional)', card, dataList]),
    el('p.meta.muted', { text: 'Sem valor, dia ou cartão? Deixe em branco para completar depois.' }),
    el('div.actions', {}, [submit, cancel]), status,
  ])]);
  app.append(dialog);
  activeEntry = dialog;
  dialog.showModal();
}

const programBrand = {
  livelo: { domain: 'livelo.com.br', monogram: 'L', color: '#e6007e' },
  btg: { domain: 'btgpactual.com', monogram: 'BTG', color: '#17448f' },
  itau: { domain: 'itau.com.br', monogram: 'I', color: '#ed6b00' },
  smiles: { domain: 'smiles.com.br', monogram: 'S', color: '#fa6928' },
  latam: { domain: 'latamairlines.com', monogram: 'LA', color: '#a31d36' },
};
const pointNumber = value => new Intl.NumberFormat('pt-BR').format(value);

function pointsPanel(programs) {
  const known = programs.filter(item => item.balance !== null);
  const missing = programs.filter(item => item.balance === null);
  const cards = programs.map(item => {
    const brand = programBrand[item.id] || { domain: '', monogram: item.name.slice(0, 2), color: '#52656f' };
    const mark = el('span.points-brandmark', { style: { '--program-color': brand.color } }, [
      el('span.points-monogram', { text: brand.monogram }),
      ...(brand.domain ? [el('img', {
        src: 'https://www.google.com/s2/favicons?domain=' + brand.domain + '&sz=128',
        alt: '', loading: 'lazy',
        onerror: event => { event.currentTarget.style.display = 'none'; },
      })] : []),
    ]);
    const tags = [
      item.club ? item.club + (item.monthlyBonus ? ' · +' + pointNumber(item.monthlyBonus) + '/mês' : '') : null,
      item.tier ? 'Categoria ' + item.tier : null,
      item.card || null,
      item.status === 'Ativo' ? 'Programa ativo' : null,
    ].filter(Boolean);
    return el('article.points-card', {}, [
      el('div.points-card-head', {}, [
        mark,
        el('div.points-card-name', {}, [
          el('strong', { text: item.name }),
          el('small', { text: item.kind === 'miles' ? 'Programa de milhas' : 'Programa de pontos' }),
        ]),
      ]),
      el('div.points-card-value', {}, [
        el('strong', { text: item.balance === null ? 'A confirmar' : pointNumber(item.balance) }),
        el('span', { text: item.balance === null ? 'saldo ainda não informado' : item.kind === 'miles' ? 'milhas' : 'pontos' }),
      ]),
      ...(Number.isSafeInteger(item.qualifyingPoints) ? [
        el('div.points-qualification', {}, [
          el('span', { text: 'Pontos qualificáveis' }),
          el('strong', { text: pointNumber(item.qualifyingPoints) }),
          item.nextTier && Number.isSafeInteger(item.pointsToNextTier)
            ? el('small', { text: 'Faltam ' + pointNumber(item.pointsToNextTier) + ' para ' + item.nextTier }) : null,
        ]),
      ] : []),
      ...tags.map(tag => el('span.points-chip', { text: tag })),
      item.milesExpiration ? el('span.points-chip', { text: 'Milhas: ' + item.milesExpiration.toLowerCase() }) : null,
      item.updatedAt ? el('small.points-updated', { text: 'Atualizado em ' + item.updatedAt.slice(8, 10) + '/' + item.updatedAt.slice(5, 7) }) : null,
    ]);
  });
  return el('section.stack.points-page', { 'aria-label': 'Pontos e milhas' }, [
    el('div.points-intro', {}, [
      el('p.eyebrow', { text: 'CARTEIRA DE RECOMPENSAS' }),
      el('h2', { text: 'Pontos & Milhas' }),
      el('p', { text: 'Saldos informados dos seus programas. Pontos e milhas não são convertidos em reais nem somados entre programas.' }),
    ]),
    el('div.points-statline', {}, [
      el('div', {}, [el('strong', { text: String(programs.length) }), el('span', { text: 'programas' })]),
      el('div', {}, [el('strong', { text: String(known.length) }), el('span', { text: 'com saldo' })]),
      el('div', {}, [el('strong', { text: String(missing.length) }), el('span', { text: 'a confirmar' })]),
    ]),
    el('div.points-grid', {}, cards),
    el('p.points-footnote', { text: 'Milhas resgatáveis e pontos qualificáveis são saldos diferentes. Estes dados vêm dos prints e não são sincronizados automaticamente com os programas.' }),
  ]);
}

function showWallet(wallet, message = '') {
  const month = selectedMonth;
  const currentMonth = todayKey().slice(0, 7);
  const showForecast = month > currentMonth || (month === currentMonth && month === wallet.paymentMonth);
  const overview = monthOverview(wallet, month);
  const hasSettlements = [...wallet.payments, ...wallet.receivables].some(item => item.cashAccount);
  const feedback = el('p.status.wallet-feedback', { id: 'wallet-feedback', role: 'status', tabindex: -1, text: message });
  const refresh = el('button', { type: 'button', text: 'Atualizar Carteira', onclick: async () => {
    refresh.disabled = true;
    feedback.classList.remove('error');
    feedback.textContent = 'Consultando a Carteira…';
    try {
      if (!(await refreshWallet('Carteira atualizada.'))) feedback.textContent = 'Carteira conferida.';
    } catch (error) { feedback.classList.add('error'); feedback.textContent = error.message; }
    finally { refresh.disabled = false; }
  } });
  const next = overview.nextPayment;
  const monthNav = el('div.month-nav', { role: 'group', 'aria-label': 'Selecionar mês' }, [
    el('button.month-arrow', { type: 'button', text: '‹', 'aria-label': 'Mês anterior', disabled: month <= monthLimits.min, onclick: () => { selectedMonth = shiftMonth(selectedMonth, -1); showWallet(wallet); } }),
    el('div.month-current', {}, [el('strong', { text: monthLabel(month) }), el('small', { text: month === todayKey().slice(0,7) ? 'Mês atual' : month > todayKey().slice(0,7) ? 'Planejamento' : 'Histórico' })]),
    el('button.month-arrow', { type: 'button', text: '›', 'aria-label': 'Próximo mês', disabled: month >= monthLimits.max, onclick: () => { selectedMonth = shiftMonth(selectedMonth, 1); showWallet(wallet); } }),
  ]);
  const launcher = el('details.finance-add-menu', {}, [
    el('summary', { 'aria-label': 'Novo lançamento', text: '+' }),
    el('div.finance-add-options', {}, [
      addButton('Adicionar renda', 'receivables', 'income'),
      addButton('Adicionar despesa', 'payments', 'expense'),
      el('button.income', { type: 'button', text: 'Aplicar / transferir', onclick: () => { launcher.open = false; editTransfer(wallet, null, launcher.querySelector('summary')); } }),
    ]),
  ]);
  bindQuickAdd(launcher);
  function addButton(text, type, tone) {
    const button = el('button.' + tone, { type: 'button', text, onclick: () => {
      launcher.open = false;
      openWalletEntry(wallet, type, launcher.querySelector('summary'));
    } });
    return button;
  }
  let content;
  if (view === 'pontos') {
    content = pointsPanel(wallet.loyaltyPrograms || []);
  } else if (view === 'assinaturas') {
    content = subscriptions(wallet.subscriptions, (item, trigger) => editSubscription(wallet, item, trigger));
  } else if (view === 'movimentos') {
    content = movements(wallet, movementFilter, filter => { movementFilter = filter; showWallet(wallet); }, () => { launcher.open = true; launcher.querySelector('button')?.focus(); }, item => openWalletEntry(wallet, 'payments', app.querySelector('.finance-nav'), item), item => openWalletEntry(wallet, 'receivables', app.querySelector('.finance-nav'), item), month);
  } else {
    content = el('section.stack', { 'aria-label': 'Fluxo' }, [
      el('section.panel.stack.balance-priority', {}, [
        el('p.eyebrow', { text: (hasSettlements ? 'Base de ' : wallet.balanceEstimated ? 'Posição informada · ' : 'Posição confirmada · ')
          + humanDay(wallet.date) + (hasSettlements ? ' + baixas registradas' : '') }),
        el('div.balance-primary', {}, [el('span', { text: 'Na conta' }), el('strong', { text: brl(wallet.balance) })]),
        ...(wallet.cashAccounts || []).map(bank => el('div.balance-secondary.cash-bank-row', {}, [
          el('span', { text: bank.label }),
          el('strong', { text: brl(bank.amountCents) }),
        ])),
        wallet.cashAccounts.length && wallet.cashUnassigned ? el('div.balance-secondary.cash-bank-row', {}, [
          el('span', { text: 'Movimentos sem banco informado' }),
          el('strong', { text: brl(wallet.cashUnassigned) }),
        ]) : null,
        el('div.balance-secondary', {}, [el('span', { text: 'Investimentos' }), el('strong', { text: brl(wallet.invested) })]),
        el('div.balance-secondary', {}, [el('span', { text: 'Patrimônio atual' }), el('strong', { text: brl(BigInt(wallet.balance) + BigInt(wallet.invested)) })]),
      ]),
      el('section.panel.stack.investment-transfer-panel', {}, [
        el('div.view-heading', {}, [el('h2', { text: 'Aplicações e transferências' }),
          el('button.plan-edit', { type: 'button', text: '+ Registrar transferência', onclick: () => editTransfer(wallet, null, app.querySelector('.finance-nav')) })]),
        ...(wallet.transfers || []).filter(item => item.status !== 'cancelled').map(item =>
          el('button.transfer-record', { type: 'button', disabled: item.status !== 'planned',
            onclick: () => editTransfer(wallet, item, app.querySelector('.finance-nav')) }, [
            el('span', {}, [el('strong', { text: item.title }),
              el('small', { text: (item.status === 'planned' ? 'Planejada' : 'Realizada') + ' · ' +
                (wallet.investmentAccounts.find(account => account.id === item.destination)?.label || item.destination) })]),
            el('span', {}, [el('strong', { text: brl(item.amountCents) }),
              el('small', { text: item.status === 'planned' ? 'Editar / confirmar ›' : 'Concluída' })]),
          ])),
      ]),
      showForecast ? projectedBalances(wallet, month) : null,
      showForecast ? reserveForecast(wallet, month) : null,
      river(wallet, overview, month),
      overview.expenses.total > 0n ? spendingCalendar(wallet, month) : null,
      spendingBreakdown(wallet, month),
      wallet.receivables.some(item => item.status === 'pending' && (item.date === null || item.date.slice(0, 7) <= month))
        ? el('section.panel.stack', {}, [
          el('h2', { text: 'A receber' }),
          ...wallet.receivables.filter(item => item.status === 'pending' && (item.date === null || item.date.slice(0, 7) <= month)).map(item =>
            el('div.pending-receivable', {}, [el('span', { text: item.title }), el('strong', { text: brl(item.amountCents) })])),
          el('p.finance-hint', { text: 'Valores previstos, ainda não incluídos no saldo em conta.' }),
        ]) : null,
      month === '2026-12' ? el('section.panel.stack', {}, [el('h2', { text: 'Contas de dezembro' }),
        ...wallet.payments.filter(item => (item.month || wallet.paymentMonth) === month).map(item => el('button.planned-row', { type: 'button', onclick: () => openWalletEntry(wallet, 'payments', app.querySelector('.finance-nav'), item) }, [
          el('span', {}, [el('strong', { text: item.title }), item.note ? el('small', { text: item.note }) : null]),
          el('span', { text: item.amountCents === null ? 'Definir valor ↗' : brl(item.amountCents) })]))]) : null,
      next ? el('section.panel.wallet-due', {}, [
        el('div', {}, [
          el('p.eyebrow', { text: next.date < todayKey() ? 'Conta atrasada' : 'Próxima conta' }),
          el('p.wallet-due-title', { text: next.title }),
          el('p.meta.muted', { text: humanDay(next.date) }),
        ]),
        el('span.money', { text: next.amountCents === null ? 'A definir' : brl(next.amountCents) }),
      ]) : null,
      expensesChart(overview),
      el('details.panel.reference-balance', { open: true }, [
        el('summary', {}, [el('span', { text: 'Onde está investido' }), el('strong', { text: brl(wallet.invested) })]),
        el('p.meta.muted', { text: humanDay(wallet.date) + (wallet.balanceEstimated ? ' · saldo em conta estimado' : '') }),
        ...wallet.investmentAccounts.map(bank => el('div.investment-tag-row', {}, [
          el('span.investment-tag', { text: bank.label }),
          el('strong', { text: brl(bank.amountCents) }),
          bank.estimated ? el('small', { text: 'estimado' }) : null,
        ])),
      ]),
    ]);
  }
  const destinations = [['fluxo', 'Fluxo'], ['movimentos', 'Movimentos'], ['assinaturas', 'Assinaturas'], ['pontos', 'Pontos']];
  const dock = el('div.finance-dock', {}, [
    el('nav.finance-nav', { 'aria-label': 'Seções do Grana' }, destinations.map(([id, label]) =>
      el('button.nav-' + id, { type: 'button', text: label, 'aria-current': view === id ? 'page' : null, onclick: () => {
        if (view === id) return;
        view = id;
        showWallet(wallet);
        app.querySelector('h2')?.setAttribute('tabindex', '-1');
        app.querySelector('h2')?.focus({ preventScroll: true });
      } }))),
    launcher,
  ]);
  // Deslizar entre meses apenas na área de conteúdo, sem interferir no scroll vertical.
  if (view === 'fluxo' || view === 'movimentos') {
    let start = null;
    content.addEventListener('touchstart', e => {
      if (e.touches.length === 1 && !e.target.closest('input, button, select, dialog, details')) {
        start = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      }
    }, { passive: true });
    content.addEventListener('touchend', e => {
      if (!start || !e.changedTouches.length) return;
      const dx = e.changedTouches[0].clientX - start.x;
      const dy = e.changedTouches[0].clientY - start.y;
      start = null;
      if (Math.abs(dx) < 75 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
      const candidate = shiftMonth(selectedMonth, dx < 0 ? 1 : -1);
      if (candidate >= monthLimits.min && candidate <= monthLimits.max) { selectedMonth = candidate; showWallet(wallet); }
    }, { passive: true });
  }
  render(el('div.stack.wallet-layout', {}, [
    feedback, view === 'fluxo' || view === 'movimentos' ? monthNav : null, content,
    el('details.finance-settings', {}, [
      el('summary', { text: 'Carteira e acesso' }),
      el('div.actions.wallet-footer', {}, [refresh, facePassword && !biometria.armada(FACE_KEY) ? faceSetupButton(feedback) : null,
        el('button', { type: 'button', text: 'Trancar', onclick: () => login() })]),
    ]),
    dock,
  ]));
}

async function refreshWallet(message = '') {
  if (!access || activeEntry) return false;
  if (refreshing) return refreshing;
  const connection = access;
  const previousRevision = revision;
  refreshing = readWalletForConnection(connection).then(record => {
    if (access !== connection || activeEntry || revision !== previousRevision || record.sha === revision) return false;
    const wallet = centralWalletPlan(record.data);
    revision = record.sha;
    showWallet(wallet, message);
    return true;
  }).finally(() => { refreshing = null; });
  return refreshing;
}

function onReturn() {
  if (!access || document.hidden) return;
  if (Date.now() - lastActivity > 15 * 60000) { login(); return; }
  refreshWallet().catch(() => {});
}

for (const event of ['pointerdown', 'keydown']) document.addEventListener(event, () => { lastActivity = Date.now(); });
document.addEventListener('visibilitychange', onReturn);
setInterval(onReturn, 60000);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('../sw.js').catch(() => {});
login();

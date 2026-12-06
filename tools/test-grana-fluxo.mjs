import assert from 'node:assert/strict';
import { monthOverview, pendingReceivablesThrough } from '../financeiro/overview.js';
import { centralWalletPlan, UNASSIGNED_CASH_ACCOUNT } from '../js/store.js';
import { addWalletItemForConnection, updateWalletPaymentForConnection } from '../js/chatgpt.js';

const wallet = {
  version: 1,
  date: '2026-06-15',
  paymentMonth: '2026-06',
  balance: 90000,
  invested: 150000,
  balanceEstimated: false,
  receivables: [{ id: 'renda', title: 'Renda', amountCents: 50000, date: '2026-06-20', status: 'pending' }],
  payments: [
    { id: 'compra', title: 'Compra', amountCents: 80000, date: '2026-06-10', status: 'paid', funding: 'investment' },
    { id: 'taxa', title: 'Taxa', amountCents: 1000, date: '2026-06-10', status: 'paid' },
    { id: 'conta', title: 'Conta', amountCents: 12000, date: '2026-06-25', status: 'pending' },
  ],
};

const plan = centralWalletPlan(wallet);
assert.equal(plan.balance, wallet.balance);
assert.equal(plan.invested, wallet.invested);
const month = monthOverview(plan);
assert.equal(month.income.pending, 50000n);
assert.equal(month.investmentFunding, 80000n);
assert.equal(month.expenses.settled, 81000n);
assert.equal(month.net, 37000n);
assert.equal(monthOverview(plan, '2026-07').investmentFunding, 0n);

delete wallet.payments[0].funding;
assert.equal(monthOverview(centralWalletPlan(wallet)).net, -43000n);
wallet.payments[2].funding = 'investment';
assert.throws(() => centralWalletPlan(wallet), /Origem de pagamento inválida/);

const delayed = {
  ...plan,
  date: '2026-07-02',
  paymentMonth: '2026-07',
  receivables: [
    ...plan.receivables,
    { id: 'em-dia', amountCents: 40000, date: '2026-07-05', status: 'pending' },
    { id: 'ja-recebido', amountCents: 30000, date: '2026-06-21', status: 'received' },
    { id: 'sem-data', amountCents: 20000, date: null, status: 'pending' },
    { id: 'proximo-mes', amountCents: 10000, date: '2026-08-01', status: 'pending' },
  ],
};
assert.deepEqual(pendingReceivablesThrough(delayed, '2026-07').map(item => item.id), ['renda', 'em-dia']);
assert.equal(monthOverview(delayed).previousPendingIncome, 50000n);
assert.equal(monthOverview(delayed).income.pending, 40000n);
assert.equal(monthOverview(delayed).net, 90000n);
assert.equal(monthOverview(delayed, '2026-06').previousPendingIncome, 0n);
console.log('Fluxo do Grana passou: despesas pagas com resgate, lançamentos antigos e previsão por mês.');

let remote = { ...plan, version: 1, cashAccounts: [{ id: 'banco', label: 'Banco', amountCents: plan.balance }] };
let revision = 1;
let dropsResponse = true;
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (!url.includes('/contents/')) return Response.json({ private: true, visibility: 'private', default_branch: 'main' });
  if (options.method === 'GET') return Response.json({
    sha: String(revision), encoding: 'base64', content: Buffer.from(JSON.stringify(remote)).toString('base64'),
  });
  const body = JSON.parse(options.body);
  assert.equal(body.sha, String(revision));
  remote = JSON.parse(Buffer.from(body.content, 'base64').toString('utf8'));
  revision++;
  if (dropsResponse) { dropsResponse = false; throw new Error('A resposta se perdeu depois de salvar'); }
  return Response.json({ content: { sha: String(revision) } });
};

try {
  const connection = { owner: 'teste', repo: 'privado', token: 'teste', from: '2026-06-01' };
  const pending = plan.payments[2];
  const paid = { ...pending, status: 'paid', cashAccount: 'banco' };
  await updateWalletPaymentForConnection(connection, paid, pending);
  assert.equal(revision, 2);
  assert.equal(remote.balance, plan.balance - pending.amountCents);
  assert.equal(centralWalletPlan(remote).cashAccounts[0].amountCents, remote.balance);
  assert.equal(monthOverview(remote).net, month.net);

  const corrected = { ...paid, amountCents: paid.amountCents + 1000, cashAccount: UNASSIGNED_CASH_ACCOUNT };
  await updateWalletPaymentForConnection(connection, corrected, paid);
  assert.equal(remote.balance, plan.balance - corrected.amountCents);
  assert.equal(centralWalletPlan(remote).cashAccounts[0].amountCents, plan.balance);
  assert.equal(remote.cashUnassigned, -corrected.amountCents);

  await updateWalletPaymentForConnection(connection, { ...pending, cashAccount: null }, corrected);
  assert.equal(remote.balance, plan.balance);
  assert.equal(remote.cashUnassigned, 0);

  const oldPayment = plan.payments[1];
  await updateWalletPaymentForConnection(connection, { ...oldPayment, title: 'Taxa corrigida' }, oldPayment);
  assert.equal(remote.balance, plan.balance);

  await addWalletItemForConnection(connection, 'receivables', {
    id: 'renda-nova', title: 'Renda nova', amountCents: 4200, date: plan.date, status: 'received', cashAccount: UNASSIGNED_CASH_ACCOUNT,
  });
  assert.equal(remote.balance, plan.balance + 4200);
  assert.equal(remote.cashUnassigned, 4200);
  assert.equal(remote.invested, plan.invested);
} finally {
  globalThis.fetch = originalFetch;
}
console.log('Baixas do Grana passaram: atualização por diferença, estorno e reenvio sem débito duplicado.');

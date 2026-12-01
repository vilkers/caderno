import assert from 'node:assert/strict';
import { normalizeSubscriptions, sameSubscription, subscriptionGroups } from '../financeiro/subscriptions.js';

const legacy = { id: 'sub-musica', title: 'Música', amountCents: 1200, day: 5, card: 'Cartão' };
const mobile = { id: 'sub-celular', title: 'Celular', type: 'fixed-card', amountCents: 5500 };
const gym = { id: 'sub-academia', title: 'Academia', type: 'fixed-card' };
const paused = { id: 'sub-pausada', title: 'Pausada', amountCents: 2000, active: false };
const pending = { id: 'sub-pendente', title: 'Com valor a definir' };
const records = normalizeSubscriptions([legacy, mobile, gym, paused, pending]);
const { groups, totals, incomplete, fixed } = subscriptionGroups(records, '2026-11-30');

assert.equal(records[0].type, 'subscription');
assert.equal(totals.get('BRL'), 1200n);
assert.equal(incomplete, 1);
assert.equal(groups.flatMap(group => group.rows).length, 3);
assert.deepEqual(fixed.map(row => row.id), [gym.id, mobile.id]);
assert.equal(fixed[1].next, null);
assert(sameSubscription(legacy, records[0]));
assert(sameSubscription(mobile, records[1]));
assert(!sameSubscription(legacy, { ...records[0], type: 'fixed-card' }));
assert(!sameSubscription(mobile, { ...records[1], type: 'subscription' }));
assert.throws(() => normalizeSubscriptions([{ ...legacy, type: 'unknown' }]));
console.log('Assinaturas do Grana passaram: tipos, totais e compatibilidade com a Carteira.');

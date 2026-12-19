// Demo shop seeder that works from ANY laptop: it creates a brand-new shop
// through the public API (register, shop profile, staff) and uploads four
// weeks of simulated trading through /api/sync/push, the same endpoint the
// phone app uses. No SSH and no database password needed.
//
// The data is the Shree Sai Kirana simulation from seed_kirana_demo.js (real
// Open Food Facts barcodes, khata customers, suppliers, wastage, discounts).
// By default it runs until 09:30 IST TOMORROW, so if you seed the evening
// before a demo, "today" on demo morning already has bills.
//
// Run from the backend folder (Node 18+):
//   node src/scripts/seed_demo_api.js --phone=9822011111
//   node src/scripts/seed_demo_api.js --phone=9822011111 --until="2026-11-19 09:30"
//   node src/scripts/seed_demo_api.js --dry-run            (print what it would create)
//
// Options:
//   --phone=10 digits   owner login (must not be registered yet). Default: random 98xxxxxxxx
//   --password=...      owner password (default demo1234)
//   --name="..."        shop name (default Shree Sai Kirana Stores)
//   --until="YYYY-MM-DD HH:MM"  IST end of the simulated history (default: tomorrow 09:30)
//   --api=https://...   API base (default production)

const DAY = 24 * 60 * 60 * 1000;
const IST = 5.5 * 60 * 60 * 1000;

const arg = (name, fallback) => {
    const hit = process.argv.find(a => a.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3).replace(/^"|"$/g, '') : fallback;
};

// Default end: tomorrow 09:30 IST. Must be set before the generator loads,
// because it fixes its clock when the module is required.
function tomorrowMorningIst() {
    const istNow = new Date(Date.now() + IST);
    const t = new Date(istNow.getTime() + DAY).toISOString().slice(0, 10);
    return `${t} 09:30`;
}
const until = arg('until', tomorrowMorningIst());
process.env.SEED_UNTIL = until;

const { v4: uuidv4 } = require('uuid');
const { buildData, summary, BUSINESS, STAFF } = require('./seed_kirana_demo');

const API = arg('api', 'https://smartops-app.duckdns.org/api').replace(/\/$/, '');
const PHONE = arg('phone', '98' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0'));
const PASSWORD = arg('password', BUSINESS.password);
const NAME = arg('name', BUSINESS.name);
const DRY = process.argv.includes('--dry-run');

if (!/^[6-9]\d{9}$/.test(PHONE)) {
    console.error(`--phone must be a 10-digit Indian mobile number, got "${PHONE}"`);
    process.exit(1);
}

let token = null;
async function call(method, path, body, { allow = [] } = {}) {
    for (let attempt = 1; ; attempt++) {
        try {
            const res = await fetch(API + path, {
                method,
                headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
                body: body ? JSON.stringify(body) : undefined,
            });
            const json = await res.json().catch(() => ({}));
            if (res.ok || allow.includes(res.status)) return { status: res.status, json };
            // 4xx (other than rate limit) will not fix itself on retry
            if (res.status < 500 && res.status !== 429) throw Object.assign(new Error(`${method} ${path} → ${res.status} ${JSON.stringify(json)}`), { fatal: true });
            throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(json)}`);
        } catch (e) {
            if (e.fatal || attempt >= 4) throw e;
            console.log(`  retry ${attempt} after: ${e.message}`);
            await new Promise(r => setTimeout(r, attempt * 3000));
        }
    }
}

// Every row goes up exactly like a phone would send it. Sync push is an
// idempotent upsert, so a retried chunk can never create duplicates.
function toPushRows(rows) {
    const saleAt = new Map(rows.orders.map(o => [o.id, o.sale_at]));
    return {
        suppliers: rows.suppliers.map(s => ({ id: s.id, name: s.name, phone: s.phone, note: s.note, updated_at: s.updated_at })),
        products: rows.products.map(p => ({
            id: p.id, name: p.name, category: p.category, barcode: p.barcode, brand: p.brand, unit: p.unit,
            reorder_level: p.reorder, schedule_h: false, selling_price: p.sale_price ?? p.price,
            archived_at: p.archived_at ?? null, regular_price: p.regular_price ?? null, sale_until: p.sale_until ?? null,
            updated_at: rows.startAt,
        })),
        customers: rows.customers.map(c => ({
            id: c.id, name: c.name, phone: c.phone, address: c.address, segment: 'new',
            last_purchase_at: c.last, archived_at: c.archived_at ?? null, updated_at: c.last || rows.startAt,
        })),
        stock_batches: rows.batches.map(b => ({
            id: b.id, product_id: b.product.id, quantity: b.qty, batch_no: b.batch_no, expiry_date: b.expiry,
            cost_price: b.product.cost, supplier_id: b.supplierId, updated_at: b.at,
        })),
        sale_orders: rows.orders.map(o => ({
            id: o.id, customer_id: o.customer_id, total_amount: o.total_amount, payment_mode: o.payment_mode,
            sale_at: o.sale_at, voided_at: o.voided_at ?? null, updated_at: o.voided_at || o.sale_at,
        })),
        sale_items: rows.items.map(i => ({
            id: uuidv4(), order_id: i.order_id, product_id: i.product_id, batch_id: i.batch_id,
            quantity: i.quantity, unit_price: i.unit_price, updated_at: saleAt.get(i.order_id),
        })),
        stock_transactions: rows.txns.map(t => ({
            id: uuidv4(), product_id: t.product_id, batch_id: t.batch_id, type: t.type, quantity: t.quantity,
            txn_at: t.txn_at, updated_at: t.txn_at,
        })),
        ledger_entries: rows.ledger.map(l => ({
            id: uuidv4(), customer_id: l.customer_id, order_id: l.order_id, type: l.type, amount: l.amount,
            note: l.note, entry_at: l.entry_at, updated_at: l.entry_at,
        })),
        purchase_orders: rows.pos.map(p => ({
            id: p.id, supplier_id: p.supplier_id, status: p.status, items_json: p.items_json, note: p.note,
            ordered_at: p.ordered_at, updated_at: p.ordered_at,
        })),
    };
}

// Parents before children, so every foreign key already exists when a row
// arrives (the server processes suppliers last inside a single push).
const ORDER = [
    ['suppliers', 500], ['products', 500], ['customers', 500], ['stock_batches', 500],
    ['sale_orders', 800], ['sale_items', 1200], ['stock_transactions', 1500],
    ['ledger_entries', 1000], ['purchase_orders', 500],
];

async function main() {
    const rows = buildData();
    rows.startAt = Math.min(...rows.batches.map(b => b.at));
    console.log(`\n[demo-api] ${NAME}  phone ${PHONE}  history until ${until} IST`);
    console.log(`[demo-api] API ${API}\n`);
    summary(rows);
    const push = toPushRows(rows);
    if (DRY) {
        console.log('\n[demo-api] Dry run: nothing sent.');
        console.log('  Rows:', Object.fromEntries(ORDER.map(([t]) => [t, push[t].length])));
        return;
    }

    const health = await call('GET', '/health');
    if (health.json.status !== 'ok') throw new Error('API health check failed');

    const reg = await call('POST', '/auth/register', { name: NAME, phone: PHONE, password: PASSWORD, type: 'kirana' }, { allow: [409] });
    if (reg.status === 409) {
        console.error(`\n[demo-api] ${PHONE} is already registered. Pick another --phone (nothing was changed).`);
        process.exitCode = 1;
        return;
    }
    token = reg.json.token;
    console.log(`\n[demo-api] Registered shop ${reg.json.business.id}`);

    await call('PUT', '/business/profile', { upi_id: BUSINESS.upi_id, address: BUSINESS.address, gstin: BUSINESS.gstin });
    console.log('[demo-api] Shop profile set (UPI, address, GSTIN)');

    // Staff phone = owner phone with the last digit bumped; skip if taken.
    let staffPhone = null;
    for (let k = 1; k <= 9 && !staffPhone; k++) {
        const candidate = PHONE.slice(0, 9) + ((Number(PHONE[9]) + k) % 10);
        const r = await call('POST', '/staff', { name: STAFF[0].name, phone: candidate, password: STAFF[0].password }, { allow: [409] });
        if (r.status === 201) staffPhone = candidate;
    }
    console.log(staffPhone ? `[demo-api] Staff login added: ${staffPhone}` : '[demo-api] Could not add staff (all numbers taken), skipped');

    for (const [table, size] of ORDER) {
        const list = push[table];
        for (let i = 0; i < list.length; i += size) {
            await call('POST', '/sync/push', { changes: { [table]: { created: list.slice(i, i + size), updated: [], deleted: [] } } });
        }
        console.log(`[demo-api] Uploaded ${table.padEnd(19)} ${list.length}`);
    }

    // Read it back the way the phone will on first login.
    const pull = await call('GET', '/sync/pull?last_pulled_at=0&schema_version=7');
    const got = Object.fromEntries(Object.entries(pull.json.changes).map(([t, v]) => [t, v.created.length]));
    const missing = ORDER.filter(([t]) => got[t] !== push[t].length);
    if (missing.length) {
        console.error('[demo-api] Row counts on the server do not match:', got);
        process.exitCode = 1;
        return;
    }
    const dash = await call('GET', '/analytics/dashboard');

    console.log('\n[demo-api] Done. Every table verified on the server.');
    console.log(`  Owner login:  ${PHONE} / ${PASSWORD}`);
    if (staffPhone) console.log(`  Staff login:  ${staffPhone} / ${STAFF[0].password}`);
    console.log(`  Dashboard today right now: ${dash.json.today.orders} bills, Rs ${Math.round(dash.json.today.revenue)}`);
}

main().catch(e => { console.error('\n[demo-api] Failed:', e.message); process.exitCode = 1; });

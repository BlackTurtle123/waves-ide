import {libs, makeTxBytes} from '@waves/waves-transactions';
import Long from 'long';
import {CONFIG, loadSnapshot, nodeRequest, NODE_URL, operationBlock, Position, validAddress} from '../dao/data';
import {LedgerAccount} from '../utils/ledger.transaction';
import {inspectProtocols, verifyProtocol} from './protocols';

export const PUZZLE_API = 'https://swapapi.puzzleswap.org';
export const PUZZLE_AGGREGATOR = '3PGFHzVGT4NTigwCKP1NcwoXkodVZwvBuuU';
export const PUZZLE_STAKING = '3PFTbywqxtFfukX3HyT881g4iW5K4QL3FAS';
export type Request = (path: string, body?: any) => Promise<any>;
export interface Asset {id: string; name: string; decimals: number; balance: string; nft?: boolean;}
export interface ExitAction {id: string; title: string; detail: string; tx: any;}
export interface AccountReport {
    account: Pick<LedgerAccount, 'address' | 'publicKey'> & {index?: number};
    used: boolean; height: number; available: string; assets: Asset[]; actions: ExitAction[];
    positions: Position[]; issues: string[]; protocols: string[]; indexed: any[];
    script: string | null; scannedAt: number;
}
export interface Quote {
    assetIn: string; assetOut: string; amountIn: string; expectedOut: string; minOut: string;
    priceImpact: number; parameters: string; routes: any[]; fetchedAt: number; slippageBps: number;
}

// Preserve all signed 64-bit chain amounts, including large spam-token supplies.
export function units(value: any): string {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new Error('Unsafe amount returned by the service.');
    const text = String(value);
    if (!/^(0|[1-9][0-9]*)$/.test(text)) throw new Error('Invalid token amount.');
    const n = Long.fromString(text);
    if (n.isNegative() || n.toString() !== text) throw new Error('Token amount is outside the supported range.');
    return text;
}
export function formatUnits(value: string | number, decimals = 8): string {
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 8) throw new Error('Invalid asset decimals.');
    const s = units(value).padStart(decimals + 1, '0');
    if (!decimals) return s;
    const fraction = s.slice(-decimals).replace(/0+$/, '');
    return s.slice(0, -decimals) + (fraction ? '.' + fraction : '');
}
export function minus(a: string, b: string): string {
    const result = Long.fromString(units(a)).subtract(Long.fromString(units(b)));
    if (result.isNegative()) throw new Error('Not enough WAVES. Leave enough for this transaction and later withdrawals.');
    return result.toString();
}
// Node POST endpoints require JSON number tokens even when the in-memory signer
// uses exact decimal strings. Emit only known integer fields without converting
// through Number; string arguments, addresses and route text remain quoted.
export function wireJson(body: any): string {
    const encode = (value: any, parent?: any, key?: string): string => {
        if (key === 'amount' && (parent === body || Array.isArray(body.payment) && body.payment.includes(parent)) || key === 'value' && parent && parent.type === 'integer') {
            return units(value);
        }
        if (Array.isArray(value)) return '[' + value.map(v => encode(v)).join(',') + ']';
        if (value !== null && typeof value === 'object') return '{' + Object.keys(value).filter(k => value[k] !== undefined)
            .map(k => JSON.stringify(k) + ':' + encode(value[k], value, k)).join(',') + '}';
        return JSON.stringify(value);
    };
    return encode(body);
}
export async function json(url: string, signal?: AbortSignal, body?: any): Promise<any> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal) {signal.addEventListener('abort', abort); if (signal.aborted) abort();}
    let timedOut = false;
    const timer = setTimeout(() => {timedOut = true; controller.abort();}, 30000);
    try {
        const response = await fetch(url, {signal: controller.signal, cache: 'no-store', headers: {
            Accept: 'application/json;large-significand-format=string', ...(body === undefined ? {} : {'Content-Type': 'application/json'})
        }, ...(body === undefined ? {} : {method: 'POST', body: wireJson(body)})});
        const data = await response.json();
        if (!response.ok) throw new Error(`Request failed (${response.status}) at ${new URL(url).hostname}: ` + String(data.message || 'service unavailable').split(', log =')[0].slice(0, 300));
        if (data.error) throw new Error(String(data.message || data.error).split(', log =')[0].slice(0, 500));
        return data;
    } catch (e) {
        if (timedOut) throw new Error('Request timed out at ' + new URL(url).hostname + '; coverage is incomplete.');
        throw e;
    } finally {clearTimeout(timer); if (signal) signal.removeEventListener('abort', abort);}

}
export const request = (signal?: AbortSignal): Request => (path, body) => json(NODE_URL + path, signal, body);
const list = (value: any): any[] => {if (!Array.isArray(value)) throw new Error('Unexpected service response.'); return value;};
const invoke = (dApp: string, name: string, args: any[] = []) => ({type: 16, version: 2, dApp, call: {function: name, args}, payment: []});
const str = (value: string) => ({type: 'string', value});

export function pwrActions(positions: Position[], config: any): ExitAction[] {
    const actions: ExitAction[] = [];
    for (const p of positions) {
        if (p.withdrawing > 0 && p.claimable >= p.withdrawing) actions.push({id: 'pwr-claim:' + p.dao,
            title: `Claim ${p.name}`, detail: `${formatUnits(p.withdrawing)} PWR`,
            tx: invoke(config.contract_withdrawal, 'withdraw', [str(p.dao)])});
        if (p.committed > 0 && p.exitHeight !== undefined && !p.exitReason) {
            const mother = p.dao === config.contract_staking;
            const undo = p.status === 'Available to undo commitment';
            actions.push({id: 'pwr-exit:' + p.dao, title: `Unstake ${p.name}`,
                detail: `${formatUnits(p.committed)} PWR${undo ? '' : ' · starts withdrawal cooldown'}`,
                tx: mother ? invoke(config.contract_voting_power, 'exit') : invoke(config.contract_children, undo ? 'undoCommit' : 'exitChild', [str(p.dao)])});
        }
    }
    return actions;
}

export function puzzleUnstakeLimit(data: any, address: string, height: number): string {
    if (data.setup_shutdown === true) return '0';
    const get = (key: string, fallback: number = 0) => Long.fromString(units(data[key] === undefined ? fallback : data[key]));
    let limit = get(address + '_staked');
    const period = get('setup_unstakePeriod', 1000).toNumber();
    if (period <= 0 || !Number.isSafeInteger(period)) throw new Error('Invalid PUZZLE unstake period.');
    const addressCap = data[address + '_unstake_limit'] === undefined ? get('global_addressUnstakeLimit', 70000000000) : get(address + '_unstake_limit');
    for (const [cap, last, used] of [
        [get('global_unstakeLimit', 100000000000), get('global_lastUnstakeHeight'), get('global_unstaked')],
        [addressCap, get(address + '_lastUnstakeHeight'), get(address + '_unstaked')]
    ]) {
        if (cap.isZero() && cap !== addressCap) continue; // Global zero means unlimited.
        const prior = last.isZero() || height >= last.toNumber() + period ? Long.ZERO : used;
        const remaining = cap.subtract(prior);
        if (remaining.isNegative()) return '0';
        if (remaining.lessThan(limit)) limit = remaining;
    }
    return limit.toString();
}

export async function inspectAccount(account: AccountReport['account'], signal?: AbortSignal,
    req: Request = request(signal), historyPages = 20): Promise<AccountReport> {
    if (!validAddress(account.address)) throw new Error('Enter a Waves mainnet address.');
    if (account.publicKey && libs.crypto.address({publicKey: account.publicKey}, 87) !== account.address) throw new Error('Public key does not match the account.');
    const report: AccountReport = {account: {...account}, used: false, height: 0, available: '0', assets: [],
        actions: [], positions: [], issues: [], protocols: [], indexed: [], script: null, scannedAt: Date.now()};
    const [block, balance, assets, script] = await Promise.all([
        req('/blocks/headers/last'), req('/addresses/balance/details/' + account.address),
        req('/assets/balance/' + account.address), req('/addresses/scriptInfo/' + account.address)
    ]);
    if (!validAddress(block.generator)) throw new Error('Node is not on Waves mainnet.');
    report.height = Number(block.height); report.available = units(balance.available); report.script = script.script || null;
    report.assets.push({id: 'WAVES', name: 'WAVES', decimals: 8, balance: units(balance.regular)});
    for (const b of list(assets.balances)) {
        if (units(b.balance) === '0') continue;
        const details = b.issueTransaction || await req('/assets/details/' + b.assetId);
        report.assets.push({id: b.assetId, name: details.name || b.assetId, decimals: details.decimals, balance: units(b.balance)});
    }
    const attempt = async (label: string, work: () => Promise<void>) => {
        try {await work();} catch (error) {if (signal && signal.aborted) throw error; report.issues.push(label + ': ' + error.message);}
    };
    await attempt('NFT inventory', async () => {
        let after = ''; const seen = new Set<string>();
        for (let page = 0; page < 100; page++) {
            const nfts = list(await req(`/assets/nft/${account.address}/limit/100${after ? '?after=' + after : ''}`));
            for (const n of nfts) if (!seen.has(n.assetId)) {
                seen.add(n.assetId);
                if (!report.assets.some(a => a.id === n.assetId)) report.assets.push({id: n.assetId, name: n.name, decimals: 0, balance: '1', nft: true});
                else report.assets.find(a => a.id === n.assetId)!.nft = true;
            }
            if (nfts.length < 100) return;
            const next = nfts[nfts.length - 1].assetId;
            if (next === after) throw new Error('Pagination did not advance.');
            after = next;
        }
        throw new Error('More than 10,000 NFTs; inventory is incomplete.');
    });
    await attempt('Active leases', async () => {
        const leases = list(await req('/leasing/active/' + account.address));
        for (const l of leases) {
            // Leases created by a contract must be cancelled through that contract.
            if (l.sender !== account.address || l.originTransactionId && l.originTransactionId !== (l.id || l.leaseId)) {
                report.issues.push('Contract-created lease needs its protocol withdrawal: ' + (l.id || l.leaseId)); continue;
            }
            report.actions.push({id: 'lease:' + (l.id || l.leaseId), title: 'Cancel WAVES lease', detail: formatUnits(units(l.amount)) + ' WAVES',
                tx: {type: 9, version: 3, leaseId: l.id || l.leaseId}});
        }
    });
    await attempt('Transaction history', async () => {
        let after = ''; const seen = new Set<string>();
        for (let page = 0; page < historyPages; page++) {
            const raw = await req(`/transactions/address/${account.address}/limit/100${after ? '?after=' + after : ''}`);
            const txs = list(Array.isArray(raw[0]) ? raw[0] : raw);
            if (txs.length) report.used = true;
            for (const tx of txs) {
                if (tx.sender === account.address && !report.account.publicKey) report.account.publicKey = tx.senderPublicKey;
                if (tx.sender === account.address && tx.dApp && !seen.has(tx.dApp)) {seen.add(tx.dApp); report.protocols.push(tx.dApp);}
            }
            if (txs.length < 100) return;
            const next = txs[txs.length - 1].id;
            if (!next || next === after) throw new Error('Pagination did not advance.');
            after = next;
        }
        throw new Error(`Only the most recent ${historyPages * 100} transactions were scanned. Older protocols may remain.`);
    });
    await attempt('Wscan portfolio', async () => {
        const index = await json('https://wscan.io/api.php?endpoint=transactions&address=' + account.address, signal);
        if (index.address !== account.address) throw new Error('Indexer returned another account.');
        report.indexed = list(index.claimable || []);
        for (const b of list(index.balances || [])) if (b.leased > 0 && b.assetId !== 'WAVES') {
            report.issues.push(`Wscan reports ${b.leased} ${b.assetName || b.assetId} inside protocols; reconcile against the positions below.`);
        }
    });
    await attempt('PWR DAO positions', async () => {
        const daoReq = nodeRequest(signal);
        const [snapshot, entries] = await Promise.all([loadSnapshot(account.address, daoReq), daoReq('/addresses/data/' + CONFIG)]);
        const config: any = {}; entries.forEach((e: any) => config[e.key] = e.value);
        report.positions = snapshot.positions.filter((p: Position) => p.committed + p.withdrawing + p.pendingCommit > 0);
        report.actions.push(...pwrActions(report.positions, config));
        const advice = await daoReq('/utils/script/evaluate/' + config.contract_voting_rewards, {expr: `adviseUser("${account.address}")`});
        const match = advice.result && advice.result.type === 'String' && /(?:^|, )claimable: (\d+)(?:,|$)/.exec(advice.result.value);
        if (!match) throw new Error('Unrecognized Mother DAO reward response.');
        if (units(match[1]) !== '0') {
            const reason = operationBlock(config, 'voting_power_claim', account.address) || operationBlock(config, 'voting_rewards_claim', account.address);
            if (reason) report.issues.push(reason);
            else report.actions.unshift({id: 'pwr-rewards', title: 'Claim Mother DAO rewards before exiting',
                detail: `${formatUnits(match[1])} PWR · rewards are added to the stake; refresh, then exit`, tx: invoke(config.contract_voting_power, 'claim')});
        }
    });
    await attempt('Puzzle staking', async () => {
        const pattern = `^(${account.address}_(staked|unstake_limit|lastUnstakeHeight|unstaked)|setup_(shutdown|unstakePeriod)|global_(unstakeLimit|addressUnstakeLimit|lastUnstakeHeight|unstaked))$`;
        const entries = list(await req(`/addresses/data/${PUZZLE_STAKING}?matches=${encodeURIComponent(pattern)}`));
        const stake = entries.find(e => e.key === account.address + '_staked');
        if (stake && units(stake.value) !== '0') {
            await verifyProtocol(PUZZLE_STAKING, req);
            const data: any = {}; entries.forEach(e => data[e.key] = e.value);
            const available = puzzleUnstakeLimit(data, account.address, report.height);
            if (available !== units(stake.value)) report.issues.push(`PUZZLE staking: ${formatUnits(stake.value)} staked, ${formatUnits(available)} available under current withdrawal caps. Refresh after the limit resets.`);
            if (available !== '0') report.actions.push({id: 'puzzle-unstake', title: 'Unstake PUZZLE and claim rewards', detail: formatUnits(available) + ' PUZZLE',
                tx: invoke(PUZZLE_STAKING, 'unStake', [{type: 'integer', value: available}])});
        }
    });
    const other = await inspectProtocols(account.address, report.height, req);
    report.actions.push(...other.actions); report.issues.push(...other.notes);
    report.used = report.used || other.detected || report.assets.some(a => a.balance !== '0') || report.actions.length > 0 || report.positions.length > 0 || report.indexed.length > 0 || !!report.script;
    if (report.script && report.script !== 'base64:BgICCAIAAACM2Hc5') report.issues.push('Custom account script: use the IDE signer after reviewing its authorization rules.');
    return report;
}

export function validateRange(start: number, end: number): void {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > 0x7fffffff - 9 || end - start > 9999) {
        throw new Error('Choose a range of at most 10,000 account indices, starting at zero or above.');
    }
}
export async function scanRange(start: number, end: number,
    derive: (start: number) => Promise<LedgerAccount[]>, inspect: (a: LedgerAccount) => Promise<AccountReport>,
    onResult: (r: AccountReport) => void, cancelled: () => boolean): Promise<void> {
    validateRange(start, end);
    // Never stop at an empty gap. Only the explicitly selected range is covered.
    for (let page = start; page <= end; page += 10) {
        if (cancelled()) throw new Error('Scan stopped. Completed accounts remain visible.');
        const accounts = await derive(page);
        for (let index = page; index <= Math.min(page + 9, end); index++) {
            const matches = accounts.filter(a => a.index === index);
            if (matches.length !== 1) throw new Error('Ledger did not return exactly one account for index ' + index + '; the scan is incomplete.');
            const a = matches[0];
            if (cancelled()) throw new Error('Scan stopped. Completed accounts remain visible.');
            onResult(await inspect(a));
        }
    }
}

export async function prepare(account: AccountReport['account'], template: any, req: Request = request()): Promise<any> {
    if (!account.publicKey || libs.crypto.address({publicKey: account.publicKey}, 87) !== account.address) throw new Error('A verified public key is needed to prepare this transaction.');
    if (template.dApp) await verifyProtocol(template.dApp, req);
    const time = await req('/utils/time');
    const tx = {...template, chainId: 87, senderPublicKey: account.publicKey, timestamp: Number(time.NTP), fee: 500000, feeAssetId: null, proofs: []};
    const fee = await req('/transactions/calculateFee', tx);
    if (fee.feeAssetId) throw new Error('Expected a fee paid in WAVES.');
    tx.fee = Number(units(fee.feeAmount));
    if (!Number.isSafeInteger(tx.fee) || tx.fee <= 0) throw new Error('Invalid network fee.');
    const balance = await req('/addresses/balance/details/' + account.address);
    minus(units(balance.available), String(tx.fee));
    makeTxBytes(tx);
    return tx;
}

export async function prepareTransfer(report: AccountReport, asset: Asset, recipient: string, reserve: string,
    req: Request = request()): Promise<any> {
    if (!validAddress(recipient) || recipient === report.account.address) throw new Error('Choose a different, valid mainnet destination address.');
    let amount: string;
    if (asset.id === 'WAVES') amount = units((await req('/addresses/balance/details/' + report.account.address)).available);
    else amount = units((await req(`/assets/balance/${report.account.address}/${asset.id}`)).balance);
    if (amount === '0') throw new Error('This balance is already empty.');
    const tx = await prepare(report.account, {type: 4, version: 3, recipient, assetId: asset.id === 'WAVES' ? null : asset.id, amount, attachment: ''}, req);
    if (asset.id === 'WAVES') tx.amount = minus(minus(amount, String(tx.fee)), units(reserve));
    else minus(units((await req('/addresses/balance/details/' + report.account.address)).available), String(tx.fee));
    if (tx.amount === '0') throw new Error('Nothing remains after the fee and reserve.');
    makeTxBytes(tx); return tx;
}

export async function getQuote(assetIn: string, assetOut: string, amountIn: string, slippageBps: number, signal?: AbortSignal): Promise<Quote> {
    if (assetIn === assetOut) throw new Error('Choose a different output asset.');
    if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 500) throw new Error('Slippage must be between 0% and 5%.');
    units(amountIn); if (amountIn === '0') throw new Error('Nothing to sell.');
    const q = await json(`${PUZZLE_API}/aggregator/calc?token0=${encodeURIComponent(assetIn)}&token1=${encodeURIComponent(assetOut)}&amountIn=${amountIn}`, signal);
    const expectedOut = units(q.cleanOut);
    if (expectedOut === '0' || typeof q.parameters !== 'string' || !q.parameters || !Array.isArray(q.routes) || !q.routes.length) throw new Error('No executable Puzzle route for this amount.');
    validateQuoteRoutes(q, assetIn, assetOut, amountIn);
    if (!Number.isFinite(q.priceImpact) || q.priceImpact < 0) throw new Error('Puzzle did not provide a valid price impact.');
    // Divide first; multiplication of a signed-64-bit token amount can overflow.
    const n = Long.fromString(expectedOut), scale = 10000 - slippageBps;
    const minOut = n.divide(10000).multiply(scale).add(n.modulo(10000).multiply(scale).divide(10000)).toString();
    return {assetIn, assetOut, amountIn, expectedOut, minOut, priceImpact: q.priceImpact,
        parameters: q.parameters, routes: q.routes, fetchedAt: Date.now(), slippageBps};
}
export function validateQuoteRoutes(q: any, assetIn: string, assetOut: string, amountIn: string): void {
    let total = Long.ZERO;
    if (!Array.isArray(q.routes) || q.routes.length < 1 || q.routes.length > 4 || typeof q.parameters !== 'string') throw new Error('Invalid Puzzle routes.');
    const encodedRoutes = q.parameters.split('|');
    if (encodedRoutes.length !== q.routes.length) throw new Error('Puzzle parameters do not match the displayed routes.');
    q.routes.forEach((route: any, index: number) => {
        const input = units(route.in), encoded = encodedRoutes[index].split('/');
        if (input === '0' || !Array.isArray(route.exchanges) || !route.exchanges.length || route.exchanges.length > 3) throw new Error('Invalid Puzzle route.');
        if (encoded.length !== 2 || encoded[0] !== input) throw new Error('Puzzle parameters do not match the route amount.');
        const swaps = encoded[1].split(';');
        if (swaps.length !== route.exchanges.length) throw new Error('Puzzle route hop count changed.');
        total = total.add(Long.fromString(input));
        if (total.isNegative()) throw new Error('Route amount overflow.');
        let previous = assetIn;
        route.exchanges.forEach((e: any, hop: number) => {
            if (e.from !== previous || typeof e.to !== 'string' || !e.to || typeof e.pool !== 'string' || typeof e.type !== 'string') throw new Error('Puzzle route does not match the requested assets.');
            if ([e.pool, e.type, e.from, e.to].some(v => /[,;|/]/.test(v))) throw new Error('Unsupported Puzzle route parameters.');
            const fields = swaps[hop].split(',');
            // Pepe's wire pool includes a deposit/withdraw/swap tag omitted from
            // the display route. Only tags implemented by the pinned aggregator
            // are accepted; pool, assets and amount must still match exactly.
            const poolMatches = fields[0] === e.pool || e.type === 'pepe' && ['d', 'w', 's'].some(tag => fields[0] === e.pool + '-' + tag);
            if (fields.length !== 4 || !poolMatches || fields[1] !== e.type || fields[2] !== e.from || fields[3] !== e.to) throw new Error('Puzzle parameters do not match the displayed route.');
            previous = e.to;
        });
        if (previous !== assetOut) throw new Error('Puzzle route returns a different asset.');
    });
    if (total.toString() !== units(amountIn)) throw new Error('Puzzle routes do not spend the requested amount.');

}
export function quoteTemplate(q: Quote, now = Date.now()): any {
    if (now - q.fetchedAt > 60000 || now < q.fetchedAt) throw new Error('Quote expired. Get a new Puzzle quote.');
    if (units(q.minOut) === '0') throw new Error('Minimum received must be positive.');
    return {...invoke(PUZZLE_AGGREGATOR, 'swap', [str(q.parameters), {type: 'integer', value: q.minOut}]),
        payment: [{assetId: q.assetIn === 'WAVES' ? null : q.assetIn, amount: units(q.amountIn)}]};
}

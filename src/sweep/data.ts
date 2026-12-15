import {libs, makeTxBytes} from '@waves/waves-transactions';
import Long from 'long';
import {CONFIG, loadSnapshot, NODE_URL, operationBlock, Position, validAddress} from '../dao/data';
import {LedgerAccount} from '../utils/ledger.transaction';
import {inspectProtocols, PROTOCOLS, verifyProtocol} from './protocols';
import {LockedBalance} from './reconcile';
import {AmmPosition, inspectAmm, ScriptCheck, verifyAmmScripts} from './amm';

export const PUZZLE_API = 'https://swapapi.puzzleswap.org';
export class NoPuzzleRoute extends Error {
    constructor(message: string) {super(message); Object.setPrototypeOf(this, NoPuzzleRoute.prototype);}
}
export const PUZZLE_AGGREGATOR = '3PGFHzVGT4NTigwCKP1NcwoXkodVZwvBuuU';
export const PUZZLE_LIMIT_ORDERS = '3PFB6LJyShsCKEA1AU1U1WLbDazqyj6ZL9b';
export const PUZZLE_STAKING = '3PFTbywqxtFfukX3HyT881g4iW5K4QL3FAS';
export type Request = (path: string, body?: any) => Promise<any>;
export interface Asset {id: string; name: string; decimals: number; balance: string; nft?: boolean; issuer?: string;}
export interface ExitAction {id: string; title: string; detail: string; tx: any; checks?: ScriptCheck[];}
export interface AccountReport {
    account: Pick<LedgerAccount, 'address' | 'publicKey'> & {index?: number};
    used: boolean; height: number; available: string; assets: Asset[]; actions: ExitAction[];
    positions: Position[]; ammPositions: AmmPosition[]; issues: string[]; protocols: string[]; indexed: any[];
    locked: LockedBalance[]; indexedBalances: any[]; indexCheckedAt?: number;
    script: string | null; scannedAt: number; balancesAt?: number; scanStatus?: string;
}
export interface Quote {
    assetIn: string; assetOut: string; amountIn: string; expectedOut: string; minOut: string;
    roundingDust?: string; priceImpact: number; parameters: string; routes: any[]; fetchedAt: number; slippageBps: number;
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
class FetchFailure extends Error {
    constructor(message: string, public retryable: boolean) {super(message); Object.setPrototypeOf(this, FetchFailure.prototype);}
}
function checkAbort(signal?: AbortSignal): void {
    if (signal && signal.aborted) {const e = new Error('Scan stopped.'); e.name = 'AbortError'; throw e;}
}
function pause(ms: number, signal?: AbortSignal): Promise<void> {
    checkAbort(signal);
    return new Promise((resolve, reject) => {
        const done = () => {if (signal) signal.removeEventListener('abort', abort); resolve();};
        const timer = setTimeout(done, ms);
        const abort = () => {clearTimeout(timer); if (signal) signal.removeEventListener('abort', abort);
            const e = new Error('Scan stopped.'); e.name = 'AbortError'; reject(e);};
        if (signal) signal.addEventListener('abort', abort);
    });
}
// Share one bounded queue across scans, balance refreshes and protocol readers.
let nodeActive = 0, nodeNextStart = 0;
async function nodeSlot<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    while (true) {
        checkAbort(signal);
        if (nodeActive < 4 && Date.now() >= nodeNextStart) break;
        await pause(100, signal);
    }
    nodeActive++; nodeNextStart = Date.now() + 100;
    try {return await work();} finally {nodeActive--;}
}
export async function json(url: string, signal?: AbortSignal, body?: any): Promise<any> {
    checkAbort(signal);
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal) {signal.addEventListener('abort', abort); if (signal.aborted) abort();}
    let timedOut = false;
    const timer = setTimeout(() => {timedOut = true; controller.abort();}, 30000);
    try {
        const response = await fetch(url, {signal: controller.signal, cache: 'no-store', headers: {
            Accept: 'application/json;large-significand-format=string', ...(body === undefined ? {} : {'Content-Type': 'application/json'})
        }, ...(body === undefined ? {} : {method: 'POST', body: wireJson(body)})});
        // Gateways may return HTML instead of JSON. Preserve the HTTP status
        // so a temporary 429/502/503 is still eligible for read-only retry.
        if (!response.ok) throw new FetchFailure(`Request failed (${response.status}) at ${new URL(url).hostname}`,
            [408, 429, 500, 502, 503, 504].includes(response.status));
        const data = await response.json();
        if (url.startsWith(PUZZLE_API + '/aggregator/calc?') && data.error && /^Routes not found(?:,|$)/.test(data.error)
            && Array.isArray(data.routes) && !data.routes.length && String(data.cleanOut) === '0') throw new NoPuzzleRoute('No executable Puzzle route for this amount.');
        if (data.error) throw new Error(String(data.message || data.error).split(', log =')[0].slice(0, 500));
        return data;
    } catch (e) {
        checkAbort(signal);
        if (timedOut) throw new FetchFailure('Request timed out at ' + new URL(url).hostname, true);
        throw e;
    } finally {clearTimeout(timer); if (signal) signal.removeEventListener('abort', abort);}

}
// Official mainnet pool supports browser CORS. WX is a secondary read source.
const READ_NODES = ['https://nodes.wavesnodes.com', NODE_URL];
export const request = (signal?: AbortSignal): Request => {
    let preferred = 0;
    return async (path, body) => {
        if (!path.startsWith('/') || path.startsWith('//')) throw new Error('Invalid node request path.');
        // Broadcasting is never retried: an interrupted response may already
        // represent an accepted transaction. Only explicit read POSTs qualify.
        const safe = body === undefined || /^\/utils\/script\/evaluate\/[^/?]+$/.test(path) || path === '/transactions/calculateFee';
        const first = preferred, attempts = safe ? 3 : 1;
        for (let attempt = 0; attempt < attempts; attempt++) {
            const node = safe ? (first + attempt) % READ_NODES.length : 0;
            try {
                const result = await nodeSlot(() => json(READ_NODES[node] + path, signal, body), signal);
                if (safe) preferred = node;
                return result;
            } catch (e) {
                checkAbort(signal);
                const transient = e instanceof FetchFailure ? e.retryable : e instanceof TypeError || e instanceof SyntaxError;
                if (!safe || !transient || attempt === attempts - 1) {
                    throw new Error(`${e.message} · ${path.split('?')[0]}${safe && transient ? ' (after 3 attempts)' : ''}`);
                }
                await pause(400 * (attempt + 1), signal);
            }
        }
    };
};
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

// This path deliberately excludes history and protocol APIs. A slow indexer
// must never prevent newly received fungible assets from reaching the UI.
export async function refreshTokenBalances(report: AccountReport, req: Request = request()): Promise<AccountReport> {
    const address = report.account.address;
    const [block, balance, assets] = await Promise.all([
        req('/blocks/headers/last'), req('/addresses/balance/details/' + address), req('/assets/balance/' + address)
    ]);
    if (!validAddress(block.generator)) throw new Error('Node is not on Waves mainnet.');
    const updated: Asset[] = [{id: 'WAVES', name: 'WAVES', decimals: 8, balance: units(balance.regular)}];
    const issues = report.issues.filter(i => !i.startsWith('Token metadata:'));
    const balances = list(assets.balances); let cursor = 0;
    const worker = async () => {
        while (cursor < balances.length) {
            const b = balances[cursor++];
            if (units(b.balance) === '0') continue;
            try {
                const details = b.issueTransaction || await req('/assets/details/' + b.assetId);
                if (!Number.isInteger(details.decimals) || details.decimals < 0 || details.decimals > 8) throw new Error('Invalid decimals');
                updated.push({id: b.assetId, name: details.name || b.assetId, decimals: details.decimals, balance: units(b.balance), issuer: details.issuer || details.sender});
            } catch (e) {if (e.name === 'AbortError') throw e; issues.push('Token metadata: ' + b.assetId + ' could not be displayed: ' + e.message);}
        }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    // The node's fungible balance endpoint omits NFTs. Retain their last full
    // scan inventory until the separate NFT scan completes.
    report.assets.filter(a => a.nft && !updated.some(b => b.id === a.id)).forEach(a => updated.push(a));
    return {...report, assets: updated, available: units(balance.available), height: Number(block.height), issues,
        used: report.used || updated.some(a => a.balance !== '0'), balancesAt: Date.now()};
}

async function inspectLeases(report: AccountReport, req: Request): Promise<void> {
    const account = report.account;
    const leases = list(await req('/leasing/active/' + account.address));
    const leased = leases.filter(l => l.sender === account.address).reduce((sum, l) => sum.add(Long.fromString(units(l.amount))), Long.ZERO).toString();
    if (leased !== '0') report.locked.push({assetId: 'WAVES', name: 'WAVES leases', amount: leased, decimals: 8, protocol: 'native leasing'});
    for (const l of leases) {
        // Leases created by a contract must be cancelled through that contract.
        if (l.sender !== account.address || l.originTransactionId && l.originTransactionId !== (l.id || l.leaseId)) {
            report.issues.push('Contract-created lease needs its protocol withdrawal: ' + (l.id || l.leaseId)); continue;
        }
        report.actions.push({id: 'lease:' + (l.id || l.leaseId), title: 'Cancel WAVES lease', detail: formatUnits(units(l.amount)) + ' WAVES',
            tx: {type: 9, version: 3, leaseId: l.id || l.leaseId}});
    }
}

async function inspectPwr(report: AccountReport, req: Request): Promise<void> {
    const account = report.account;
    const daoReq = req;
    const [snapshot, entries] = await Promise.all([loadSnapshot(account.address, daoReq), daoReq('/addresses/data/' + CONFIG)]);
    const config: any = {}; entries.forEach((e: any) => config[e.key] = e.value);
    report.positions = snapshot.positions.filter((p: Position) => p.committed + p.withdrawing + p.pendingCommit > 0);
    report.actions.push(...pwrActions(report.positions, config));
    const pwrLocked = report.positions.reduce((sum, p) => sum.add(Long.fromString(units(p.committed))).add(Long.fromString(units(p.withdrawing))).add(Long.fromString(units(p.pendingCommit))), Long.ZERO).toString();
    if (pwrLocked !== '0') report.locked.push({assetId: '2thsACuHmzDMuNezPM32wg9a3BwUzBWDeSKakgz3cw21', name: 'PWR including withdrawal cooldowns', amount: pwrLocked, decimals: 8, protocol: config.contract_staking});
    const advice = await daoReq('/utils/script/evaluate/' + config.contract_voting_rewards, {expr: `adviseUser("${account.address}")`});
    const match = advice.result && advice.result.type === 'String' && /(?:^|, )claimable: (\d+)(?:,|$)/.exec(advice.result.value);
    if (!match) throw new Error('Unrecognized Mother DAO reward response.');
    if (units(match[1]) !== '0') {
        const reason = operationBlock(config, 'voting_power_claim', account.address) || operationBlock(config, 'voting_rewards_claim', account.address);
        if (reason) report.issues.push(reason);
        else report.actions.unshift({id: 'pwr-rewards', title: 'Claim Mother DAO rewards before exiting',
            detail: `${formatUnits(match[1])} PWR · rewards are added to the stake; refresh, then exit`, tx: invoke(config.contract_voting_power, 'claim')});
    }
}

async function inspectPuzzle(report: AccountReport, req: Request): Promise<void> {
    const account = report.account;
    const pattern = `^(${account.address}_(staked|unstake_limit|lastUnstakeHeight|unstaked)|setup_(shutdown|unstakePeriod)|global_(unstakeLimit|addressUnstakeLimit|lastUnstakeHeight|unstaked))$`;
    const entries = list(await req(`/addresses/data/${PUZZLE_STAKING}?matches=${encodeURIComponent(pattern)}`));
    const stake = entries.find(e => e.key === account.address + '_staked');
    if (stake && units(stake.value) !== '0') {
        await verifyProtocol(PUZZLE_STAKING, req);
        report.locked.push({assetId: 'HEB8Qaw9xrWpWs8tHsiATYGBWDBtP2S7kcPALrMu43AS', name: 'PUZZLE', amount: units(stake.value), decimals: 8, protocol: PUZZLE_STAKING});
        const data: any = {}; entries.forEach(e => data[e.key] = e.value);
        const available = puzzleUnstakeLimit(data, account.address, report.height);
        if (available !== units(stake.value)) report.issues.push(`PUZZLE staking: ${formatUnits(stake.value)} staked, ${formatUnits(available)} available under current withdrawal caps. Refresh after the limit resets.`);
        if (available !== '0') report.actions.push({id: 'puzzle-unstake', title: 'Unstake PUZZLE and claim rewards', detail: formatUnits(available) + ' PUZZLE',
            tx: invoke(PUZZLE_STAKING, 'unStake', [{type: 'integer', value: available}])});
    }
}

export async function inspectAccount(account: AccountReport['account'], signal?: AbortSignal,
    req: Request = request(signal), historyPages = 20, onProgress?: (report: AccountReport) => void): Promise<AccountReport> {
    if (!validAddress(account.address)) throw new Error('Enter a Waves mainnet address.');
    if (account.publicKey && libs.crypto.address({publicKey: account.publicKey}, 87) !== account.address) throw new Error('Public key does not match the account.');
    const report: AccountReport = {account: {...account}, used: false, height: 0, available: '0', assets: [],
        actions: [], positions: [], ammPositions: [], issues: [], protocols: [], indexed: [], locked: [], indexedBalances: [], script: null, scannedAt: Date.now()};
    Object.assign(report, await refreshTokenBalances(report, req));
    const emit = () => {if (onProgress) onProgress({...report, account: {...report.account}, assets: report.assets.slice(),
        actions: report.actions.slice(), positions: report.positions.slice(), ammPositions: report.ammPositions.slice(),
        locked: report.locked.slice(), issues: report.issues.slice(), protocols: report.protocols.slice(), indexed: report.indexed.slice()});};
    const attempt = async (label: string, work: () => Promise<void>) => {
        report.scanStatus = 'Scanning ' + label + '…'; emit();
        try {await work();} catch (error) {if (signal && signal.aborted) throw error; report.issues.push(label + ': ' + error.message);}
        emit();
    };
    await attempt('Account script', async () => {report.script = (await req('/addresses/scriptInfo/' + account.address)).script || null;});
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
    await attempt('Active leases', () => inspectLeases(report, req));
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
        report.indexed = list(index.claimable || []); report.indexedBalances = list(index.balances || []); report.indexCheckedAt = Date.now();
        // Indexer-only assets get an exact node lookup before entering the
        // transferable asset list. Synthetic balances remain discovery records.
        for (const b of report.indexedBalances) {
            if (Number(b.wassetId) < 0 || b.assetId === 'WAVES' || report.assets.some(a => a.id === b.assetId) || !(Number(b.amount) > Number(b.leased || 0))) continue;
            try {
                if (libs.crypto.base58Decode(b.assetId).length !== 32) continue;
                const balance = units((await req(`/assets/balance/${account.address}/${b.assetId}`)).balance);
                if (balance === '0') continue;
                const details = await req('/assets/details/' + b.assetId);
                if (!Number.isInteger(details.decimals) || details.decimals < 0 || details.decimals > 8) throw new Error('Invalid decimals');
                report.assets.push({id: b.assetId, name: details.name, decimals: details.decimals, balance, issuer: details.issuer, nft: details.quantity === 1 && details.decimals === 0 && details.reissuable === false});
            } catch (e) {if (signal && signal.aborted) throw e; report.issues.push('Indexed asset lookup unavailable: ' + b.assetId);}
        }
    });
    await attempt('PWR DAO positions', () => inspectPwr(report, req));
    await attempt('Puzzle staking', () => inspectPuzzle(report, req));
    await attempt('AMM pools', async () => {
        const candidates = [...report.protocols, ...report.indexed.map(p => p.dapp), ...report.assets.map(a => a.issuer)].filter((a): a is string => !!a && validAddress(a));
        const amm = await inspectAmm(account.address, report.assets, req, signal, undefined, candidates.map(address => ({address, name: 'Discovered AMM ' + address})));
        report.ammPositions = amm.positions;
        amm.positions.filter(p => p.staked !== '0').forEach(p => report.locked.push({assetId: p.lp, name: p.name + ' LP', amount: p.staked, decimals: p.decimals, protocol: p.address})); report.actions.push(...amm.actions); report.issues.push(...amm.notes);
    });
    await attempt('Other staking protocols', async () => {
        const other = await inspectProtocols(account.address, report.height, req);
        report.actions.push(...other.actions); report.issues.push(...other.notes); report.locked.push(...other.locked); report.used = report.used || other.detected;
    });
    report.used = report.used || report.assets.some(a => a.balance !== '0') || report.actions.length > 0 || report.positions.length > 0 || report.ammPositions.length > 0 || report.indexed.length > 0 || !!report.script;
    if (report.script && report.script !== 'base64:BgICCAIAAACM2Hc5') report.issues.push('Custom account script: use the IDE signer after reviewing its authorization rules.');
    report.scanStatus = undefined; emit();
    return report;
}

// Refresh a known pool after unstaking so newly received LP can be redeemed
// without a full account scan or an obsolete unstake action remaining available.
export async function refreshAmmPosition(report: AccountReport, pool: {address: string; name: string}, signal?: AbortSignal,
    req: Request = request(signal)): Promise<AccountReport> {
    checkAbort(signal);
    const fresh = await refreshTokenBalances(report, req);
    const amm = await inspectAmm(report.account.address, fresh.assets, req, signal, [pool]);
    checkAbort(signal);
    return {...fresh, actions: [...fresh.actions.filter(a => !a.id.startsWith('amm:' + pool.address + ':')), ...amm.actions],
        ammPositions: [...fresh.ammPositions.filter(p => p.address !== pool.address), ...amm.positions],
        locked: [...fresh.locked.filter(p => p.protocol !== pool.address), ...amm.positions.filter(p => p.staked !== '0').map(p =>
            ({assetId: p.lp, name: p.name + ' LP', amount: p.staked, decimals: p.decimals, protocol: p.address}))],
        issues: [...fresh.issues, ...amm.notes]};
}

// Recheck only the action's live protocol state; discovery history is unrelated
// to preparing an already discovered withdrawal.
export async function refreshExitAction(report: AccountReport, action: ExitAction, signal?: AbortSignal,
    req: Request = request(signal)): Promise<{report: AccountReport; action: ExitAction}> {
    checkAbort(signal);
    let fresh = await refreshTokenBalances(report, req);
    const fragment: AccountReport = {...fresh, actions: [], positions: [], ammPositions: [], issues: [], locked: []};
    let belongs: (a: ExitAction) => boolean;
    let lockedBelongs: (p: LockedBalance) => boolean;
    if (action.id.startsWith('amm:')) {
        const pool = report.ammPositions.find(p => action.id.startsWith('amm:' + p.address + ':'));
        if (!pool) throw new Error('Pool position is missing. Refresh account.');
        const amm = await inspectAmm(report.account.address, fresh.assets, req, signal, [{address: pool.address, name: pool.name}]);
        fragment.actions = amm.actions; fragment.ammPositions = amm.positions; fragment.issues = amm.notes;
        belongs = a => a.id.startsWith('amm:' + pool.address + ':');
        lockedBelongs = p => p.protocol === pool.address;
        fragment.locked = amm.positions.filter(p => p.staked !== '0').map(p => ({assetId: p.lp, name: p.name + ' LP', amount: p.staked, decimals: p.decimals, protocol: p.address}));
        fresh.ammPositions = [...fresh.ammPositions.filter(p => p.address !== pool.address), ...amm.positions];
    } else if (action.id.startsWith('pwr-')) {
        await inspectPwr(fragment, req); fresh.positions = fragment.positions;
        belongs = a => a.id.startsWith('pwr-');
        lockedBelongs = p => p.assetId === '2thsACuHmzDMuNezPM32wg9a3BwUzBWDeSKakgz3cw21';
    } else if (action.id === 'puzzle-unstake') {
        await inspectPuzzle(fragment, req); belongs = a => a.id === 'puzzle-unstake';
        lockedBelongs = p => p.protocol === PUZZLE_STAKING;
    } else if (action.id.startsWith('lease:')) {
        await inspectLeases(fragment, req); belongs = a => a.id.startsWith('lease:');
        lockedBelongs = p => p.protocol === 'native leasing';
    } else {
        const protocol = PROTOCOLS.find(p => action.id.startsWith(p.id + ':'));
        if (!protocol) throw new Error('Unknown withdrawal protocol. Refresh account.');
        const other = await inspectProtocols(report.account.address, fresh.height, req, protocol.id);
        fragment.actions = other.actions; fragment.issues = other.notes; fragment.locked = other.locked;
        belongs = a => a.id.startsWith(protocol.id + ':');
        lockedBelongs = p => p.protocol === protocol.address;
    }
    checkAbort(signal);
    fresh = {...fresh, actions: [...fresh.actions.filter(a => !belongs(a)), ...fragment.actions],
        locked: [...fresh.locked.filter(p => !lockedBelongs(p)), ...fragment.locked], issues: [...fresh.issues, ...fragment.issues]};
    const current = fragment.actions.find(a => a.id === action.id);
    if (!current) throw new Error('This action is no longer available. ' + fragment.issues.join(' ') + ' Refresh account to update the inventory.');
    return {report: fresh, action: current};
}

export function validateRange(start: number, end: number): void {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > 0x7fffffff - 9 || end - start > 9999) {
        throw new Error('Choose a range of at most 10,000 account indices, starting at zero or above.');
    }
}
export async function scanRange(start: number, end: number,
    derive: (start: number) => Promise<LedgerAccount[]>, inspect: (a: LedgerAccount) => Promise<AccountReport>,
    onResult: (r: AccountReport) => void, cancelled: () => boolean,
    onError?: (account: LedgerAccount, error: Error) => void): Promise<void> {
    validateRange(start, end);
    const accounts: LedgerAccount[] = [];
    // Read all selected public addresses while Ledger is awake. Network scans
    // can take minutes; they must not require another USB read halfway through.
    for (let page = start; page <= end; page += 10) {
        if (cancelled()) throw new Error('Scan stopped. Completed accounts remain visible.');
        const derived = await derive(page);
        for (let index = page; index <= Math.min(page + 9, end); index++) {
            const matches = derived.filter(a => a.index === index);
            if (matches.length !== 1) throw new Error('Ledger did not return exactly one account for index ' + index + '; the scan is incomplete.');
            accounts.push(matches[0]);
        }
    }
    for (const account of accounts) {
        if (cancelled()) throw new Error('Scan stopped. Completed accounts remain visible.');
        try {onResult(await inspect(account));}
        catch (error) {
            if (cancelled() || !onError) throw error;
            onError(account, error);
        }
    }
}

export async function prepare(account: AccountReport['account'], template: any, req: Request = request(), checks: ScriptCheck[] = []): Promise<any> {
    if (!account.publicKey || libs.crypto.address({publicKey: account.publicKey}, 87) !== account.address) throw new Error('A verified public key is needed to prepare this transaction.');
    if (template.dApp) await verifyProtocol(template.dApp, req);
    await verifyAmmScripts(checks, req);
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
    // Ledger's released Waves app parses transfers in the v2 binary format.
    // Select it before fee calculation/review, never rewrite reviewed signing bytes.
    const tx = await prepare(report.account, {type: 4, version: 2, recipient, assetId: asset.id === 'WAVES' ? null : asset.id, amount, attachment: ''}, req);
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
    if (expectedOut === '0' && Array.isArray(q.routes) && !q.routes.length) throw new NoPuzzleRoute('No executable Puzzle route for this amount.');
    if (expectedOut === '0' || typeof q.parameters !== 'string' || !q.parameters || !Array.isArray(q.routes) || !q.routes.length) throw new Error('Puzzle returned an invalid route.');
    // Split routes round each allocation down. Accept only the bounded loss
    // of at most one base unit per extra route; pay the exact encoded total so
    // unspent input stays in the wallet rather than relying on router refunds.
    if (q.routes.length > 4) throw new Error('Invalid Puzzle routes.');
    const routed = q.routes.reduce((sum: Long, route: any) => {
        const next = sum.add(Long.fromString(units(route.in)));
        if (next.isNegative()) throw new Error('Route amount overflow.');
        return next;
    }, Long.ZERO) as Long;
    const dust = Long.fromString(amountIn).subtract(routed);
    if (dust.isNegative() || dust.greaterThan(q.routes.length - 1) || routed.isZero()) throw new Error('Puzzle routes do not spend the requested amount.');
    const routedAmount = routed.toString();
    validateQuoteRoutes(q, assetIn, assetOut, routedAmount);
    await verifyQuoteLimitOrders(q, request(signal));
    if (!Number.isFinite(q.priceImpact) || q.priceImpact < 0) throw new Error('Puzzle did not provide a valid price impact.');
    // Divide first; multiplication of a signed-64-bit token amount can overflow.
    const n = Long.fromString(expectedOut), scale = 10000 - slippageBps;
    const minOut = n.divide(10000).multiply(scale).add(n.modulo(10000).multiply(scale).divide(10000)).toString();
    return {assetIn, assetOut, amountIn: routedAmount, roundingDust: dust.toString(), expectedOut, minOut, priceImpact: q.priceImpact,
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
            let poolMatches = fields[0] === e.pool || e.type === 'pepe' && ['d', 'w', 's'].some(tag => fields[0] === e.pool + '-' + tag);
            // A limit hop displays an unordered market pair, but the contract
            // consumes orderId>inputAmount pairs, not a pool address. Its real
            // direction is bound below and checked against live order tokens.
            if (e.type === 'limit') {
                const orders = limitOrders(fields[0]);
                const sum = orders.reduce((total, order) => {
                    const next = total.add(Long.fromString(order.amount));
                    if (next.isNegative()) throw new Error('Limit order amount overflow.');
                    return next;
                }, Long.ZERO).toString();
                const pairMatches = e.pool === e.from + '-' + e.to || e.pool === e.to + '-' + e.from;
                poolMatches = pairMatches && sum === units(e.amountIn) && (hop !== 0 || sum === input);
            }
            if (fields.length !== 4 || !poolMatches || fields[1] !== e.type || fields[2] !== e.from || fields[3] !== e.to) throw new Error('Puzzle parameters do not match the displayed route.');
            previous = e.to;
        });
        if (previous !== assetOut) throw new Error('Puzzle route returns a different asset.');
    });
    if (total.toString() !== units(amountIn)) throw new Error('Puzzle routes do not spend the requested amount.');

}
function limitOrders(encoded: string): {id: string; amount: string}[] {
    const parts = encoded.split(':');
    if (!parts.length || parts.length > 10) throw new Error('Invalid Puzzle limit-order count.');
    const seen = new Set<string>();
    return parts.map(part => {
        const match = /^([1-9][0-9]*)>([1-9][0-9]*)$/.exec(part);
        if (!match || seen.has(match[1])) throw new Error('Invalid Puzzle limit-order parameters.');
        seen.add(match[1]);
        return {id: match[1], amount: units(match[2])};
    });
}
export async function verifyQuoteLimitOrders(q: any, req: Request = request()): Promise<void> {
    const cached: {[id: string]: any} = {};
    for (let index = 0; index < q.routes.length; index++) {
        const hops = q.parameters.split('|')[index].split('/')[1].split(';');
        for (let hop = 0; hop < q.routes[index].exchanges.length; hop++) {
            const exchange = q.routes[index].exchanges[hop];
            if (exchange.type !== 'limit') continue;
            for (const order of limitOrders(hops[hop].split(',')[0])) {
                if (!cached[order.id]) {
                    const entries = list(await req('/addresses/data/' + PUZZLE_LIMIT_ORDERS + '?matches=' +
                        encodeURIComponent('^order_' + order.id + '_(token0|token1|status)$')));
                    cached[order.id] = {}; entries.forEach(e => cached[order.id][e.key] = e.value);
                }
                const data = cached[order.id], prefix = 'order_' + order.id + '_';
                // Maker token0 is sold to the taker paying token1.
                if (data[prefix + 'token1'] !== exchange.from || data[prefix + 'token0'] !== exchange.to || data[prefix + 'status'] !== 'active') {
                    throw new Error('Puzzle limit order changed or does not match the quoted assets. Get a new quote.');
                }
            }
        }
    }
}

export function quoteTemplate(q: Quote, now = Date.now()): any {
    if (now - q.fetchedAt > 60000 || now < q.fetchedAt) throw new Error('Quote expired. Get a new Puzzle quote.');
    if (units(q.minOut) === '0') throw new Error('Minimum received must be positive.');
    return {...invoke(PUZZLE_AGGREGATOR, 'swap', [str(q.parameters), {type: 'integer', value: q.minOut}]),
        payment: [{assetId: q.assetIn === 'WAVES' ? null : q.assetIn, amount: units(q.amountIn)}]};
}

export interface EvmAccount {address: string; paths: string[];}
export interface Chain {id: string; name: string; chainId: number; usd: number;}
export interface Token {id: string; chain: string; symbol: string; amount: number; usd: number; verified: boolean;}
export interface Position {protocol: string; name: string; chain: string; assets: number; debt: number; net: number; tokens: Token[]; debts: Token[]; health?: number; updatedAt?: number;}
export interface Report {address: string; total?: number; chains: Chain[]; tokens: Token[]; positions: Position[]; checkedChains: string[]; issues: string[]; at: number; complete: boolean; deep: boolean;}
export const KNOWN_ADDRESS = '0x160907900E2dceE547c8e119aF053808e8276325';
export const addressValid = (s: string) => /^0x[0-9a-f]{40}$/i.test(s);
export const emptyReport = (address: string): Report => ({address, chains: [], tokens: [], positions: [], checkedChains: [], issues: [], at: Date.now(), complete: false, deep: false});
export function mergeAccount(accounts: EvmAccount[], next: EvmAccount): EvmAccount[] {
    if (!addressValid(next.address)) throw new Error('Invalid EVM address.');
    const old = accounts.find(a => a.address.toLowerCase() === next.address.toLowerCase());
    const account = {address: next.address.toLowerCase(), paths: Array.from(new Set([...(old ? old.paths : []), ...next.paths]))};
    return old ? accounts.map(a => a === old ? account : a) : [...accounts, account];
}
const number = (v: any) => {if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error('Indexer returned an invalid valuation.'); return v;};
const text = (v: any): string => typeof v === 'string' ? v.slice(0, 250) : '';
export function parseSummary(data: any): {total: number; chains: Chain[]} {
    if (!data || !Array.isArray(data.chain_list) || !data.chain_list.length) throw new Error('Chain coverage is unavailable.');
    return {total: number(data.total_usd_value), chains: data.chain_list.map((c: any) => {
        if (!/^[a-z0-9_]+$/.test(c.id) || !Number.isSafeInteger(c.community_id) || c.community_id <= 0) throw new Error('Invalid chain coverage.');
        return {id: c.id, name: text(c.name), chainId: c.community_id, usd: number(c.usd_value)};
    })};
}
export function parseTokens(data: any, chain?: string): Token[] {
    if (!Array.isArray(data)) throw new Error('Token balances unavailable.');
    return data.map(t => {
        if (!t || !/^[a-z0-9_]+$/.test(t.chain) || chain && t.chain !== chain || !text(t.id)) throw new Error('Unexpected token response.');
        const amount = number(t.amount), price = t.price == null ? 0 : number(t.price);
        if (price < 0 || !Number.isFinite(amount * price)) throw new Error('Invalid token price.');
        return {id: text(t.id), chain: t.chain, symbol: text(t.optimized_symbol || t.symbol || t.name), amount, usd: amount * price, verified: t.is_verified === true || t.is_core === true};
    }).filter(t => t.amount !== 0);
}
export function parsePositions(data: any): Position[] {
    if (!Array.isArray(data)) throw new Error('Protocol positions unavailable.');
    const positions: Position[] = [];
    data.forEach(p => {
        if (!Array.isArray(p.portfolio_item_list)) throw new Error('Incomplete protocol response.');
        p.portfolio_item_list.forEach((i: any) => positions.push({protocol: text(p.name), name: text(i.name), chain: text(p.chain),
            assets: number(i.stats.asset_usd_value), debt: number(i.stats.debt_usd_value), net: number(i.stats.net_usd_value),
            tokens: parseTokens(i.asset_token_list || []), debts: parseTokens(i.detail && i.detail.borrow_token_list || []),
            health: i.detail && typeof i.detail.health_rate === 'number' ? i.detail.health_rate : undefined, updatedAt: typeof i.update_at === 'number' ? i.update_at * 1000 : undefined}));
    });
    return positions;
}
export type Api = (endpoint: string, address: string, chain?: string) => Promise<any>;
const aborted = (signal?: AbortSignal) => {if (signal && signal.aborted) throw new Error('Scan stopped; completed results were saved.');};
async function delay(ms: number, signal?: AbortSignal): Promise<void> {
    aborted(signal);
    await new Promise<void>((resolve, reject) => {
        const finish = () => {clearTimeout(timer); if (signal) signal.removeEventListener('abort', stop); resolve();};
        const stop = () => {clearTimeout(timer); if (signal) signal.removeEventListener('abort', stop); reject(new Error('Scan stopped; completed results were saved.'));};
        const timer = setTimeout(finish, ms); if (signal) signal.addEventListener('abort', stop);
    });
}
// All page reads share a paced queue, including multiple scan controls.
let queue: Promise<any> = Promise.resolve();
export function api(signal: AbortSignal): Api {
    return (endpoint, address, chain) => {
        const work = async () => {
            aborted(signal);
            let result: any;
            for (let attempt = 0; attempt < 3; attempt++) {
                aborted(signal);
                const controller = new AbortController(), stop = () => controller.abort();
                signal.addEventListener('abort', stop); const timer = setTimeout(stop, 25000);
                try {
                    const url = '/evm-api/v1/user/' + endpoint + '?id=' + encodeURIComponent(address)
                        + (chain ? '&chain_id=' + encodeURIComponent(chain) + '&is_all=true' : '');
                    const response = await fetch(url, {signal: controller.signal, cache: 'no-store'});
                    if ((response.status === 429 || response.status >= 500) && attempt < 2) {
                        const retry = Number(response.headers.get('Retry-After'));
                        await delay(Math.min(60000, retry > 0 ? retry * 1000 : (attempt + 1) * 5000), signal); continue;
                    }
                    if (!response.ok) throw new Error(`Portfolio service returned ${response.status}; retry this account later.`);
                    result = await response.json();
                    if (result && (result.error || result.message)) throw new Error(text(result.message || result.error));
                    return result;
                } finally {clearTimeout(timer); signal.removeEventListener('abort', stop);}
            }
            throw new Error('Portfolio service is unavailable.');
        };
        const job = queue.then(work);
        queue = job.then(() => delay(1000, signal), () => delay(1000, signal)).catch(() => undefined);
        return job;
    };
}
export async function inspectEvm(address: string, req: Api, update: (r: Report) => void, signal?: AbortSignal, deep = false): Promise<Report> {
    if (!addressValid(address)) throw new Error('Enter a valid EVM address.');
    const r = emptyReport(address); r.deep = deep;
    const publish = () => update({...r, tokens: r.tokens.slice(), positions: r.positions.slice(), checkedChains: r.checkedChains.slice(), issues: r.issues.slice()});
    publish();
    try {const summary = parseSummary(await req('total_balance', address)); r.total = summary.total; r.chains = summary.chains;}
    catch (e) {aborted(signal); r.issues.push('Chain totals: ' + e.message);}
    publish(); aborted(signal);
    try {r.positions = parsePositions(await req('complex_protocol_list', address));}
    catch (e) {aborted(signal); r.issues.push('DeFi positions: ' + e.message);}
    publish();
    // Fast scan reads tokens on funded/position chains. Deep scan also checks
    // zero-valued chains for unpriced tokens; neither stops at empty accounts.
    const chains = r.chains.filter(c => deep || c.usd !== 0 || r.positions.some(p => p.chain === c.id)).sort((a, b) => b.usd - a.usd);
    for (const chain of chains) {
        aborted(signal);
        try {r.tokens.push(...parseTokens(await req('token_list', address, chain.id), chain.id)); r.checkedChains.push(chain.id);}
        catch (e) {aborted(signal); r.issues.push(chain.name + ' tokens: ' + e.message);}
        publish();
    }
    aborted(signal); r.complete = r.issues.length === 0; r.at = Date.now(); publish(); return r;
}
const CACHE = 'evm-fund-finder-v1';
export function loadEvm(): {accounts: EvmAccount[]; reports: Report[]} {
    try {
        const state = JSON.parse(localStorage.getItem(CACHE) || '{}');
        const accounts: EvmAccount[] = [];
        for (const a of (Array.isArray(state.accounts) ? state.accounts : []).slice(0, 10000)) {
            if (addressValid(a.address) && Array.isArray(a.paths) && a.paths.every((p: any) => typeof p === 'string' && /^44'\/60'\/[0-9'\/]+$/.test(p))) accounts.push({address: a.address, paths: a.paths});
        }
        // Stored estimates are display-only and always labelled with their timestamp.
        const reports = (Array.isArray(state.reports) ? state.reports : []).filter((r: any) => accounts.some(a => a.address === r.address)
            && [r.chains, r.tokens, r.positions, r.checkedChains, r.issues].every(Array.isArray) && typeof r.at === 'number');
        return {accounts, reports};
    } catch (_) {return {accounts: [], reports: []};}
}
export function saveEvm(accounts: EvmAccount[], reports: Report[]): boolean {
    try {localStorage.setItem(CACHE, JSON.stringify({accounts, reports})); return true;} catch (_) {return false;}
}

export function repaymentMatches(reports: Report[], debt: Token): {address: string; amount: number; usd: number}[] {
    // Same symbol is not enough: repayment requires the same chain and contract.
    return reports.map(r => ({address: r.address, tokens: r.tokens.filter(t => t.chain === debt.chain && t.id.toLowerCase() === debt.id.toLowerCase() && t.amount > 0)}))
        .map(r => ({address: r.address, amount: r.tokens.reduce((n, t) => n + t.amount, 0), usd: r.tokens.reduce((n, t) => n + t.usd, 0)})).filter(r => r.amount > 0).sort((a, b) => b.amount - a.amount);
}

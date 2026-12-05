import Long from 'long';
import {libs} from '@waves/waves-transactions';
import {Asset, ExitAction, Request, formatUnits, json, PUZZLE_API, units} from './data';
import {validAddress} from '../dao/data';
import {evaluationValue, scriptHash} from './protocols';
import registry from './amm-registry.json';
import savedPools from './amm-pools.json';

export interface ScriptCheck {address: string; hash: string;}
export interface AmmPosition {address: string; name: string; staked: string; wallet: string; lp: string; decimals: number; status: string; pauseController?: string;}
export interface Pool {address: string; name: string;}
const ORACLE = '3PJgZ6AK1WVCpdCmEZpesHmaKvrQDdXG5og';
let catalog: {at: number; pools: Pool[]} | undefined;

export async function verifyAmmScripts(checks: ScriptCheck[], req: Request): Promise<void> {
    for (const check of checks) {
        if (scriptHash((await req('/addresses/scriptInfo/' + check.address)).script) !== check.hash) {
            throw new Error('AMM contract changed. Refresh and review its withdrawal rules before signing.');
        }
    }
}

async function poolCatalog(req: Request, notes: string[], signal?: AbortSignal): Promise<Pool[]> {
    const pools = savedPools.slice();
    const add = (pool: Pool) => {if (validAddress(pool.address) && !pools.some(p => p.address === pool.address)) pools.push(pool);};
    try {
        if (!catalog || Date.now() - catalog.at > 300000) {
            const live: Pool[] = [];
            for (let page = 1; page <= 10; page++) {
                const data = await json(`${PUZZLE_API}/stats/v1/statistics/pools/all?page=${page}&size=500&minLiquidity=0`, signal);
                if (!Array.isArray(data.pools) || !Number.isSafeInteger(data.total)) throw new Error('Unexpected pool catalog response.');
                data.pools.forEach((p: any) => {if (validAddress(p.address)) live.push({address: p.address, name: String(p.title || p.domain || p.address)});});
                if (page * 500 >= data.total) break;
                if (page === 10) throw new Error('Pool catalog exceeds 5,000 entries.');
            }
            catalog = {at: Date.now(), pools: live};
        }
        catalog.pools.forEach(add);
    } catch (e) {
        if (signal && signal.aborted) throw e;
        notes.push('Puzzle pool catalog unavailable: using the 2026-11-29 snapshot; newer pools may be missing. ' + e.message);
    }
    try {
        const entries = await req(`/addresses/data/${ORACLE}?matches=${encodeURIComponent("static_amm(Address|PZLUI)")}`);
        if (!Array.isArray(entries)) throw new Error('Unexpected Arkimals oracle response.');
        entries.forEach((e: any) => String(e.value).split(',').forEach(address => add({address, name: 'Arkimals AMM'})));
    } catch (e) {
        if (signal && signal.aborted) throw e;
        notes.push('Arkimals pool discovery incomplete: ' + e.message);
    }
    return pools;
}

export async function inspectAmm(user: string, assets: Asset[], req: Request, signal?: AbortSignal, candidates?: Pool[], extraCandidates: Pool[] = []):
    Promise<{positions: AmmPosition[]; actions: ExitAction[]; notes: string[]}> {
    if (!validAddress(user)) throw new Error('Invalid mainnet account.');
    const positions: AmmPosition[] = [], actions: ExitAction[] = [], notes: string[] = [];
    const pools = (candidates || await poolCatalog(req, notes, signal)).slice();
    extraCandidates.forEach(p => {if (validAddress(p.address) && !pools.some(other => other.address === p.address)) pools.push(p);});
    let cursor = 0;
    const checkStopped = () => {if (signal && signal.aborted) throw new Error('AMM scan stopped; coverage is incomplete.');};
    const worker = async () => {
        while (cursor < pools.length) {
            checkStopped(); const pool = pools[cursor++];
            try {
                const pattern = `^(${user}_indexStaked|global_(poolToken_id|indexStaked)|static_poolDomain)$`;
                const entries = await req(`/addresses/data/${pool.address}?matches=${encodeURIComponent(pattern)}`);
                if (!Array.isArray(entries)) throw new Error('Unexpected pool state.');
                const data: any = {}; entries.forEach((e: any) => data[e.key] = e.value);
                if (data.static_poolDomain && pool.name.startsWith('Discovered AMM ')) pool.name = String(data.static_poolDomain);
                const staked = units(data[user + '_indexStaked'] === undefined ? 0 : data[user + '_indexStaked']);
                const encoded = data.global_poolToken_id;
                const lp = typeof encoded === 'string' && encoded.startsWith('base64:') ? libs.crypto.base58Encode(libs.crypto.base64Decode(encoded.slice(7))) : '';
                if (!lp && staked !== '0') throw new Error('Staked LP found, but pool token identity is unavailable.');
                const wallet = assets.find(a => a.id === lp);
                if (staked === '0' && (!wallet || wallet.balance === '0')) continue;
                const position: AmmPosition = {address: pool.address, name: pool.name, staked, wallet: wallet ? wallet.balance : '0', lp, decimals: 8, status: 'Withdrawal rules have not been verified.'};
                positions.push(position);
                // Catalog metadata discovers pools only. Amounts, LP identity and
                // script semantics must all come from the chain before an action.
                const hash = scriptHash((await req('/addresses/scriptInfo/' + pool.address)).script);
                const rule = registry.rules.find(r => r.hash === hash);
                if (!rule) {position.status = 'Unreviewed or upgraded pool contract. Position is visible; withdrawal needs review.'; continue;}
                const details = await req('/assets/details/' + lp);
                if (details.issuer !== pool.address || !Number.isInteger(details.decimals) || details.decimals < 0 || details.decimals > 8) throw new Error('Pool token identity or decimals did not match.');
                position.decimals = details.decimals;
                const checks: ScriptCheck[] = [{address: pool.address, hash}];
                const invoke = (dApp: string, name: string, args: any[] = [], payment: any[] = []) => ({type: 16, version: 2, dApp, call: {function: name, args}, payment});
                const add = (kind: string, title: string, detail: string, tx: any, scriptChecks = checks) => actions.push({id: `amm:${pool.address}:${kind}`, title: `${title} · ${pool.name}`, detail, tx, checks: scriptChecks.slice()});
                if (rule.pause) {
                    const paused = evaluationValue((await req('/utils/script/evaluate/' + pool.address, {expr: 'isShutdown()'})).result);
                    if (typeof paused !== 'boolean') throw new Error('Unexpected AMM pause state.');
                    if (paused) {
                        position.status = 'The pool is paused on-chain: unstaking, LP redemption and reward claims are blocked.';
                        // isShutdown is authoritative. Explain the controller flag when
                        // this reviewed contract exposes it; a failed explanation must
                        // never turn a paused pool into an actionable withdrawal.
                        try {
                            const controller = evaluationValue((await req('/utils/script/evaluate/' + pool.address, {expr: 'shutdownAddressStr'})).result);
                            if (validAddress(controller)) {
                                const flags = await req(`/addresses/data/${controller}?matches=${encodeURIComponent('^(is_shutdown|poolShutdown_' + pool.address + ')$')}`);
                                position.pauseController = controller;
                                if (flags.some((e: any) => e.key === 'is_shutdown' && e.value === true)) position.status = 'The controller has globally paused pools. Unstaking, LP redemption and reward claims are blocked on-chain.';
                                else if (flags.some((e: any) => e.key === 'poolShutdown_' + pool.address && e.value === true)) position.status = 'The controller has paused this specific pool. Unstaking, LP redemption and reward claims are blocked on-chain.';
                            }
                        } catch (e) {checkStopped();}
                        continue;
                    }
                }
                const restricted = rule.restricted && Long.fromString(staked).greaterThan(Long.fromString(units(data.global_indexStaked)).divide(10));
                position.status = rule.closed ? 'The contract currently blocks LP redemption. Unstaking returns LP tokens only.'
                    : restricted ? 'On-chain safeguard blocks unstaking when your stake exceeds 10% of total staked LP. Smaller requests do not bypass it.'
                    : rule.router ? 'Staked LP exits through the Arkimals router. Wallet-held LP needs a separate reviewed route.'
                    : 'Redeem LP for the underlying pool assets.';
                if (staked !== '0' && !restricted) {
                    if (rule.router) {
                        const router = evaluationValue((await req('/utils/script/evaluate/' + pool.address, {expr: 'getLayer2Account()'})).result);
                        if (router !== registry.router.address) throw new Error('Arkimals router configuration changed.');
                        checks.push(registry.router); await verifyAmmScripts([registry.router], req);
                        const allowed = evaluationValue((await req('/utils/script/evaluate/' + router, {expr: `convertStringIntoAmm("${pool.address}")`})).result);
                        if (allowed !== pool.address) throw new Error('Arkimals router no longer supports this pool.');
                        add('exit', 'Unstake & redeem', `${formatUnits(staked, details.decimals)} LP · one transaction returns underlying assets and claims rewards`,
                            invoke(router, 'unstakeAndRedeemIndex', [{type: 'string', value: pool.address}, {type: 'integer', value: staked}]));
                    } else if (rule.closed) {
                        add('unstake', 'Unstake LP only', `${formatUnits(staked, details.decimals)} LP · redemption is blocked by the pool contract`,
                            invoke(pool.address, 'unstakeIndex', [{type: 'integer', value: staked}]));
                    } else {
                        // Reviewed pools either use originCaller directly or accept
                        // an explicitly configured Layer 2 caller. Puzzle's argument
                        // order differs from the Arkimals router above.
                        try {
                            if (rule.puzzleRouterMode !== 'origin' && rule.puzzleRouterMode !== 'allowlist') throw new Error('No reviewed atomic redemption route for this pool.');
                            const router = registry.puzzleRouter;
                            await verifyAmmScripts([router], req);
                            if (rule.puzzleRouterMode === 'allowlist') {
                                const allowed = evaluationValue((await req('/utils/script/evaluate/' + pool.address, {expr: 'layer2Addresses'})).result);
                                if (typeof allowed !== 'string' || !allowed.split(',').includes(router.address)) throw new Error('The pool does not authorize the reviewed Puzzle router.');
                            }
                            const paused = evaluationValue((await req('/utils/script/evaluate/' + router.address, {expr: 'isShutdown()'})).result);
                            if (paused !== false) throw new Error('Puzzle router is paused or its status could not be verified.');
                            const allowed = evaluationValue((await req('/utils/script/evaluate/' + router.address, {expr: `poolWhitelisted("${pool.address}")`})).result);
                            if (allowed !== true) throw new Error('Puzzle router does not approve this pool.');
                            add('exit', 'Unstake & redeem', `${formatUnits(staked, details.decimals)} LP · one transaction returns underlying assets and claims rewards`,
                                invoke(router.address, 'unstakeAndRedeemIndex', [{type: 'integer', value: staked}, {type: 'string', value: pool.address}]), [...checks, router]);
                            position.status = 'Unstake & redeem returns underlying assets and claims rewards in one transaction.';
                        } catch (e) {
                            checkStopped();
                            position.status = 'Staked LP cannot currently be redeemed in one transaction: ' + e.message;
                            notes.push(`${pool.name} (${pool.address}): ${e.message}`);
                        }
                    }
                }
                if (position.wallet !== '0' && !rule.closed && !rule.router) add('redeem', 'Redeem wallet LP', `${formatUnits(position.wallet, details.decimals)} LP → underlying pool assets`,
                    invoke(pool.address, 'redeemIndex', [{type: 'boolean', value: true}], [{assetId: lp, amount: position.wallet}]));
                if (restricted) {
                    // Native Arkimals claimResult returns a list of actions. Only
                    // offer a standalone claim when a positive transfer exists.
                    const result = (await req('/utils/script/evaluate/' + pool.address, {expr: `claimResult(Address(base58'${user}'))`})).result;
                    if (!result || result.type !== 'Array' || !Array.isArray(result.value)) throw new Error('Unexpected pool reward response.');
                    if (result.value.some((a: any) => a.type === 'ScriptTransfer' && a.value && a.value.amount && units(a.value.amount.value) !== '0')) {
                        add('claim', 'Claim pool rewards', 'Unstaking remains restricted by the pool contract.', invoke(pool.address, 'claimIndexRewards'));
                    }
                }
            } catch (e) {
                checkStopped(); notes.push(`${pool.name} (${pool.address}): ${e.message}`);
                const position = positions.find(p => p.address === pool.address);
                if (position) position.status += ' Verification incomplete: ' + e.message;
                // Never leave actions behind if a later check for this pool failed.
                for (let i = actions.length - 1; i >= 0; i--) if (actions[i].id.startsWith('amm:' + pool.address + ':')) actions.splice(i, 1);
            }
        }
    };
    await Promise.all([worker(), worker(), worker(), worker()]); checkStopped();
    positions.sort((a, b) => a.name.localeCompare(b.name)); actions.sort((a, b) => a.id.localeCompare(b.id));
    return {positions, actions, notes};
}

// During a multi-account scan, fetch up to 50 users' LP keys in one request per
// pool. Cache only this scan's read-only snapshot, never preparation or signing.
export function ammScanRequest(users: string[], req: Request): Request {
    const cache: {[key: string]: Promise<any>} = {};
    return async (path, body) => {
        if (body !== undefined || !path.startsWith('/addresses/data/') || !path.includes('?matches=')) return req(path, body);
        const pattern = decodeURIComponent(path.split('?matches=')[1]);
        const match = /^\^\((3P[1-9A-HJ-NP-Za-km-z]+)_indexStaked\|global_/.exec(pattern);
        if (!match || !users.includes(match[1])) return req(path, body);
        const offset = Math.floor(users.indexOf(match[1]) / 50) * 50;
        const group = users.slice(offset, offset + 50);
        const base = path.split('?')[0], key = base + ':' + offset;
        if (!cache[key]) cache[key] = req(base + '?matches=' + encodeURIComponent(`^((${group.join('|')})_indexStaked|global_(poolToken_id|indexStaked)|static_poolDomain)$`));
        let entries: any;
        try {entries = await cache[key];} catch (e) {delete cache[key]; throw e;}
        if (!Array.isArray(entries)) throw new Error('Unexpected batched AMM response.');
        const select = new RegExp(pattern);
        return entries.filter((e: any) => select.test(e.key));
    };
}

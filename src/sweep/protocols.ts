import Long from 'long';
import {libs} from '@waves/waves-transactions';
import {ExitAction, Request, formatUnits, units} from './data';
import {LockedBalance} from './reconcile';
import {operationBlock, validAddress} from '../dao/data';

// Fingerprints of the deployed scripts reviewed on 2026-11-28. An upgrade
// requires reviewing the new withdrawal rules before producing another action.
export const PROTOCOLS = [
    {id: 'axly', name: 'AXLY staking', address: '3P35TuwXbcWUvPKdb1zJ1KCeJfC9g9x64Cg', hash: '3QTeCz1LA68DaZ9Vmn7L238MYV24SRDCpyTzquS5YKjm'},
    {id: 'pete', name: 'PETE staking', address: '3PBf2jd3ZEPX7NHQvVarscTjLQ8bk43uAfn', hash: '3PYx7kHCK9Jnsn5XzigV6ZpvkHPLDHg2B1n26DingTAp'},
    {id: 'unit0', name: 'UNIT0 staking', address: '3P9guJvqiHHD76QYaEZzfsc72CFpzxyUV22', hash: 'Pa61FJHx2EyCvcz4HqTEdgF3ZsdG5paKjTaBdVc4MtJ'},
    {id: 'swop', name: 'SWOP staking', address: '3PLHVWCqA9DJPDbadUofTohnCULLauiDWhS', hash: 'CE8bWhRSukQT9k48hDC96CJQrKeAVxuLCan2Apic8rV4'},
    {id: 'wx', name: 'WX locking', address: '3PJL8Hn8LACaSBWLQ3UVhctA5cTQLBFwBAP', hash: 'Emhxt5YLhrhXgntQTypHZF8nxr4X4gMyDTr37UqdKp62'},
    {id: 'nsbt', name: 'NSBT staking', address: '3P8w8NXZUtYdCA13tHbDY5sW4mC27ZFJgG3', hash: '4UMGzPiPK7KZJ93Lz6ZnMUnqLr2A5gEcFQ3QGQz8jHfX'},
    {id: 'surf', name: 'SURF staking', address: '3PBiotFpqjRMkkeFBccnQNUXUopy7KFez5C', hash: 'GX6pZwd6ojLCawwe9mtoqR1Sdga35mNFohRRPY5t84uG'},
    {id: 'l2mp', name: 'L2MP leasing', address: '3PF1QWiN4A3CCJoKh1kGtqYqMNaBnRZbC6t', hash: 'HbmZbR9aWN8x3YqHv79MPe4vWokYz75J9VMPDHefhtjz'},
    {id: 'pluto', name: 'PLUTO staking', address: '3P7dGTVZp8VLDYy3XEaUQbiqfi9cMK1Ly5q', hash: '9YiHP3FhArEq2L6jqBemE4sF7WVsJ8Ytnm3JeYdFuJnv'},
    {id: 'vires', name: 'VIRES locking', address: '3PHvU5KXYJUAReeActQpS56TCdF8gupEjdR', hash: '8uA2HfZh6YQx5yjhKfyM356Cqp5LaCNGbQc5Qs8UJsiB'}
];
const EXTRA_PROTOCOLS = [
    {name: 'Puzzle staking', address: '3PFTbywqxtFfukX3HyT881g4iW5K4QL3FAS', hash: '6QoD5cbgj7o5AwznXoyPrG5hzASDLvbNQBksf9bon3ET'},
    {name: 'Puzzle aggregator', address: '3PGFHzVGT4NTigwCKP1NcwoXkodVZwvBuuU', hash: '2gtK8VjfJSGGi1jwVp8nxUqZkpEig6wKesju92kbeKvG'},
    {name: 'VIRES router', address: '3PAZv9tgK1PX7dKR7b4kchq5qdpUS3G5sYT', hash: '792BUuMrdTa2p9zV5ts4ETpjTwccBpGwGGqtp8H7yX67'}
];
export function scriptHash(script: string): string {
    if (!script || !script.startsWith('base64:')) throw new Error('Protocol script is missing.');
    return libs.crypto.base58Encode(libs.crypto.blake2b(libs.crypto.base64Decode(script.slice(7))));
}
export async function verifyProtocol(dApp: string, req: Request): Promise<void> {
    const protocol = [...PROTOCOLS, ...EXTRA_PROTOCOLS].find(p => p.address === dApp);
    if (protocol && scriptHash((await req('/addresses/scriptInfo/' + dApp)).script) !== protocol.hash) {
        throw new Error(protocol.name + ' contract changed. Review the new withdrawal rules before continuing.');
    }
}
export function wxLock(record: string, height: number): {amount: string; unlockHeight: number; ready: boolean} {
    const parts = record.split('__');
    if (parts.length < 5) throw new Error('Unrecognized WX lock record.');
    const amount = units(parts[2]);
    const unlockHeight = Number(units(parts[3])) + Number(units(parts[4])) + 1;
    if (!Number.isSafeInteger(unlockHeight)) throw new Error('Invalid WX unlock height.');
    return {amount, unlockHeight, ready: height >= unlockHeight};
}
// Decode typed node results before doing arithmetic. Ride's evaluate compiler treats
// contract function returns as Any, so tuple field expressions cannot be compiled.
export function evaluationValue(result: any): any {
    if (result.type === 'Int') return units(result.value);
    if (result.type === 'String' || result.type === 'Boolean') return result.value;
    if (result.type === 'Tuple') {
        const value: any = {};
        for (const key of Object.keys(result.value)) value[key] = evaluationValue(result.value[key]);
        return value;
    }
    if (result.type === 'Address') {
        const value = result.value && result.value.bytes && result.value.bytes.value;
        if (!validAddress(value)) throw new Error('Invalid contract address returned.');
        return value;
    }
    if (result.type === 'Array') return result.value.map(evaluationValue);
    throw new Error('Unsupported contract evaluation type: ' + result.type);
}
export async function inspectProtocols(user: string, height: number, req: Request, only?: string): Promise<{actions: ExitAction[]; notes: string[]; detected: boolean; locked: LockedBalance[]}> {
    if (!validAddress(user)) throw new Error('Invalid mainnet account.');
    const actions: ExitAction[] = [], notes: string[] = [];
    const lockedBalances: LockedBalance[] = [];
    const tokens: {[id: string]: [string, number]} = {
        axly: ['DcAbWMXrfMeooG1BrZ9ipiseFSVm7zxTs1XZKRp6DVeZ', 8], pete: ['GAzAEjApmjMYZKPzri2g2VUXNvTiQGF7KDYZFFsP3AEq', 8],
        unit0: ['GjwAHMjqWzYR4LgoNy91CxUKAGJN79h2hseZoae4nU8t', 8], swop: ['Ehie5xYpeN8op1Cctc6aGUrqx8jq3jtf1DSjXDbfm7aT', 8],
        wx: ['Atqv59EYzjFGuitKVnMRk6H8FukjoV3ktPorbEys25on', 8], nsbt: ['6nSpVyNH7yM69eg446wrQR94ipbbcmZMU1ENPwanC97g', 6],
        surf: ['At8D6NFFpheCbvKVnjVoeLL84Eo8NZn6ovManxfLaFWL', 6], l2mp: ['7scqyYoVsNrpWbTAc78eRqNVcYLxMPzZs8EQfX7ruJAg', 8],
        pluto: ['Ajso6nTTjptu2UHLx6hfSXVtHFtRBJCkKYd5SAyj7zf5', 8], vires: ['DSbbhLsSTeDg5Lsiufk2Aneh3DjVqJuPr2M9uU1gwy5p', 8]
    };
    let detected = false;
    const quoted = `"${user}"`, addr = `Address(base58'${user}')`;
    for (const p of PROTOCOLS.filter(p => !only || p.id === only)) {
        try {
            const pattern = `^(${user}_.*|staked_${user}|block_unlock_${user}|%s%s__lock__${user}|%s%s%s__paramByUser__${user}__.*|%s%s%s__rwd__${user}__.*|%s%s__.*__${user}|active|config)$`;
            const entries = await req(`/addresses/data/${p.address}?matches=${encodeURIComponent(pattern)}`);
            if (!Array.isArray(entries)) throw new Error('Unexpected position response.');
            const data: any = {}; entries.forEach(e => data[e.key] = e.value);
            const own = entries.filter(e => e.key.includes(user));
            if (!own.length) continue;
            detected = true;
            await verifyProtocol(p.address, req);
            if (data.active === false) {notes.push(p.name + ' is paused.'); continue;}
            const evaluate = async (expr: string): Promise<any> => {
                const r = await req('/utils/script/evaluate/' + p.address, {expr});
                if (!r.result) throw new Error('Unexpected contract evaluation result.');
                return evaluationValue(r.result);
            };
            const add = (id: string, title: string, detail: string, fn: string, args: any[] = []) => actions.push({id: p.id + ':' + id,
                title: `${title} · ${p.name}`, detail, tx: {type: 16, version: 2, dApp: p.address, call: {function: fn, args}, payment: []}});
            const recordLocked = (amount: string) => {
                if (amount !== '0') lockedBalances.push({assetId: tokens[p.id][0], decimals: tokens[p.id][1], amount: units(amount), name: p.name, protocol: p.address});
            };
            const integer = (value: string) => ({type: 'integer', value});
            const string = (value: string) => ({type: 'string', value});
            if (p.id === 'axly' || p.id === 'pete') {
                const staked = units(data[user + '_userTokenStaked'] || 0); recordLocked(staked);
                if (staked !== '0') add('unstake', 'Unstake', formatUnits(staked) + ' tokens · claim accrued rewards after withdrawal', 'unstake', [integer(staked)]);
                const rewards = await Promise.all((p.id === 'pete' ? ['claimCalc', 'claimCalcNft', 'claimCalcUSDT'] : ['claimCalc']).map(fn => evaluate(`${fn}(${quoted})`)));
                const reward = rewards.some(r => units(r._2) !== '0') ? '1' : '0';
                if (reward !== '0') add('claim', 'Claim rewards', 'Returns accrued rewards to this account', 'claim');
                if (p.id === 'pete') for (const e of own) {
                    const match = new RegExp(`^${user}_([1-9A-HJ-NP-Za-km-z]{32,44})_userNFTStakedId$`).exec(e.key);
                    if (match && e.value === true) add('nft:' + match[1], 'Unstake NFT', match[1], 'unstakeNFT', [string(match[1])]);
                }
            } else if (p.id === 'unit0') {
                const amount = units(data['staked_' + user] || 0); recordLocked(amount);
                if (amount === '0') continue;
                if (!validAddress(data.config)) throw new Error('Unknown UNIT0 configuration.');
                const config: any = {}; (await req('/addresses/data/' + data.config)).forEach((e: any) => config[e.key] = e.value);
                const reason = operationBlock(config, 'unstake', user);
                if (reason) {notes.push(p.name + ': ' + reason); continue;}
                if (data['block_unlock_' + user] === undefined) throw new Error('Unlock height is missing.');
                const unlock = Number(units(data['block_unlock_' + user]));
                if (height < unlock) notes.push(`${p.name}: ${formatUnits(amount)} UNIT0 locked until block ${unlock}.`);
                else add('unstake', 'Unstake', formatUnits(amount) + ' UNIT0', 'unstake', [integer(amount)]);
            } else if (p.id === 'swop') {
                const amount = units(data[user + '_SWOP_amount'] || 0); recordLocked(amount);
                const accrued = await evaluate(`claimCalc(${quoted})`);
                const reward = Long.fromString(units(await evaluate(`getUserAvailableForClaim(${quoted})`))).add(Long.fromString(units(accrued._2))).toString();
                if (reward !== '0') add('claim', 'Claim rewards', formatUnits(reward) + ' SWOP', 'claimAndWithdrawSWOP');
                if (amount === '0') continue;
                const unlock = Number(units(data[user + '_SWOP_unlock_height'] || 0));
                if (height < unlock) {notes.push(`${p.name}: ${formatUnits(amount)} SWOP locked until block ${unlock}.`); continue;}
                const locked = await evaluate(`getUserLockedInfo(${quoted})`);
                const locks = await Promise.all(['getUserTotalVote', 'getUserTotalVoteForNewPoolAmount', 'getUserBlockedInLauchpad'].map(fn => evaluate(`${fn}(${addr})`)));
                const blocked = locks.map(v => Long.fromString(units(v))).reduce((a, b) => a.greaterThan(b) ? a : b, Long.ZERO);
                const remaining = Long.fromString(units(locked._1)).subtract(blocked);
                const available = remaining.isNegative() ? '0' : remaining.toString();
                if (available !== '0') add('unstake', 'Unstake available', formatUnits(available) + ' SWOP · refresh to claim rewards afterwards', 'withdrawSWOP', [integer(available)]);
                if (available !== amount) notes.push(p.name + ': voting or launchpad commitments still lock part of the stake.');
            } else if (p.id === 'wx') {
                const record = data['%s%s__lock__' + user];
                if (!record) continue;
                const lock = wxLock(record, height); recordLocked(lock.amount);
                if (lock.amount === '0') continue;
                if (lock.ready) add('unlock', 'Unlock', formatUnits(lock.amount) + ' WX', 'unlock', [string(user)]);
                else notes.push(`${p.name}: ${formatUnits(lock.amount)} WX unlocks at block ${lock.unlockHeight}.`);
            } else if (p.id === 'nsbt' || p.id === 'surf') {
                const reward = await evaluate(`unclaimedRewardsREADONLY(${quoted})`);
                if (typeof reward._2 !== 'string') throw new Error('Unrecognized staking rewards.');
                const rewards = reward._2 ? reward._2.split('_').map((s: string) => s.split(':')) : [];
                if (rewards.some((r: string[]) => units(r[1]) !== '0')) add('claim', 'Claim rewards', 'Returns accrued rewards; refresh again after unstaking', 'claimRewards');
                const amount = units(data['%s%s%s__paramByUser__' + user + '__amount'] || 0); recordLocked(amount);
                if (amount === '0') continue;
                if (p.id === 'nsbt') {
                    const gov = await evaluate('govContract');
                    const entries = await req(`/addresses/data/${gov}?matches=${encodeURIComponent('^%s%s_userGnsbtReleaseTime__' + user + '$')}`);
                    const release = Number(units(entries.length ? entries[0].value : 0));
                    const timestamp = Number(await evaluate('lastBlock.timestamp'));
                    if (release >= timestamp) {notes.push('NSBT is committed to governance until ' + new Date(release).toISOString()); continue;}
                    const result = await evaluate(`nsbtUnstakingSYSREADONLY(${quoted}, ${amount})`);
                    if (!Array.isArray(result._2) || result._2.length !== 4 || units(result._2[0]) !== amount) throw new Error('Unrecognized NSBT withdrawal quote.');
                    const receive = units(result._2[2]), fee = units(result._2[3]);
                    if (Long.fromString(receive).add(Long.fromString(fee)).toString() !== amount) throw new Error('NSBT quote does not reconcile.');
                    add('unstake', 'Unstake', `${formatUnits(amount, 6)} NSBT → ${formatUnits(receive, 6)} received · ${formatUnits(fee, 6)} NSBT withdrawal commission`, 'unstake', [integer(amount)]);
                } else {
                    const neutrino = await evaluate('neutrinoContract');
                    const result = await req('/utils/script/evaluate/' + neutrino, {expr: `swapParamsByUserSYSREADONLY(${quoted}, 0)`});
                    const limit = evaluationValue(result.result)._2;
                    if (units(limit._2) !== '0') notes.push('SURF cannot be unstaked until swap limits reset at block ' + (height + Number(units(limit._3))));
                    else add('unstake', 'Unstake', formatUnits(amount, 6) + ' SURF · refresh to claim rewards afterwards', 'unstake', [integer(amount)]);
                }
            } else if (p.id === 'l2mp') {
                if (await evaluate('isForceStop') || await evaluate('isForceOutStop')) {notes.push('L2MP withdrawals are paused.'); continue;}
                const state = await evaluate(`getUserToClaimBalance(${quoted})`);
                recordLocked(Long.fromString(units(state._1)).add(Long.fromString(units(state._2))).toString());
                if (units(state._1) !== '0') add('claim', 'Claim unlocked', formatUnits(state._1) + ' L2MP', 'claimAll');
                if (units(state._2) !== '0') notes.push('L2MP: ' + formatUnits(state._2) + ' pending; refresh after block ' + await evaluate('nextPeriodHeight'));
                for (const e of own) {
                    const match = new RegExp(`^%s%s__([1-9A-HJ-NP-Za-km-z]{35})__${user}$`).exec(e.key);
                    if (!match || !validAddress(match[1])) continue;
                    const lease = await evaluate(`getUserLeasingData("${match[1]}", ${quoted})`);
                    const amount = units(lease._2); recordLocked(amount);
                    if (amount !== '0') add('exit:' + match[1], 'Cancel protocol lease', `${formatUnits(amount)} L2MP · starts withdrawal cooldown`, 'cancelLease', [string(match[1]), integer(amount)]);
                }
                notes.push('L2MP → UNIT0 conversion is a separate token-burning operation and is not included in unstaking.');
            } else if (p.id === 'pluto') {
                const shares = units(data[user + '_sPluto'] || 0);
                if (shares !== '0') {
                    const amount = units(await evaluate(`calculateStakedAmount(${quoted})`)); recordLocked(amount);
                    if (amount !== '0') add('unstake', 'Unstake', formatUnits(amount) + ' PLUTO · rounding may leave stake-share dust; refresh afterwards', 'unstake', [integer(amount)]);
                    else notes.push('PLUTO stake is below one transferable unit.');
                }
                if (data[user + '_onboardingAmount']) notes.push('PLUTO onboarding records exist; the current contract disables finishOnboardings. These need separate reconciliation.');
            } else if (p.id === 'vires') {
                const position = await evaluate(`userViresData(${quoted})`);
                const available = units(position._3), locked = units(position._2);
                recordLocked(Long.fromString(available).add(Long.fromString(locked)).toString());
                if (available !== '0' && await evaluate('opAllowed("withdraw_unlocked_vires")')) add('withdraw', 'Withdraw unlocked', formatUnits(available) + ' VIRES', 'withdrawUnlockedFor', [string(user)]);
                if (locked !== '0') notes.push(`${p.name}: ${formatUnits(locked)} VIRES still locked; unlocks follow the contract's decay schedule.`);
                const profit = await evaluate(`userProfitData(${quoted})`);
                if (Array.isArray(profit._2) && profit._2.some((t: any) => units(t._3) !== '0')) {
                    const router = EXTRA_PROTOCOLS.find(p => p.name === 'VIRES router')!.address;
                    await verifyProtocol(router, req);
                    if (await evaluate('opAllowed("claim_dividends")')) actions.push({id: 'vires:dividends', title: 'Claim VIRES dividends',
                        detail: 'Returns accrued rewards to this account without relocking VIRES', tx: {type: 16, version: 2, dApp: router,
                        call: {function: 'claimProtocolProfitFrom', args: [string(user), {type: 'boolean', value: false}]}, payment: []}});
                }
                notes.push('VIRES lending-market collateral/debt is separate from VIRES token locking and dividends; those markets still need reconciliation.');
            }
        } catch (e) {
            if (e.name === 'AbortError') throw e;
            notes.push(p.name + ': ' + String(e.message).split(', log =')[0].slice(0, 500));
        }
    }
    return {actions, notes, detected, locked: lockedBalances};
}

import Long from 'long';
import {AccountReport, Request, json, units} from './data';
import {scriptHash} from './protocols';

export const USDT_ETH_PPT = '9wc3LXNA4TEBsXyKtoLE9mrbDD7WMHXvXrCjZvabLAsi';
export const ETH_RECIPIENT = '0x160907900E2dceE547c8e119aF053808e8276325';
export const BRIDGE = {address: '3PNRryN7VTPKW4REGyzokqY1CrRRn21dqYB', hash: 'FbcTb8VrNUE72m4KNgEDNHmMtNn9r7wzCZGmrNHG3xjr'};
const ASSET_CONTRACT = '3PCGugkWPi1izhEcKvaRki8pLAtkYuFkgjS';
const ETH_USDT = '0xdac17f958d2ee523a2206206994597c13d831ec7';
const BINDING = 'BINDING__2__' + USDT_ETH_PPT;
export interface BridgeQuote {amount: string; protocolFee: string; relayerFee: string; received: string; binding: string; fetchedAt: number;}
export function relayerUnits(response: any): string {
    const fee = Array.isArray(response) && response.length === 1 && response[0].fee;
    if (typeof fee !== 'string' || !/^\d+(\.\d{1,6})?$/.test(fee)) throw new Error('Invalid bridge relayer fee.');
    const [whole, fraction = ''] = fee.split('.');
    const value = units((whole + fraction.padEnd(6, '0')).replace(/^0+(?=\d)/, ''));
    if (value === '0') throw new Error('Bridge automatic delivery fee is unavailable.');
    return value;
}
export function bridgeAmounts(amount: string, binding: string, relayerFee: string): BridgeQuote {
    const parts = binding.split('__');
    if (parts.length !== 8 || parts[0] !== ASSET_CONTRACT || parts[1].toLowerCase() !== ETH_USDT || parts[7] !== '1') throw new Error('Ethereum USDT bridge route is unavailable or changed.');
    const [minimum, fixed, threshold, before, after] = parts.slice(2, 7).map(v => Long.fromString(units(v)));
    const n = Long.fromString(units(amount)), reward = Long.fromString(units(relayerFee));
    if (n.lessThan(minimum)) throw new Error('USDT balance is below the bridge minimum.');
    const percent = n.greaterThan(threshold) ? after : before;
    if (percent.greaterThan(1000000)) throw new Error('Invalid bridge fee percentage.');
    // Divide first to avoid overflowing signed 64-bit amounts.
    const proportional = n.div(1000000).mul(percent).add(n.mod(1000000).mul(percent).div(1000000));
    if (fixed.greaterThanOrEqual(n) || proportional.greaterThanOrEqual(n.subtract(fixed))) throw new Error('Bridge fees exceed the balance.');
    const fee = fixed.add(proportional), net = n.subtract(fee);
    if (reward.greaterThanOrEqual(net)) throw new Error('Bridge fees exceed the balance.');
    return {amount, protocolFee: fee.toString(), relayerFee, received: net.subtract(reward).toString(), binding, fetchedAt: Date.now()};
}
async function bridgeState(req: Request): Promise<string> {
    if (scriptHash((await req('/addresses/scriptInfo/' + BRIDGE.address)).script) !== BRIDGE.hash) throw new Error('Bridge contract changed. Review it before bridging.');
    const entries = await req('/addresses/data/' + BRIDGE.address + '?matches=' + encodeURIComponent('^(INIT|PAUSED|CHAIN__2|' + BINDING + ')$'));
    const entry = (key: string, type: string) => {const e = entries.find((x: any) => x.key === key); if (e && e.type !== type) throw new Error('Invalid bridge configuration.'); return e && e.value;};
    if (entry('INIT', 'boolean') !== true || entry('PAUSED', 'boolean') === true || entry('CHAIN__2', 'boolean') !== true) throw new Error('Bridge is paused or Ethereum transfers are disabled.');
    const binding = entry(BINDING, 'string');
    if (typeof binding !== 'string') throw new Error('Ethereum USDT binding is missing.');
    return binding;
}
export async function fetchRelayerFee(signal?: AbortSignal): Promise<string> {
    return relayerUnits(await json(window.location.origin + '/sweep-bridge/relayer_fee', signal, [{token: 'USDT', chain_id: 2}]));
}
export async function getBridgeQuote(account: AccountReport['account'], req: Request, fee: () => Promise<string>): Promise<BridgeQuote> {
    const binding = await bridgeState(req);
    const asset = await req('/assets/details/' + USDT_ETH_PPT);
    if (asset.decimals !== 6 || asset.issuer !== ASSET_CONTRACT) throw new Error('Unexpected USDT asset configuration.');
    const balance = await req('/assets/balance/' + account.address + '/' + USDT_ETH_PPT);
    return bridgeAmounts(units(balance.balance), binding, await fee());
}
export function bridgeTemplate(q: BridgeQuote): any {
    if (Date.now() - q.fetchedAt > 5 * 60000) throw new Error('Bridge quote expired. Prepare the bridge transfer again.');
    return {type: 16, version: 2, dApp: BRIDGE.address, call: {function: 'burnTokensV2', args: [
        {type: 'integer', value: 2}, {type: 'string', value: ETH_RECIPIENT}, {type: 'string', value: ''}, {type: 'integer', value: q.relayerFee}
    ]}, payment: [{assetId: USDT_ETH_PPT, amount: q.amount}]};
}
export async function validateBridge(q: BridgeQuote, tx: any, req: Request, fee: () => Promise<string>): Promise<void> {
    const template = bridgeTemplate(q);
    if (tx.dApp !== template.dApp || JSON.stringify(tx.call) !== JSON.stringify(template.call) || JSON.stringify(tx.payment) !== JSON.stringify(template.payment)) throw new Error('Bridge transaction differs from the reviewed quote.');
    if (await bridgeState(req) !== q.binding || Long.fromString(await fee()).greaterThan(q.relayerFee)) throw new Error('Bridge fees changed. Prepare the transfer again.');
    const balance = await req('/assets/balance/' + tx.sender + '/' + USDT_ETH_PPT);
    if (Long.fromString(units(balance.balance)).lessThan(q.amount)) throw new Error('USDT balance changed. Prepare the bridge transfer again.');
    await req('/utils/script/evaluate/' + BRIDGE.address, {sender: tx.sender, senderPublicKey: tx.senderPublicKey, call: tx.call, payment: tx.payment});
}

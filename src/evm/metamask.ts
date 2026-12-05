import {EvmAccount, addressValid, mergeAccount} from './data';
export interface EvmProvider {request(input: {method: string; params?: any[]}): Promise<any>;}
const unsupported = (e: any) => e && (e.code === -32601 || e.code === 4200);
function permittedAccounts(permissions: any): string[] {
    if (!Array.isArray(permissions)) return [];
    return permissions.filter(p => p && p.parentCapability === 'eth_accounts' && Array.isArray(p.caveats))
        .reduce((all, p) => all.concat(p.caveats.filter((c: any) => c && (c.type === 'restrictReturnedAccounts' || c.type === 'filterResponse') && Array.isArray(c.value)).reduce((values: string[], c: any) => values.concat(c.value), [])), []);
}
export async function importMetaMask(provider: EvmProvider): Promise<EvmAccount[]> {
    // eth_accounts can expose only the selected account. Read the full grant,
    // never infer that it contains every account listed inside the wallet.
    let permissions: any;
    try {permissions = await provider.request({method: 'wallet_requestPermissions', params: [{eth_accounts: {}}]});}
    catch (e) {if (!unsupported(e)) throw e; await provider.request({method: 'eth_requestAccounts'});}
    try {permissions = await provider.request({method: 'wallet_getPermissions'});}
    catch (e) {if (!unsupported(e)) throw e;}
    const selected = await provider.request({method: 'eth_accounts'});
    if (!Array.isArray(selected)) throw new Error('MetaMask returned an invalid account list.');
    const addresses = [...permittedAccounts(permissions), ...selected];
    if (!addresses.length || addresses.some(a => typeof a !== 'string' || !addressValid(a))) throw new Error('MetaMask did not expose valid EVM accounts. Select accounts in its connection prompt.');
    return addresses.reduce((accounts, address) => mergeAccount(accounts, {address, paths: []}), [] as EvmAccount[]);
}

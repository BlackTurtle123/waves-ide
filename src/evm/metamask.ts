import {EvmAccount, addressValid, mergeAccount} from './data';
export interface EvmProvider {request(input: {method: string; params?: any[]}): Promise<any>;}
export async function importMetaMask(provider: EvmProvider): Promise<EvmAccount[]> {
    // Reopen the account selection UI, including accounts not previously exposed.
    try {await provider.request({method: 'wallet_requestPermissions', params: [{eth_accounts: {}}]});}
    catch (e) {if (e.code !== -32601 && e.code !== 4200) throw e; await provider.request({method: 'eth_requestAccounts'});}
    const addresses = await provider.request({method: 'eth_accounts'});
    if (!Array.isArray(addresses) || !addresses.length || addresses.some(a => typeof a !== 'string' || !addressValid(a))) throw new Error('MetaMask did not expose valid EVM accounts. Select accounts in its connection prompt.');
    return addresses.reduce((accounts, address) => mergeAccount(accounts, {address, paths: []}), [] as EvmAccount[]);
}

import {libs} from '@waves/waves-transactions';
import {LedgerAccount} from '../utils/ledger.transaction';
export const ACCOUNT_CACHE_KEY = 'waves-sweep-mainnet-accounts-v1';
export function savedAccounts(text: string | null): LedgerAccount[] {
    try {
        const data = JSON.parse(text || '[]');
        if (!Array.isArray(data) || data.length > 10000) return [];
        const seen = new Set<number>();
        return data.map(a => {
            if (!Number.isInteger(a.index) || a.index < 0 || a.index > 2147483647 || a.chainId !== 87 || seen.has(a.index)
                || libs.crypto.address({publicKey: a.publicKey}, 87) !== a.address) throw new Error('Invalid saved Ledger account.');
            seen.add(a.index);
            return {address: a.address, publicKey: a.publicKey, index: a.index, chainId: 87};
        }).sort((a, b) => a.index - b.index);
    } catch (_) {return [];}
}
export function loadAccounts(): LedgerAccount[] {
    try {return savedAccounts(localStorage.getItem(ACCOUNT_CACHE_KEY));} catch (_) {return [];}
}
export function storeAccounts(accounts: LedgerAccount[]): boolean {
    try {localStorage.setItem(ACCOUNT_CACHE_KEY, JSON.stringify(savedAccounts(JSON.stringify(accounts)))); return true;} catch (_) {return false;}
}

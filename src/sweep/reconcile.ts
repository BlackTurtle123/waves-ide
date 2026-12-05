import {AccountReport} from './data';
export interface LockedBalance {assetId: string; name: string; amount: string; decimals: number; protocol: string;}

// Union discovery, not a discrepancy report. Wscan's display-unit estimates
// never become transaction amounts. Keep synthetic and otherwise unhandled
// positions visible independently of the executable balance list.
export function discoveredIndexedPositions(report: Pick<AccountReport, 'indexedBalances' | 'assets'>): {name: string; amount: string; kind: string}[] {
    const positions: {name: string; amount: string; kind: string}[] = [];
    for (const b of report.indexedBalances) {
        const total = Number(b.amount), staked = Number(b.leased || 0);
        if (!Number.isFinite(total) || !Number.isFinite(staked) || total < 0 || staked < 0) continue;
        const name = String(b.assetName || b.assetId);
        if (Number(b.wassetId) < 0) positions.push({name, amount: String(total), kind: 'lending/share position'});
        else {
            if (staked > 0) positions.push({name: name + ' (indexed total)', amount: String(staked), kind: 'staked/locked across protocols'});
            if (total > staked && !report.assets.some(a => a.id === b.assetId && a.balance !== '0')) positions.push({name, amount: String(total - staked), kind: 'indexed holding'});
        }
    }
    return positions;
}
